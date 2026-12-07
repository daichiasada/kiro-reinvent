import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Heading } from '@astryxdesign/core/Heading';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { ToggleButton } from '@astryxdesign/core/ToggleButton';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { parseReference, type ReferenceBlock } from '../lib/shareRef';
import { importedToTimeline, nest, parseImport } from '../lib/timeline/export';
import { TRAVEL_DAYS, TRIP_DAYS, dayKey, fmtDay, fmtTime } from '../lib/timeline/time';
import { isOpKind, type TimelineItem } from '../lib/timeline/types';
import { AppIcon, KIND_ICON, StatusBadge, TimeCol, kindName } from '../views/TimelineParts';
import '../views/timeline.css';
import './share.css';

/** The shareId lives only in the URL hash (#<uuid>), never sent to any server as a path or query value except the
 * one same-origin call this page itself makes; it never appears in a Referer header to a third party. */
const SHARE_ID_RE = /^#([0-9a-f-]{36})$/i;

type LambdaResponse =
  | { ok: true; data: unknown }
  | { ok: true; v: 2; url: string }
  | { ok: false; error: string; message: string; wrong?: boolean; retryAfterSec?: number };

interface Loaded { items: TimelineItem[]; photos: Record<string, string>; ref: ReferenceBlock | null }
type Gate = { gate: 'passcode'; message: string; wrong: boolean; locked: boolean };

/** Fetches one snapshot. Returns a Gate when the server wants a passcode. The code goes in a header (never the URL). */
async function fetchShare(shareId: string, code?: string): Promise<Loaded | Gate> {
  const res = await fetch(`/share-api/${shareId}`, { cache: 'no-store', referrerPolicy: 'no-referrer', headers: code ? { 'x-share-code': encodeURIComponent(code) } : {} });
  if (!res.ok) throw new Error('読み込めませんでした。しばらくしてから開き直してください。');
  const resp = (await res.json()) as LambdaResponse;
  if (!resp.ok) {
    if (resp.error === 'passcode' || resp.error === 'locked') return { gate: 'passcode', message: resp.message, wrong: !!resp.wrong, locked: resp.error === 'locked' };
    throw new Error(resp.message);
  }
  let text: string;
  if ('url' in resp) {
    // v2: a short-lived presigned URL to the snapshot (a Function URL response is limited to about 6 MB).
    const obj = await fetch(resp.url, { cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (!obj.ok) throw new Error('共有の内容を読み込めませんでした。取り消されたか、期限が切れた可能性があります。');
    text = await obj.text();
  } else {
    text = JSON.stringify(resp.data);
  }
  // Re-validated as untrusted input even though it is this app's own snapshot: it crossed the network once more.
  const parsed = parseImport(text);
  if (!parsed.ok) throw new Error(parsed.error);
  let ref: ReferenceBlock | null = null;
  try { ref = parseReference(JSON.parse(text)); } catch { ref = null; }
  return { items: importedToTimeline(parsed.items), photos: parsed.photos, ref };
}

const FILTERS = [
  { id: 'all', label: 'すべて' }, { id: 'session', label: 'セッション' }, { id: 'photo', label: '写真' },
  { id: 'memo', label: 'メモ' }, { id: 'summary', label: '字幕の要約' }, { id: 'place', label: '場所' },
] as const;
type Filter = (typeof FILTERS)[number]['id'];

const kindMatches = (it: TimelineItem, f: Filter, photos: Record<string, string>) =>
  f === 'all' || (f === 'session' && it.kind === 'session') || (f === 'memo' && it.kind === 'memo') || (f === 'place' && (it.kind === 'stay' || it.kind === 'move'))
  || (f === 'photo' && (it.kind === 'photo' || !!photos[it.id]));

interface Shot { id: string; src: string; alt: string }

/** Accessible lightbox: Escape closes, arrows navigate, Tab stays inside, focus returns to the thumbnail. */
function Lightbox({ shots, index, onIndex, onClose }: { shots: Shot[]; index: number; onIndex: (i: number) => void; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const opener = useRef<Element | null>(document.activeElement);
  const shot = shots[index];
  useEffect(() => {
    const back = opener.current;
    box.current?.querySelector<HTMLElement>('[data-close]')?.focus();
    return () => { if (back instanceof HTMLElement) back.focus(); };
  }, []);
  const move = useCallback((d: number) => onIndex((index + d + shots.length) % shots.length), [index, shots.length, onIndex]);
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); onClose(); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); move(1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); move(-1); }
    else if (e.key === 'Tab') {
      const f = [...(box.current?.querySelectorAll<HTMLElement>('button:not([disabled])') ?? [])];
      if (!f.length) return;
      const first = f[0];
      const last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  };
  if (!shot) return null;
  return (
    <div className="share-lb" role="dialog" aria-modal="true" aria-label="写真の拡大表示" ref={box} onKeyDown={onKey} data-testid="share-lightbox">
      <button type="button" className="share-lb-bg" tabIndex={-1} aria-hidden="true" onClick={onClose} />
      <img className="share-lb-img" src={shot.src} alt={shot.alt} />
      <div className="share-lb-bar">
        <button type="button" className="share-btn" onClick={() => move(-1)} disabled={shots.length < 2} aria-label="前の写真">前へ</button>
        <span className="share-lb-cap" aria-live="polite">{`${index + 1} / ${shots.length}  ${shot.alt}`}</span>
        <button type="button" className="share-btn" onClick={() => move(1)} disabled={shots.length < 2} aria-label="次の写真">次へ</button>
        <button type="button" className="share-btn" data-close onClick={onClose} aria-label="閉じる">閉じる</button>
      </div>
    </div>
  );
}

