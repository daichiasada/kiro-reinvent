import type { ProjDay, ProjItem } from '../lib/shareSync/schema';
import type { TimelineItem } from '../lib/timeline/types';

/**
 * Data layer of the ReadOnly viewer (/ref/). Pure TypeScript: no AWS SDK, no IndexedDB, no db.ts, no mutating action.
 * The only network calls are same-origin GETs to /share-sync-api/ and the presigned photo URL it returns.
 * The API layer now lives in lib/shareSync/readonlySource.ts (checked by scripts/readonly-source-check.mjs); this file re-exports it until /ref/ is removed.
 */
export const SHARE_ID_RE = /^#([0-9a-f-]{36})$/i;

export { ApiError, makeApi, toTimelineItem } from '../lib/shareSync/readonlySource';
export type { Loaded } from '../lib/shareSync/readonlySource';

/** All text of one item the search looks at: the card, its summary, its conversation and its caption text. */
export function searchText(day: Pick<ProjDay, 'summaries' | 'conversations' | 'captionText'>, p: ProjItem): string {
  const parts: (string | undefined)[] = [p.title, p.text, p.placeName, p.session?.room, p.session?.code, p.linked?.session.title];
  const sm = day.summaries[p.id];
  if (sm) parts.push(sm.overview, ...sm.points, ...sm.notes);
  const cv = day.conversations[p.id];
  if (cv) parts.push(cv.title, ...cv.items.flatMap((l) => [l.original, l.translated]));
  const ct = day.captionText[p.id];
  if (ct) parts.push(...ct.flatMap((l) => [l.en, l.ja]));
  return parts.filter(Boolean).join('\n').toLowerCase();
}

export type Filter = 'all' | 'session' | 'photo' | 'memo' | 'summary' | 'place';
export const FILTER_LABEL: Record<Filter, string> = { all: 'すべて', session: 'セッション', photo: '写真', memo: 'メモ', summary: '字幕の要約', place: '場所' };

export function matchesFilter(day: Pick<ProjDay, 'summaries'>, p: ProjItem, f: Filter): boolean {
  switch (f) {
    case 'all': return true;
    case 'session': return p.kind === 'session';
    case 'photo': return p.kind === 'photo' || p.kind === 'cam' || !!p.photo;
    case 'memo': return p.kind === 'memo';
    case 'summary': return !!day.summaries[p.id];
    case 'place': return p.kind === 'stay' || p.kind === 'move';
  }
}

/** Items of one day after the kind filter and the search text. Order is the day file's order. */
export function visibleItems(day: ProjDay, filter: Filter, query: string): ProjItem[] {
  const q = query.trim().toLowerCase();
  return day.items.filter((p) => matchesFilter(day, p, filter) && (!q || searchText(day, p).includes(q)));
}

export interface Node { item: TimelineItem; children: TimelineItem[] }
/** Top-level rows in time order, with items attached to a session nested under it (same rule as lib/timeline/export.ts nest). */
export function nest(items: TimelineItem[]): Node[] {
  const byId = new Map(items.map((i) => [i.id, i]));
  const nodes: Node[] = [];
  for (const it of items) {
    if (it.sessionId && byId.has(it.sessionId)) continue;
    nodes.push({ item: it, children: it.kind === 'session' ? it.attachments.map((a) => byId.get(a)).filter((x): x is TimelineItem => !!x) : [] });
  }
  return nodes;
}
