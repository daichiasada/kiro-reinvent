import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Layout, LayoutContent, LayoutPanel } from '@astryxdesign/core/Layout';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Text } from '@astryxdesign/core/Text';
import { ToggleButton } from '@astryxdesign/core/ToggleButton';
import { useToast } from '@astryxdesign/core/Toast';
import { useDesktop } from '../lib/useDesktop';
import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { errorMessage } from '../lib/aws';
import { laDate } from '../lib/eventsParse';
import { venueMatches } from '../lib/events';
import { newestDayAt, takeTimelineRequest } from '../lib/timeline/link';
import { placeById } from '../lib/venues';
import { answerPlan } from '../lib/timeline/actions';
import { importedToTimeline, nest, type ExportItem } from '../lib/timeline/export';
import { groupIndex, photoGroups } from '../lib/timeline/photoGroups';
import { loadTimeline, type TimelineData } from '../lib/timeline/load';
import { TRIP_DAYS, TRAVEL_DAYS, dayKey, fmtDay, fmtTime } from '../lib/timeline/time';
import { isOpKind, type TimelineItem, type TimelineKind } from '../lib/timeline/types';
import { setShowOpsPref, showOpsPref } from '../lib/oplog/settings';
import { DayTabs } from '../ui/DayTabs';
import { RecordSwitch } from '../ui/RecordSwitch';
import { iconEl } from '../ui/icons';
import { PhotoGalleryProvider } from '../ui/ZoomFrame';
import { makeShim } from './sharedShim';
import type { SharedTimeline } from '../lib/shareSync/readonlySource';
import { TimelineDetail } from './TimelineDetail';
import { TimelineExport } from './TimelineExport';
import { TimelineReport } from './TimelineReport';
import { TimelineShare } from './TimelineShare';
import { KIND_ICON, StatusBadge, ThumbGrid, TimeCol, ZoomPhoto, kindName, AppIcon, type PhotoSource } from './TimelineParts';
import { SummaryBatch } from './TimelineSummary';
import './place.css';
import './timeline.css';

const PAGE = 60;
type Filter = 'all' | 'session' | 'photo' | 'memo' | 'move' | 'conv' | 'ask' | 'usage' | 'voice' | 'reco' | 'report';
const FILTERS: { id: Filter; label: string; kinds: TimelineKind[] }[] = [
  { id: 'all', label: 'すべて', kinds: [] },
  { id: 'session', label: 'セッション', kinds: ['session'] },
  { id: 'photo', label: '写真', kinds: ['photo', 'cam'] },
  { id: 'memo', label: 'メモ', kinds: ['memo'] },
  { id: 'move', label: '移動', kinds: ['move', 'stay'] },
  { id: 'conv', label: '会話', kinds: ['conv'] },
  { id: 'ask', label: '質問', kinds: ['ask'] },
  { id: 'usage', label: '字幕・翻訳', kinds: ['captions', 'translate', 'announce'] },
  { id: 'voice', label: '音声操作', kinds: ['voice'] },
  { id: 'reco', label: 'おすすめ', kinds: ['reco'] },
  { id: 'report', label: '報告書', kinds: ['report'] },
];