function PasscodeGate({ gate, onSubmit, busy }: { gate: Gate; onSubmit: (code: string) => void; busy: boolean }) {
  const [code, setCode] = useState('');
  return (
    <div className="share-center">
      <form className="share-gate" onSubmit={(e) => { e.preventDefault(); if (code) onSubmit(code); }} data-testid="share-gate">
        <Heading level={2}>パスコードが必要です</Heading>
        <Text color="secondary" textWrap="pretty">この共有を作成した人から伝えられたパスコードを入力してください。</Text>
        <TextInput label="パスコード" type="password" value={code} onChange={setCode} width="100%" autoComplete="off" isDisabled={gate.locked} data-testid="share-pass-input" />
        {(gate.wrong || gate.locked) && <Banner status="error" title={gate.message} collapsible={false} data-testid="share-pass-error" />}
        <Button label={busy ? '確認中…' : '開く'} type="submit" variant="primary" isLoading={busy} isDisabled={!code || gate.locked} data-testid="share-pass-submit" />
      </form>
    </div>
  );
}

/** Read-only 共有リンク viewer (Issue #4, 参照モード Issue #35): no Cognito, no IndexedDB, no third-party resources. Fetches one
 * snapshot by the shareId in the URL hash. Every string from the snapshot is rendered as a React text node. */
