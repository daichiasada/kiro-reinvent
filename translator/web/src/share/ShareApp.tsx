import { Banner } from '@astryxdesign/core/Banner';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Text } from '@astryxdesign/core/Text';
import { Heading } from '@astryxdesign/core/Heading';
import { ToggleButton } from '@astryxdesign/core/ToggleButton';
import { useEffect, useMemo, useState } from 'react';
import { importedToTimeline, nest, parseImport } from '../lib/timeline/export';
import { TRAVEL_DAYS, TRIP_DAYS, dayKey, fmtDay } from '../lib/timeline/time';
import { isOpKind, type TimelineItem } from '../lib/timeline/types';
import { DayTabs } from '../ui/DayTabs';
import { AppIcon, KIND_ICON, Photo, StatusBadge, TimeCol, kindName } from '../views/TimelineParts';
import '../views/timeline.css';
import './share.css';

/** The shareId lives only in the URL hash (#<uuid>), never sent to any server as a path or query value except the
 * one same-origin call this page itself makes; it never appears in a Referer header to a third party. */
const SHARE_ID_RE = /^#([0-9a-f-]{36})$/i;

type LambdaResponse = { ok: true; data: unknown } | { ok: false; error: string; message: string };

async function fetchShare(shareId: string): Promise<{ items: TimelineItem[]; photos: Record<string, string> }> {
  const res = await fetch(`/share-api/${shareId}`, { cache: 'no-store' });
  if (!res.ok) throw new Error('読み込めませんでした。しばらくしてから開き直してください。');
  const resp = (await res.json()) as LambdaResponse;
  if (!resp.ok) throw new Error(resp.message);
  // Re-validated as untrusted input even though it is this app's own snapshot: it crossed the network once more.
  const parsed = parseImport(JSON.stringify(resp.data));
  if (!parsed.ok) throw new Error(parsed.error);
  return { items: importedToTimeline(parsed.items), photos: parsed.photos };
}

/** Read-only 共有リンク viewer (Issue #4): no Cognito, no IndexedDB. Fetches one snapshot by the shareId in the
 * URL hash and renders it with the same building blocks the real app's タイムライン tab uses, in "imported" mode. */
export function ShareApp() {
  const [state, setState] = useState<{ items: TimelineItem[]; photos: Record<string, string> } | 'loading' | 'no-id' | Error>('loading');
  const [day, setDay] = useState('');
  const [jst, setJst] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const load = () => {
      const m = SHARE_ID_RE.exec(location.hash);
      if (!m) return setState('no-id');
      setState('loading');
      setDay('');
      fetchShare(m[1]).then((r) => !cancelled && setState(r), (e: Error) => !cancelled && setState(e));
    };
    load();
    // Editing only the #hash does not reload the page, so re-read it.
    window.addEventListener('hashchange', load);
    return () => {
      cancelled = true;
      window.removeEventListener('hashchange', load);
    };
  }, []);

  const items = state !== 'loading' && !(state instanceof Error) && state !== 'no-id' ? state.items : [];
  const photos = state !== 'loading' && !(state instanceof Error) && state !== 'no-id' ? state.photos : {};
  const days = useMemo(() => {
    const extra = new Set(items.map((i) => dayKey(i.start)));
    return [...TRAVEL_DAYS.slice(0, 1), ...TRIP_DAYS, ...TRAVEL_DAYS.slice(1)].filter((d) => TRIP_DAYS.includes(d) || extra.has(d)).sort();
  }, [items]);
  useEffect(() => {
    if (!day && items.length && days.length) setDay(days.find((d) => items.some((i) => dayKey(i.start) === d)) ?? days[0]);
  }, [day, days, items]);
  const dayItems = useMemo(() => items.filter((i) => dayKey(i.start) === day && !isOpKind(i.kind)), [items, day]);
  const rows = useMemo(() => nest(dayItems), [dayItems]);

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

  return (
    <div className="share-app">
      <header className="share-head">
        <Heading level={1}>共有されたタイムライン</Heading>
        <Text color="secondary" textWrap="pretty">re:Translate のタイムラインを、見るためだけに共有されたページです。ここでは何も変更できません。</Text>
      </header>
      <DayTabs days={days} day={day} dayLabel={(d) => fmtDay(d).replace(' ', '')} onDay={setDay} />
      <ToggleButton label="日本時間も表示" isPressed={jst} onPressedChange={setJst} data-testid="share-jst" />
      {rows.length === 0 && <Text color="secondary" className="share-empty">{`${fmtDay(day)} の記録はありません。`}</Text>}
      <ol className="tl-list" aria-label={`${fmtDay(day)} のタイムライン`}>
        {rows.map(({ item, children }) => (
          <li key={item.id} className={`tl-row ${item.kind} ${item.status}`} data-testid="share-item" data-kind={item.kind}>
            <TimeCol item={item} jst={jst} />
            <span className="tl-rail" aria-hidden="true"><span className="tl-dot" /></span>
            <div className="tl-body">
              <div className="tl-card">
                <span className="tl-head">
                  <AppIcon name={KIND_ICON[item.kind]} size={16} color="accent" />
                  <Text size="sm" color="secondary">{kindName(item.kind)}</Text>
                  <StatusBadge item={item} />
                </span>
                <Text weight="semibold" textWrap="pretty" className="tl-title">{item.title}</Text>
                {item.session && <Text size="sm" color="secondary" textWrap="pretty">{[item.session.code, item.session.levelLabel, item.session.typeLabel].filter(Boolean).join(' / ')}</Text>}
                {(item.placeName || item.session?.room) && <Text size="sm" color="secondary" textWrap="pretty">{[item.placeName === item.title ? '' : item.placeName, item.session?.room].filter(Boolean).join(' / ')}</Text>}
                {item.text && item.kind !== 'session' && item.text !== item.title && <Text size="sm" textWrap="pretty" className="tl-text">{item.text}</Text>}
                {photos[item.id] && <span className="tl-grid"><Photo src={{ url: photos[item.id] }} alt={item.title} className="tl-photo" /></span>}
                {children.length > 0 && (
                  <span className="tl-kids">
                    {children.filter((c) => !photos[c.id]).map((c) => (
                      <span key={c.id} className="tl-kid" data-testid="share-child">
                        <AppIcon name={KIND_ICON[c.kind]} size={16} />
                        <Text size="sm" textWrap="pretty" className="tl-kid-text">{c.text || c.title}</Text>
                      </span>
                    ))}
                    {children.some((c) => photos[c.id]) && (
                      <span className="tl-grid">
                        {children.filter((c) => photos[c.id]).map((c) => (
                          <span key={c.id} className="tl-kid" data-testid="share-child"><Photo src={{ url: photos[c.id] }} alt={c.title} className="tl-kid-photo" /></span>
                        ))}
                      </span>
                    )}
                  </span>
                )}
              </div>
            </div>
          </li>
        ))}
      </ol>
      <footer className="share-foot">
        <Text size="xsm" color="secondary">共有リンクは発行した本人がいつでも取り消せます。取り消されると、このページはそれ以上見られなくなります。</Text>
      </footer>
    </div>
  );
}
