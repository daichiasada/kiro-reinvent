import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Heading } from '@astryxdesign/core/Heading';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { ToggleButton } from '@astryxdesign/core/ToggleButton';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ProjDay, ProjItem } from '../lib/shareSync/schema';
import { fmtDay, fmtTime } from '../lib/timeline/time';
import { isOpKind, type TimelineItem } from '../lib/timeline/types';
import { AppIcon, KIND_ICON, StatusBadge, TimeCol, kindName } from './parts';
import '../views/timeline.css';
import '../share/share.css';
import { ApiError, FILTER_LABEL, SHARE_ID_RE, makeApi, nest, toTimelineItem, visibleItems, type Filter, type Loaded } from './data';

/** Read-only viewer of a synced share (/ref/#<shareId>). It reads a projection that already excludes hidden and trashed items.
 * No edit, hide, trash, sync or share-management entry points exist in this bundle; every string is rendered as a text node. */
type Gate = { gate: true; message: string; wrong: boolean; locked: boolean };

function PasscodeGate({ gate, onSubmit, busy }: { gate: Gate; onSubmit: (code: string) => void; busy: boolean }) {
  const [code, setCode] = useState('');
  return (
    <div className="share-center">
      <form className="share-gate" onSubmit={(e) => { e.preventDefault(); if (code) onSubmit(code); }} data-testid="ref-gate">
        <Heading level={2}>パスコードが必要です</Heading>
        <Text color="secondary" textWrap="pretty">この共有を作成した人から伝えられたパスコードを入力してください。</Text>
        <TextInput label="パスコード" type="password" value={code} onChange={setCode} width="100%" autoComplete="off" isDisabled={gate.locked} data-testid="ref-pass-input" />
        {(gate.wrong || gate.locked) && <Banner status="error" title={gate.message} collapsible={false} data-testid="ref-pass-error" />}
        <Button label={busy ? '確認中…' : '開く'} type="submit" variant="primary" isLoading={busy} isDisabled={!code || gate.locked} data-testid="ref-pass-submit" />
      </form>
    </div>
  );
}

const when = (ms: number) => new Date(ms).toLocaleString('ja-JP', { timeZone: 'America/Los_Angeles', dateStyle: 'medium', timeStyle: 'short' });