export function ShareApp() {
  const [state, setState] = useState<Loaded | Gate | 'loading' | 'no-id' | Error>('loading');
  const [busy, setBusy] = useState(false);
  const [day, setDay] = useState('');
  const [jst, setJst] = useState(false);
  const [filter, setFilter] = useState<Filter>('all');
  const [q, setQ] = useState('');
  const [lb, setLb] = useState<number | null>(null);
  const [printing, setPrinting] = useState(false);
  const idRef = useRef('');

  useEffect(() => {
    let cancelled = false;
    const load = () => {
      const m = SHARE_ID_RE.exec(location.hash);
      if (!m) return setState('no-id');
      idRef.current = m[1];
      setState('loading');
      setDay('');
      fetchShare(m[1]).then((r) => !cancelled && setState(r), (e: Error) => !cancelled && setState(e));
    };
    load();
    // Editing only the #hash does not reload the page, so re-read it.
    window.addEventListener('hashchange', load);
    const before = () => setPrinting(true);
    const after = () => setPrinting(false);
    window.addEventListener('beforeprint', before);
    window.addEventListener('afterprint', after);
    return () => {
      cancelled = true;
      window.removeEventListener('hashchange', load);
      window.removeEventListener('beforeprint', before);
      window.removeEventListener('afterprint', after);
    };
  }, []);

  const submitCode = (code: string) => {
    setBusy(true);
    fetchShare(idRef.current, code).then(setState, (e: Error) => setState(e)).finally(() => setBusy(false));
  };

  const loaded = typeof state === 'object' && !(state instanceof Error) && 'items' in state ? state : null;
  const items = loaded?.items ?? [];
  const photos = loaded?.photos ?? {};
  const ref = loaded?.ref ?? null;
  const summaries = ref?.summaries ?? [];
  const days = useMemo(() => {
    const extra = new Set([...items.map((i) => dayKey(i.start)), ...summaries.map((s) => dayKey(s.at))]);
    return [...TRAVEL_DAYS.slice(0, 1), ...TRIP_DAYS, ...TRAVEL_DAYS.slice(1)].filter((d) => TRIP_DAYS.includes(d) || extra.has(d)).sort();
  }, [items, summaries]);
  useEffect(() => {
    if (!day && loaded && days.length) setDay(days.find((d) => items.some((i) => dayKey(i.start) === d) || summaries.some((s) => dayKey(s.at) === d)) ?? days[0]);
  }, [day, days, items, summaries, loaded]);

  const needle = q.trim().toLowerCase();
  const matchesText = useCallback((it: TimelineItem) => !needle || [it.title, it.text, it.placeName, it.session?.room, it.session?.code].some((s) => s?.toLowerCase().includes(needle)), [needle]);
  const searching = !!needle;
  const bodyItems = useMemo(() => items.filter((i) => !isOpKind(i.kind)), [items]);
  /** Per day: rows after the kind filter and search. While searching, every day is searched (the day nav then counts hits). */
  const perDay = useMemo(() => {
    const m = new Map<string, { rows: ReturnType<typeof nest>; sums: typeof summaries }>();
    for (const d of days) {
      const rows = nest(bodyItems.filter((i) => dayKey(i.start) === d)).filter(({ item, children }) =>
        filter !== 'summary' && [item, ...children].some((x) => kindMatches(x, filter, photos)) && [item, ...children].some(matchesText));
      const sums = summaries.filter((s) => dayKey(s.at) === d && (filter === 'all' || filter === 'summary')
        && (!needle || [s.overview, s.place, ...s.points, ...s.notes].some((t) => t?.toLowerCase().includes(needle))));
      m.set(d, { rows, sums });
    }
    return m;
  }, [days, bodyItems, summaries, filter, photos, matchesText, needle]);
  const visibleDays = searching ? days.filter((d) => (perDay.get(d)?.rows.length ?? 0) + (perDay.get(d)?.sums.length ?? 0) > 0) : days.filter((d) => d === day);
  const shots = useMemo<Shot[]>(() => {
    const out: Shot[] = [];
    for (const d of visibleDays) for (const { item, children } of perDay.get(d)?.rows ?? []) for (const x of [item, ...children]) if (photos[x.id]) out.push({ id: x.id, src: photos[x.id], alt: `${fmtTime(x.start)} ${x.title}` });
    return out;
  }, [visibleDays, perDay, photos]);
  const openShot = (id: string) => setLb(Math.max(0, shots.findIndex((s) => s.id === id)));

  if (state === 'loading') return <div className="share-center"><Spinner size="lg" label="読み込み中" /></div>;
  if (state === 'no-id') {
    return (
      <div className="share-center">
        <Banner status="error" title="共有リンクが正しくありません" description="URL の末尾に # で始まる文字列が必要です。送られたリンクをそのまま開いてください。" collapsible={false} />
      </div>
    );
  }
  if (state instanceof Error) {
    return (
      <div className="share-center">
        <Banner status="error" title="開けませんでした" description={state.message} collapsible={false} />
      </div>
    );
  }
  if (!loaded) return <PasscodeGate gate={state as Gate} onSubmit={submitCode} busy={busy} />;

  const thumb = (it: TimelineItem, kid = false) => (
    <button type="button" key={it.id} className={`share-thumb${kid ? ' tl-kid' : ''}`} onClick={() => openShot(it.id)} data-testid="share-thumb">
      <img className={kid ? 'tl-kid-photo' : 'tl-photo'} src={photos[it.id]} alt={it.title} loading={printing ? 'eager' : 'lazy'} decoding="async" />
    </button>
  );
  const published = ref?.publishedAt ? new Date(ref.publishedAt).toLocaleDateString('ja-JP', { year: 'numeric', month: 'numeric', day: 'numeric' }) : '';
  const total = [...perDay.values()].reduce((n, v) => n + v.rows.length + v.sums.length, 0);

  return (
    <div className="share-app">
      <header className="share-head">
        <Heading level={1}>{ref?.title || '共有されたタイムライン'}</Heading>
        {ref?.description && <Text textWrap="pretty" className="share-desc">{ref.description}</Text>}
        {ref ? (
          <Text color="secondary" textWrap="pretty" data-testid="share-snapshot-note">{`これは読み取り専用のスナップショットです。公開日: ${published || '不明'}。公開後の変更は反映されません。`}</Text>
        ) : (
          <Text color="secondary" textWrap="pretty">re:Translate のタイムラインを、見るためだけに共有されたページです。ここでは何も変更できません。</Text>
        )}
      </header>
      <div className="share-controls">
        <TextInput label="検索" type="search" value={q} onChange={setQ} placeholder="タイトル・メモ・場所で検索" width="100%" data-testid="share-search" />
        <div className="share-filters" role="group" aria-label="種類で絞り込み">
          {FILTERS.map((f) => (
            <ToggleButton key={f.id} label={f.label} isPressed={filter === f.id} onPressedChange={() => setFilter(f.id)} data-testid={`share-filter-${f.id}`} />
          ))}
          <ToggleButton label="日本時間も表示" isPressed={jst} onPressedChange={setJst} data-testid="share-jst" />
        </div>
      </div>
      <div className="share-layout">
        <nav className="share-days" role="tablist" aria-label="表示する日" data-testid="share-days">
          {days.map((d) => {
            const v = perDay.get(d);
            const n = (v?.rows.length ?? 0) + (v?.sums.length ?? 0);
            return (
              <button type="button" role="tab" key={d} className="share-day-btn" aria-selected={!searching && d === day} onClick={() => { setQ(''); setDay(d); }} disabled={searching && n === 0}>
                <span>{fmtDay(d).replace(' ', '')}</span>
                <span className="share-day-n" aria-label={`${n} 件`}>{n}</span>
              </button>
            );
          })}
        </nav>
        <main className="share-main">
          {searching && <Text color="secondary" role="status">{`「${q.trim()}」の検索結果: ${total} 件`}</Text>}
          {visibleDays.length === 0 && <Text color="secondary" className="share-empty">該当する記録はありません。</Text>}
          {days.map((d) => {
            const v = perDay.get(d);
            const on = printing ? (v?.rows.length ?? 0) + (v?.sums.length ?? 0) > 0 : visibleDays.includes(d);
            if (!on && !printing) return null;
            return (
              <section key={d} className="share-day" aria-label={`${fmtDay(d)} のタイムライン`} data-print-day>
                <Heading level={2} className="share-day-h">{fmtDay(d)}</Heading>
                {!v?.rows.length && !v?.sums.length && <Text color="secondary" className="share-empty">{`${fmtDay(d)} の記録はありません。`}</Text>}
                <ol className="tl-list" aria-label={`${fmtDay(d)} のタイムライン`}>
                  {(v?.rows ?? []).map(({ item, children }) => (
                    <li key={item.id} className={`tl-row ${item.kind} ${item.status}`} data-testid="share-item" data-kind={item.kind}>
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
                          {photos[item.id] && <span className="tl-grid share-photos">{thumb(item)}</span>}
                          {children.length > 0 && (
                            <span className="tl-kids">
                              {children.filter((c) => !photos[c.id]).map((c) => (
                                <span key={c.id} className="tl-kid" data-testid="share-child">
                                  <AppIcon name={KIND_ICON[c.kind]} size={16} />
                                  <Text size="sm" textWrap="pretty" className="tl-kid-text">{c.text || c.title}</Text>
                                </span>
                              ))}
                              {children.some((c) => photos[c.id]) && <span className="tl-grid share-photos">{children.filter((c) => photos[c.id]).map((c) => thumb(c, true))}</span>}
                            </span>
                          )}
                        </div>
                      </div>
                    </li>
                  ))}
                </ol>
                {(v?.sums.length ?? 0) > 0 && (
                  <div className="share-sums" data-testid="share-summaries">
                    <Heading level={3}>字幕の要約</Heading>
                    {v!.sums.map((s) => (
                      <article key={s.id} className="share-sum" data-testid="share-summary">
                        <Text size="sm" color="secondary">{`${fmtTime(s.at)}${s.place ? ` ・ ${s.place}` : ''} ・ 字幕の要約 (AI が作成。全文ではありません)`}</Text>
                        <Text textWrap="pretty">{s.overview}</Text>
                        {s.points.length > 0 && <ul>{s.points.map((p) => <li key={p}><Text size="sm" textWrap="pretty">{p}</Text></li>)}</ul>}
                        {s.notes.length > 0 && <Text size="sm" color="secondary" textWrap="pretty">{`発表された製品・機能: ${s.notes.join('、')}`}</Text>}
                      </article>
                    ))}
                  </div>
                )}
              </section>
            );
          })}
          <footer className="share-foot">
            <Text size="xsm" color="secondary">共有リンクは発行した本人がいつでも取り消せます。取り消されると、このページはそれ以上見られなくなります。</Text>
          </footer>
        </main>
      </div>
      {lb !== null && <Lightbox shots={shots} index={Math.min(lb, shots.length - 1)} onIndex={setLb} onClose={() => setLb(null)} />}
    </div>
  );
}