/** タイムライン: when, where and what, per day, built from memos, photos, stamps and (optionally) the location log. */
export function TimelineView({ shared }: { shared?: SharedTimeline } = {}) {
  // 共有の閲覧専用表示: データは共有の投影から来る。端末内の保存先 (loadTimeline) は読まない。
  const [data, setData] = useState<TimelineData | null>(() => (shared ? makeShim(shared) : null));
  const [error, setError] = useState<string | null>(null);
  const [imported, setImported] = useState<{ items: TimelineItem[]; photos: Record<string, string> } | null>(null);
  const [requested] = useState(() => (shared ? null : takeTimelineRequest()));
  const [place, setPlace] = useState<string | null>(requested?.placeId ?? null);
  // With a place filter the list spans all days (grouped by day); the chip next to it can limit it to the selected day.
  const [allDays, setAllDays] = useState(true);
  const [day, setDay] = useState<string>(requested?.day ?? '');
  // Coming from a photo on the map: the 写真 filter lists every photo as its own row, so the requested one can be scrolled to.
  const [filter, setFilter] = useState<Filter>(requested?.itemId ? 'photo' : 'all');
  const [focusId, setFocusId] = useState<string | null>(requested?.itemId ?? null);
  const [jst, setJst] = useState(false);
  const [showHidden, setShowHidden] = useState(false);
  const [showOps, setShowOps] = useState(!shared && showOpsPref);
  const [limit, setLimit] = useState(PAGE);
  const [openId, setOpenId] = useState<string | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const showToast = useToast();
  const desktop = useDesktop();

  const readOnly = !!imported || !!shared;
  const reload = useCallback(async () => {
    if (shared) return;
    try {
      setData(await loadTimeline());
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [shared]);
  useEffect(() => void reload(), [reload]);

  const all = imported ? imported.items : data?.items;
  const days = useMemo(() => {
    const extra = new Set((all ?? []).map((i) => dayKey(i.start)));
    return [...TRAVEL_DAYS.slice(0, 1), ...TRIP_DAYS, ...TRAVEL_DAYS.slice(1)].filter((d) => TRIP_DAYS.includes(d) || extra.has(d))
      .concat([...extra].filter((d) => !TRIP_DAYS.includes(d) && !TRAVEL_DAYS.includes(d)))
      .sort();
  }, [all]);
  // First open: today if it is a trip day, else the first day that has anything.
  useEffect(() => {
    if (day || !all) return;
    const there = place ? newestDayAt(all, place) : undefined;
    if (there) return setDay(there);
    const today = laDate(Date.now());
    const first = days.find((d) => all.some((i) => dayKey(i.start) === d));
    setDay(TRIP_DAYS.includes(today) ? today : first ?? TRIP_DAYS[1]);
  }, [all, day, days, place]);

  const photoOf = useCallback((id: string): PhotoSource | undefined => {
    if (shared) { const h = shared.photoHashOf.get(id); return h ? { resolve: () => shared.resolver.resolve(h) } : undefined; }
    if (imported) return imported.photos[id] ? { url: imported.photos[id] } : undefined;
    const b = data?.blobs.get(id);
    return b ? { blob: b.thumb, small: b.thumb !== b.full, full: b.full } : undefined;
  }, [data, imported, shared]);

  const convTitled = (it: TimelineItem) => !!data?.convs.get(it.refs.find((r) => r.type === 'conv')?.id ?? '')?.title;
  const spanDays = !!place && allDays;
  const dayItems = useMemo(() => (all ?? []).filter((i) => (spanDays || dayKey(i.start) === day) && (showHidden || !i.hidden) && (showOps || !isOpKind(i.kind)) && (!place || venueMatches(i.placeId, place))), [all, day, showHidden, showOps, place, spanDays]);
  // 要約のないものをまとめて作る: the shown day (or the place's whole span), whatever the filters; hidden items are left out.
  const batchItems = useMemo(() => (all ?? []).filter((i) => !i.hidden && (spanDays || dayKey(i.start) === day) && (!place || venueMatches(i.placeId, place))), [all, day, place, spanDays]);
  const hiddenCount = useMemo(() => (all ?? []).filter((i) => (spanDays || dayKey(i.start) === day) && i.hidden && (!place || venueMatches(i.placeId, place))).length, [all, day, place, spanDays]);
  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const f of FILTERS) c[f.id] = f.id === 'all' ? dayItems.length : dayItems.filter((i) => f.kinds.includes(i.kind)).length;
    return c;
  }, [dayItems]);

  const groups = useMemo(() => groupIndex(photoGroups(all ?? [])), [all]);
  const byId = useMemo(() => new Map((all ?? []).map((i) => [i.id, i])), [all]);
  // With the operation log shown, a captions run owns its photos (they appear as thumbnails in its card), so they are not also loose rows.
  // Same test as runThumbs: a hidden or blob-less photo is not drawn by the run, so it keeps its own row.
  // Only the 全部/セッション views merge; the 写真 filter always lists every photo, and without the log nothing is merged.
  const runOwned = useMemo(() => {
    const own = new Set<string>();
    if (!showOps) return own;
    for (const i of dayItems) if (i.kind === 'captions') for (const l of i.links ?? []) { const p = byId.get(l); if (p?.kind === 'photo' && !p.hidden && photoOf(l)) own.add(l); }
    return own;
  }, [dayItems, showOps, byId, photoOf]);

  const rows = useMemo(() => {
    const kinds = FILTERS.find((f) => f.id === filter)!.kinds;
    // Photos, memos and so on sit inside their session unless the filter asks for exactly those items.
    if (filter === 'all' || filter === 'session') {
      const nodes = nest(runOwned.size ? dayItems.filter((i) => !runOwned.has(i.id)) : dayItems);
      if (filter === 'session') return nodes.filter((n) => n.item.kind === 'session');
      // A burst of unattached photos is one row (its first photo); the others stay reachable from its detail.
      const seen = new Set<string>();
      return nodes.filter(({ item }) => {
        const g = groups.get(item.id);
        if (!g || !g.key.startsWith('burst:')) return true;
        if (seen.has(g.key)) return false;
        seen.add(g.key);
        return true;
      });
    }
    return dayItems.filter((i) => kinds.includes(i.kind)).map((item) => ({ item, children: [] as TimelineItem[] }));
  }, [dayItems, filter, groups, runOwned]);

  useEffect(() => setLimit(PAGE), [day, filter]);

  // Read-once focus: make sure the row is within the page limit, scroll it into view, then forget it.
  useEffect(() => {
    if (!focusId || !all) return;
    const idx = rows.findIndex((r) => r.item.id === focusId);
    if (idx < 0) { if (day && all.length) setFocusId(null); return; }
    if (idx >= limit) { setLimit(idx + 1); return; }
    const el = document.querySelector(`[data-item-id="${focusId}"]`);
    if (el) { el.scrollIntoView({ block: 'center' }); setFocusId(null); }
  }, [focusId, rows, limit, all, day]);

  const answer = async (it: TimelineItem, status: 'attended' | 'skipped') => {
    const id = it.session?.eventId;
    if (!id) return;
    try {
      await answerPlan(id, status);
      showToast({ body: status === 'attended' ? '参加済みにしました' : '見送りにしました', isAutoHide: true });
      await reload();
    } catch (e) {
      showToast({ body: errorMessage(e), type: 'error', isAutoHide: true });
    }
  };

  // Row cover: a burst row shows its cover photo; every other row shows its own photo.
  const burstOf = (it: TimelineItem) => { const g = groups.get(it.id); return g && g.key.startsWith('burst:') && filter !== 'photo' ? g : undefined; };
  const open = all?.find((i) => i.id === openId) ?? null;
  const gapsToday = readOnly || spanDays ? [] : (data?.gaps ?? []).filter((g) => dayKey(g.start) === day && g.end - g.start >= 30 * 60_000);

  if (error) return <div className="timeline"><Banner status="error" title="タイムラインを読み込めませんでした" description={error} collapsible={false} /><Button label="再読み込み" onClick={() => void reload()} /></div>;
  if (!all) return <p className="empty"><Spinner label="読み込み中" /></p>;

  const shown = rows.slice(0, limit);
  const detail = (
    <TimelineDetail
      item={open}
      all={all}
      data={readOnly ? null : data}
      readOnly={readOnly}
      shared={shared}
      photos={imported?.photos}
      day={day}
      adding={adding}
      onClose={() => { setOpenId(null); setAdding(false); }}
      onChanged={reload}
      onOpen={setOpenId}
      jst={jst}
      docked={desktop}
    />
  );
  const list = (
    <div className="timeline" data-testid="timeline">
      {imported && (
        <Banner
          status="info"
          title="読み込んだタイムラインを表示中"
          description="閲覧のみです。このスマホには保存されません。"
          collapsible={false}
          data-testid="tl-imported"
        />
      )}
      {!spanDays && <DayTabs days={days} day={day} dayLabel={(d) => fmtDay(d).replace(' ', '')} onDay={setDay} />}
      <div className="chips scroll-row" role="group" aria-label="種類で絞り込む">
        {FILTERS.filter((f) => showOps || !f.kinds.some(isOpKind)).map((f) => (
          <ToggleButton
            key={f.id}
            label={`${f.label}${f.id !== 'all' ? ` ${counts[f.id]}` : ''}`}
            isPressed={filter === f.id}
            onPressedChange={() => setFilter(f.id)}
            data-testid={`tl-filter-${f.id}`}
          />
        ))}
      </div>
      {place && (
        <div className="chips" data-testid="tl-place-row">
          <ToggleButton label="すべての日" isPressed={allDays} onPressedChange={setAllDays} data-testid="tl-place-alldays" />
          <Button label={`場所: ${placeById(place)?.name ?? place} ×`} icon={iconEl('pin')} aria-label={`場所の絞り込み (${placeById(place)?.name ?? place}) を外す`} onClick={() => setPlace(null)} data-testid="tl-place-filter" />
        </div>
      )}
      <div className="chips">
        <div className="chips" role="group" aria-label="時刻の表示">
          <ToggleButton label="ラスベガス時間" isPressed={!jst} onPressedChange={() => setJst(false)} data-testid="tl-tz-la" />
          <ToggleButton label="日本時間も表示" isPressed={jst} onPressedChange={() => setJst(true)} data-testid="tl-tz-both" />
        </div>
        {!readOnly && <Button label="報告書を作る" icon={iconEl('sparkles')} variant="primary" onClick={() => setReportOpen(true)} data-testid="tl-report-open" />}
        {!shared && <Button label="書き出し・共有" icon={iconEl('share')} onClick={() => setExportOpen(true)} data-testid="tl-export-open" />}
        {!readOnly && <Button label="共有リンク" icon={iconEl('link')} onClick={() => setShareOpen(true)} data-testid="tl-share-open" />}
        {!readOnly && <Button label="ここにいた" icon={iconEl('plus')} onClick={() => setAdding(true)} data-testid="tl-add" />}
        {imported && <Button label="閉じる" icon={iconEl('close')} onClick={() => { setImported(null); setDay(''); }} data-testid="tl-imported-close" />}
        {!readOnly && <ToggleButton label="操作の記録を表示" icon={iconEl('history')} isPressed={showOps} onPressedChange={(v) => { setShowOps(v); setShowOpsPref(v); if (!v && FILTERS.find((f) => f.id === filter)!.kinds.some(isOpKind)) setFilter('all'); }} data-testid="tl-show-ops" />}
        {!shared && hiddenCount > 0 && <ToggleButton label={`非表示 ${hiddenCount} 件を表示`} isPressed={showHidden} onPressedChange={setShowHidden} data-testid="tl-show-hidden" />}
      </div>
      {!readOnly && data && <SummaryBatch items={batchItems} data={data} scope={spanDays ? `${placeById(place!)?.name ?? place} の全期間` : fmtDay(day)} onChanged={reload} />}
      {!readOnly && <RecordSwitch />}

      {shown.length === 0 && (
        <div className="empty-note" data-testid="tl-empty">
          <Text textWrap="pretty">{place ? `${spanDays ? '' : `${fmtDay(day)} の `}${placeById(place)?.name ?? place} の記録はありません。` : `${fmtDay(day)} の記録はまだありません。`}</Text>
          {place && <Button label="場所の絞り込みを外す" onClick={() => setPlace(null)} data-testid="tl-place-clear" />}
          <Text color="secondary" textWrap="pretty">メモや写真を残す、セッションにスタンプを押す、位置の記録をオンにすると、ここに並びます。</Text>
        </div>
      )}
      <ol className="tl-list" aria-label={spanDays ? `${placeById(place!)?.name ?? place} のタイムライン` : `${fmtDay(day)} のタイムライン`}>
        {shown.map(({ item, children }, idx) => {
          // Children that are photos (or a photo group) go below the card button; the rest are text inside it.
          const photoKids: { c: TimelineItem; g?: ReturnType<typeof groups.get> }[] = [];
          const textKids: TimelineItem[] = [];
          for (const c of children) {
            const g = groups.get(c.id);
            const inGroup = !!g && g.key === `session:${item.id}`;
            if (inGroup && g.cover.id !== c.id) continue;
            const sh = inGroup ? g.cover : c;
            if (inGroup || photoOf(sh.id)) photoKids.push({ c: sh, g: inGroup ? g : undefined });
            else textKids.push(c);
          }
          // Photos of a captions run (the row itself or one inside a session), in shutter order, as thumbnails at their times.
          const runThumbs = showOps ? [item, ...children].filter((c) => c.kind === 'captions')
            .flatMap((c) => (c.links ?? []).flatMap((l) => { const p = byId.get(l); return p && p.kind === 'photo' && !p.hidden && photoOf(l) ? [{ id: l, at: p.start }] : []; }))
            .sort((a, b) => a.at - b.at) : [];
          return (
          <Fragment key={item.id}>
          {spanDays && (idx === 0 || dayKey(shown[idx - 1].item.start) !== dayKey(item.start)) && (
            <li className="tl-day-head" data-testid="tl-day-head"><Text weight="semibold">{fmtDay(dayKey(item.start))}</Text></li>
          )}
          <li className={`tl-row ${item.kind} ${item.status} ${item.hidden ? 'is-hidden' : ''}`} data-testid="tl-item" data-item-id={item.id} data-kind={item.kind} data-status={item.status}>
            <TimeCol item={item} jst={jst} />
            <span className="tl-rail" aria-hidden="true"><span className="tl-dot" /></span>
            <div className="tl-body">
              <div className={`tl-card${item.kind === 'move' ? ' tl-move' : ''}`}>
                <button type="button" className="tl-main" aria-current={desktop && openId === item.id ? 'true' : undefined} onClick={() => setOpenId(item.id)} aria-label={`${fmtTime(item.start)} ${kindName(item.kind)} ${item.title}`}>
                  {item.kind === 'move' ? (
                    <span className="tl-head">
                      <AppIcon name={KIND_ICON[item.kind]} size={16} color="accent" />
                      <Text size="sm" color="secondary" textWrap="pretty" className="tl-title">{item.title}</Text>
                    </span>
                  ) : (
                    <>
                      <span className="tl-head">
                        <AppIcon name={KIND_ICON[item.kind]} size={16} color="accent" />
                        <Text size="sm" color="secondary">{kindName(item.kind)}</Text>
                        <StatusBadge item={item} />
                        {item.hidden && <Text size="sm" color="secondary">非表示</Text>}
                      </span>
                      <Text weight="semibold" textWrap="pretty" className="tl-title" data-testid={item.kind === 'conv' && convTitled(item) ? 'tl-summary' : undefined}>{item.title}</Text>
                      {item.kind === 'conv' && !readOnly && data && !convTitled(item) && <Text size="sm" color="secondary" className="tl-summary-none" data-testid="tl-summary-none">要約なし</Text>}
                      {item.kind === 'captions' && data?.excerpts.get(item.id) && <Text size="sm" color="secondary" className="tl-summary-clamp" data-testid="tl-excerpt">{data.excerpts.get(item.id)}</Text>}
                      {item.kind === 'captions' && data?.summaries.get(item.id) && <Text size="sm" textWrap="pretty" className="tl-summary-clamp" data-testid="tl-summary">{data.summaries.get(item.id)}</Text>}
                      {item.linked && <Text size="sm" color="secondary" textWrap="pretty" data-testid="tl-linked">{`セッション: ${item.linked.session.titleJa ?? item.linked.session.title}${item.linked.guess ? ' (推定)' : ''}`}</Text>}
                      {item.session && <Text size="sm" color="secondary" textWrap="pretty">{[item.session.code, item.session.levelLabel, item.session.typeLabel].filter(Boolean).join(' / ')}</Text>}
                      {(item.placeName !== item.title || item.session?.room) && (item.placeName || item.session?.room) && <Text size="sm" color="secondary" textWrap="pretty">{[item.placeName === item.title ? '' : item.placeName, item.session?.room].filter(Boolean).join(' / ')}</Text>}
                      {item.text && item.kind !== 'session' && item.text !== item.title && <Text size="sm" textWrap="pretty" className="tl-text">{item.text}</Text>}
                    </>
                  )}
                  {burstOf(item) && <Text size="sm" color="secondary" data-testid="tl-photo-count">{`+${burstOf(item)!.members.length - 1}枚`}</Text>}
                  {textKids.length > 0 && (
                    <span className="tl-kids">
                      {textKids.map((c) => (
                        <span key={c.id} className="tl-kid" data-testid="tl-attached">
                          <AppIcon name={KIND_ICON[c.kind]} size={16} />
                          <Text size="sm" textWrap="pretty" className="tl-kid-text">{isOpKind(c.kind) ? c.title : c.text || c.title}</Text>
                        </span>
                      ))}
                    </span>
                  )}
                </button>
                {/* Photos sit beside the card button, not in it: a zoom badge is a button and buttons cannot nest. */}
                {(burstOf(item) || photoOf(item.id) || photoKids.length > 0 || runThumbs.length > 0) && (
                  <div className="tl-media">
                    {runThumbs.length > 0 && (
                      <PhotoGalleryProvider>
                        <span className="tl-runphotos" data-testid="tl-run-photos">
                          {runThumbs.map((p) => (
                            <span key={p.id} className="tl-runphoto" data-testid="tl-run-photo">
                              <ZoomPhoto src={photoOf(p.id)} alt={`${fmtTime(p.at)} の写真`} className="tl-kid-photo" />
                              <Text size="sm" color="secondary">{fmtTime(p.at)}</Text>
                            </span>
                          ))}
                        </span>
                      </PhotoGalleryProvider>
                    )}
                    {burstOf(item)
                      ? <ThumbGrid members={burstOf(item)!.members} cover={burstOf(item)!.cover} photoOf={photoOf} coverClass="tl-photo" />
                      : photoOf(item.id) && <span className="tl-grid" data-testid="tl-grid"><ZoomPhoto src={photoOf(item.id)} alt={`${fmtTime(item.start)} の写真`} className="tl-photo" frameClass="tl-zf" /></span>}
                    {photoKids.map(({ c, g }) => (
                      <span key={c.id} className={`tl-kid${g ? ' tl-kid-group' : ''}`} data-testid="tl-attached">
                        <AppIcon name={KIND_ICON[c.kind]} size={16} />
                        {g && <Text size="sm" color="secondary" data-testid="tl-photo-count">{`+${g.members.length - 1}枚`}</Text>}
                        {g
                          ? <ThumbGrid members={g.members} cover={g.cover} photoOf={photoOf} coverClass="tl-kid-photo" />
                          : <ZoomPhoto src={photoOf(c.id)} alt={`${fmtTime(c.start)} の写真`} className="tl-kid-photo" />}
                      </span>
                    ))}
                  </div>
                )}
              </div>
              {item.needsConfirm && !readOnly && (
                <div className="tl-ask" data-testid="tl-confirm">
                  <Text size="sm" weight="semibold">参加しましたか?</Text>
                  <div className="chips">
                    <Button label="参加済み" variant="primary" onClick={() => void answer(item, 'attended')} data-testid="tl-attended" />
                    <Button label="見送り" onClick={() => void answer(item, 'skipped')} data-testid="tl-skipped" />
                  </div>
                </div>
              )}
            </div>
          </li>
          </Fragment>
          );
        })}
      </ol>
      {rows.length > shown.length && <Button label={`さらに表示 (残り ${rows.length - shown.length} 件)`} onClick={() => setLimit(limit + PAGE)} data-testid="tl-more" />}
      {gapsToday.length > 0 && (
        <Text size="sm" color="secondary" textWrap="pretty" data-testid="tl-gaps">
          {`位置が取れなかった時間: ${gapsToday.map((g) => `${fmtTime(g.start)} - ${fmtTime(g.end)}`).join('、')} (画面が消えていたため。滞在としては数えていません)`}
        </Text>
      )}

      {!desktop && detail}
      {!readOnly && (
        <TimelineReport isOpen={reportOpen} onOpenChange={setReportOpen} items={all} data={data} days={[...new Set(all.filter((i) => !i.hidden).map((i) => dayKey(i.start)))].sort()} />
      )}
      {!readOnly && data && <TimelineShare isOpen={shareOpen} onOpenChange={setShareOpen} items={all} overrides={data.overrides} data={data} onChanged={reload} />}
      {!shared && <TimelineExport
        isOpen={exportOpen}
        onOpenChange={setExportOpen}
        items={all}
        data={imported ? null : data}
        importedPhotos={imported?.photos}
        onImport={(items: ExportItem[], photos: Record<string, string>) => { setImported({ items: importedToTimeline(items), photos }); setDay(''); setFilter('all'); }}
      />}
    </div>
  );
  if (!desktop) return list;
  // Issue #41: the captions detail is a reading surface, not a 440px side panel. Use the whole content width while it is open.
  if (open?.kind === 'captions' && !adding) {
    return (
      <div className="tl-cap-full" data-testid="tl-cap-full">
        {detail}
      </div>
    );
  }
  // Desktop: list on the left, the selected item's detail on the right instead of the bottom sheet.
  return (
    <Layout
      content={<LayoutContent padding={0}>{list}</LayoutContent>}
      end={<LayoutPanel width={440} hasDivider padding={4} label="詳細">{detail}</LayoutPanel>}
    />
  );
}