export function RefApp() {
  const [state, setState] = useState<Loaded | Gate | 'loading' | 'no-id' | Error>('loading');
  const [busy, setBusy] = useState(false);
  const [day, setDay] = useState('');
  const [days, setDays] = useState<Record<string, ProjDay>>({});
  const [photoUrls, setPhotoUrls] = useState<Record<string, string>>({});
  const [filter, setFilter] = useState<Filter>('all');
  const [q, setQ] = useState('');
  const [jst, setJst] = useState(false);
  const [zoom, setZoom] = useState<string | null>(null);
  const api = useRef<ReturnType<typeof makeApi> | null>(null);
  const urls = useRef<string[]>([]);
  const inflight = useRef(new Set<string>());

  const open = useCallback((code?: string) => {
    const m = SHARE_ID_RE.exec(location.hash);
    if (!m) return setState('no-id');
    if (!api.current || code === undefined) api.current = makeApi(m[1]);
    setBusy(code !== undefined);
    api.current.manifest(code).then(setState, (e: unknown) => {
      if (e instanceof ApiError && (e.code === 'passcode' || e.code === 'locked')) setState({ gate: true, message: e.message, wrong: !!e.info.wrong, locked: e.code === 'locked' });
      else setState(e instanceof Error ? e : new Error('読み込めませんでした'));
    }).finally(() => setBusy(false));
  }, []);
  useEffect(() => {
    setState('loading');
    open();
    const onHash = () => { setDays({}); setDay(''); setState('loading'); open(); };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, [open]);
  useEffect(() => () => { for (const u of urls.current) URL.revokeObjectURL(u); }, []);

  const loaded = typeof state === 'object' && !(state instanceof Error) && 'manifest' in state ? state : null;
  const dates = useMemo(() => loaded?.manifest.days.map((d) => d.date) ?? [], [loaded]);
  const needle = q.trim();

  // Load the day on screen (or every day while searching).
  const loadDay = useCallback(async (syncId: string, date: string) => {
    const key = `${syncId}/${date}`;
    if (inflight.current.has(key)) return;
    inflight.current.add(key);
    try {
      const d = await api.current!.day(syncId, date);
      setDays((cur) => ({ ...cur, [date]: d }));
    } catch (e) {
      if (e instanceof ApiError && e.code === 'stale') { setDays({}); open(); } // the share was updated: start over from the new manifest
      else setState(e instanceof Error ? e : new Error('読み込めませんでした'));
    } finally {
      inflight.current.delete(key);
    }
  }, [open]);
  useEffect(() => {
    if (!loaded) return;
    if (!day && dates.length) setDay(dates[0]);
    const want = needle ? dates : day ? [day] : [];
    for (const d of want) if (!days[d]) void loadDay(loaded.syncId, d);
  }, [loaded, day, dates, needle, days, loadDay]);

  const shown = needle ? dates : day ? [day] : [];
  // Photos of the days on screen: presigned URL -> blob -> object URL (img-src blob: only).
  useEffect(() => {
    if (!loaded) return;
    let off = false;
    const todo: string[] = [];
    for (const d of shown) for (const p of days[d]?.items ?? []) if (p.photo && !photoUrls[p.photo] && !todo.includes(p.photo)) todo.push(p.photo);
    (async () => {
      for (const h of todo.slice(0, 200)) {
        if (off) return;
        try {
          const url = await api.current!.photoUrl(loaded.syncId, h);
          const r = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' });
          if (!r.ok) continue;
          const o = URL.createObjectURL(await r.blob());
          urls.current.push(o);
          if (!off) setPhotoUrls((cur) => ({ ...cur, [h]: o }));
        } catch { /* a photo that cannot load is left out */ }
      }
    })();
    return () => { off = true; };
  }, [loaded, shown.join('|'), days]); // eslint-disable-line react-hooks/exhaustive-deps

  if (state === 'loading') return <div className="share-center"><Spinner size="lg" label="読み込み中" /></div>;
  if (state === 'no-id') return <div className="share-center"><Banner status="error" title="共有リンクが正しくありません" description="URL の末尾に # で始まる文字列が必要です。送られたリンクをそのまま開いてください。" collapsible={false} /></div>;
  if (state instanceof Error) return <div className="share-center"><Banner status="error" title="開けませんでした" description={state.message} collapsible={false} /></div>;
  if (!loaded) return <PasscodeGate gate={state as Gate} onSubmit={(c) => open(c)} busy={busy} />;

  const m = loaded.manifest;
  const perDay = (d: string) => {
    const data = days[d];
    if (!data) return null;
    const keep = new Set(visibleItems(data, filter, q).map((p) => p.id));
    const items: TimelineItem[] = data.items.filter((p) => !isOpKind(p.kind)).map(toTimelineItem);
    // A session stays in the list while one of its children matches.
    const rows = nest(items).filter(({ item, children }) => [item, ...children].some((x) => keep.has(x.id)));
    return { data, rows };
  };
  const count = (d: string) => perDay(d)?.rows.length;
  const photoOf = (data: ProjDay, id: string) => { const h = data.items.find((p: ProjItem) => p.id === id)?.photo; return h ? photoUrls[h] : undefined; };
  const detail = (data: ProjDay, it: TimelineItem) => {
    const sm = data.summaries[it.id];
    const cv = data.conversations[it.id];
    const ct = data.captionText[it.id];
    if (!sm && !cv && !ct) return null;
    return (
      <span className="tl-kids">
        {sm && (
          <span className="tl-kid" data-testid="ref-summary">
            <Text size="sm" textWrap="pretty">{`字幕の要約 (AI が作成): ${sm.overview}`}</Text>
            {sm.points.length > 0 && <ul>{sm.points.map((p) => <li key={p}><Text size="sm" textWrap="pretty">{p}</Text></li>)}</ul>}
            {sm.notes.length > 0 && <Text size="sm" color="secondary" textWrap="pretty">{`発表された製品・機能: ${sm.notes.join('、')}`}</Text>}
          </span>
        )}
        {cv && (
          <details data-testid="ref-conv">
            <summary>会話の履歴 ({cv.items.length} 件)</summary>
            {cv.items.map((l, i) => <Text key={i} size="sm" textWrap="pretty">{`${fmtTime(l.at)}  ${l.original} / ${l.translated}`}</Text>)}
          </details>
        )}
        {ct && ct.length > 0 && (
          <details data-testid="ref-captions">
            <summary>字幕の全文 ({ct.length} 行)</summary>
            {ct.map((l, i) => <Text key={i} size="sm" textWrap="pretty">{`${fmtTime(l.at)}  ${l.en} / ${l.ja}`}</Text>)}
          </details>
        )}
        {data.truncated && <Text size="sm" color="secondary">この日は大きいため、一部の本文を省略しています。</Text>}
      </span>
    );
  };
  const thumb = (data: ProjDay, it: TimelineItem) => {
    const src = photoOf(data, it.id);
    return src ? (
      <button type="button" key={it.id} className="share-thumb" onClick={() => setZoom(src)} data-testid="ref-thumb"><img className="tl-photo" src={src} alt={it.title} loading="lazy" decoding="async" /></button>
    ) : null;
  };

  return (
    <div className="share-app" data-testid="ref-app">
      <header className="share-head">
        <Heading level={1}>共有されたタイムライン</Heading>
        <Banner status="info" title="ReadOnlyの共有です" description={`最終同期: ${when(loaded.syncedAt)} (ラスベガス時間)。作成者が同期するまで内容は更新されません。ここでは何も変更できません。`} collapsible={false} data-testid="ref-banner" />
        {(m.dropped.days > 0 || m.dropped.items > 0) && <Text size="sm" color="secondary">{`大きすぎるため、一部 (${m.dropped.days} 日、${m.dropped.items} 件) は共有に含まれていません。`}</Text>}
      </header>
      <div className="share-controls">
        <TextInput label="検索" type="search" value={q} onChange={setQ} placeholder="タイトル・メモ・場所・字幕・会話で検索" width="100%" data-testid="ref-search" />
        <div className="share-filters" role="group" aria-label="種類で絞り込み">
          {(Object.keys(FILTER_LABEL) as Filter[]).map((f) => <ToggleButton key={f} label={FILTER_LABEL[f]} isPressed={filter === f} onPressedChange={() => setFilter(f)} data-testid={`ref-filter-${f}`} />)}
          <ToggleButton label="日本時間も表示" isPressed={jst} onPressedChange={setJst} data-testid="ref-jst" />
        </div>
      </div>
      <div className="share-layout">
        <nav className="share-days" role="tablist" aria-label="表示する日" data-testid="ref-days">
          {dates.map((d) => (
            <button type="button" role="tab" key={d} className="share-day-btn" aria-selected={!needle && d === day} onClick={() => { setQ(''); setDay(d); }}>
              <span>{fmtDay(d).replace(' ', '')}</span>
              <span className="share-day-n" aria-label={`${m.days.find((x) => x.date === d)?.items ?? 0} 件`}>{needle ? count(d) ?? '…' : m.days.find((x) => x.date === d)?.items}</span>
            </button>
          ))}
        </nav>
        <main className="share-main">
          {dates.length === 0 && <Text color="secondary" className="share-empty">共有できる記録はまだありません。</Text>}
          {shown.map((d) => {
            const v = perDay(d);
            if (!v) return <Spinner key={d} size="sm" label="読み込み中" />;
            if (needle && v.rows.length === 0) return null;
            return (
              <section key={d} className="share-day" aria-label={`${fmtDay(d)} のタイムライン`}>
                <Heading level={2} className="share-day-h">{fmtDay(d)}</Heading>
                {v.rows.length === 0 && <Text color="secondary" className="share-empty">該当する記録はありません。</Text>}
                <ol className="tl-list" aria-label={`${fmtDay(d)} のタイムライン`}>
                  {v.rows.map(({ item, children }) => (
                    <li key={item.id} className={`tl-row ${item.kind} ${item.status}`} data-testid="ref-item" data-kind={item.kind}>
                      <TimeCol item={item} jst={jst} />
                      <span className="tl-rail" aria-hidden="true"><span className="tl-dot" /></span>
                      <div className="tl-body">
                        <div className="tl-card share-card">
                          <span className="tl-head">
                            <AppIcon name={KIND_ICON[item.kind]} size={16} color="accent" />
                            <Text size="sm" color="secondary">{kindName(item.kind)}</Text>
                            <StatusBadge item={item} />
                          </span>
                          <Text weight="semibold" textWrap="pretty" className="tl-title">{item.title}</Text>
                          {item.session && <Text size="sm" color="secondary" textWrap="pretty">{[item.session.code, item.session.levelLabel, item.session.typeLabel].filter(Boolean).join(' / ')}</Text>}
                          {(item.placeName || item.session?.room) && <Text size="sm" color="secondary" textWrap="pretty">{[item.placeName === item.title ? '' : item.placeName, item.session?.room].filter(Boolean).join(' / ')}</Text>}
                          {item.text && item.kind !== 'session' && item.text !== item.title && <Text size="sm" textWrap="pretty" className="tl-text">{item.text}</Text>}
                          {photoOf(v.data, item.id) && <span className="tl-grid share-photos">{thumb(v.data, item)}</span>}
                          {detail(v.data, item)}
                          {children.length > 0 && (
                            <span className="tl-kids">
                              {children.filter((c) => !photoOf(v.data, c.id)).map((c) => (
                                <span key={c.id} className="tl-kid"><AppIcon name={KIND_ICON[c.kind]} size={16} /><Text size="sm" textWrap="pretty" className="tl-kid-text">{c.text || c.title}</Text>{detail(v.data, c)}</span>
                              ))}
                              {children.some((c) => photoOf(v.data, c.id)) && <span className="tl-grid share-photos">{children.map((c) => thumb(v.data, c))}</span>}
                            </span>
                          )}
                        </div>
                      </div>
                    </li>
                  ))}
                </ol>
              </section>
            );
          })}
          <footer className="share-foot"><Text size="xsm" color="secondary">共有は作成者がいつでも取り消せます。取り消されると、このページはそれ以上見られなくなります。</Text></footer>
        </main>
      </div>
      {zoom && (
        <div className="share-lb" role="dialog" aria-modal="true" aria-label="写真の拡大表示" data-testid="ref-lightbox" onKeyDown={(e) => { if (e.key === 'Escape') setZoom(null); }}>
          <button type="button" className="share-lb-bg" aria-label="閉じる" onClick={() => setZoom(null)} />
          <img className="share-lb-img" src={zoom} alt="拡大した写真" />
          <div className="share-lb-bar"><button type="button" className="share-btn" onClick={() => setZoom(null)} autoFocus>閉じる</button></div>
        </div>
      )}
    </div>
  );
}
