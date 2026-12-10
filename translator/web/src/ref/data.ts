import type { ProjDay, ProjItem, ProjManifest } from '../lib/shareSync/schema';
import type { TimelineItem } from '../lib/timeline/types';

/**
 * Data layer of the ReadOnly viewer (/ref/). Pure TypeScript: no AWS SDK, no IndexedDB, no db.ts, no mutating action.
 * The only network calls are same-origin GETs to /share-sync-api/ and the presigned photo URL it returns.
 * scripts/ref-viewer-check.mjs asserts that nothing under src/ref imports AWS or the on-device database.
 */
export const SHARE_ID_RE = /^#([0-9a-f-]{36})$/i;

export class ApiError extends Error {
  constructor(public code: string, message: string, public info: { wrong?: boolean; retryAfterSec?: number } = {}) { super(message); }
}

export interface Loaded { syncId: string; syncedAt: number; manifest: ProjManifest }
type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

/** Calls the sync-share API. The passcode goes in a header (never the URL); later calls use the short session token. */
export function makeApi(shareId: string, fetchFn: FetchFn = (u, i) => fetch(u, i), now: () => number = Date.now) {
  let code = '';
  let session = '';
  let sessionExp = 0;
  const call = async (path: string): Promise<Record<string, unknown>> => {
    const headers: Record<string, string> = {};
    if (session && sessionExp > now()) headers['x-share-session'] = session;
    else if (code) headers['x-share-code'] = encodeURIComponent(code);
    const res = await fetchFn(`/share-sync-api/${shareId}/${path}`, { cache: 'no-store', referrerPolicy: 'no-referrer', credentials: 'omit', headers });
    if (!res.ok) throw new ApiError('http', '読み込めませんでした。しばらくしてから開き直してください。');
    const j = (await res.json()) as Record<string, unknown>;
    if (j.ok !== true) throw new ApiError(String(j.error ?? 'error'), String(j.message ?? '読み込めませんでした'), { wrong: j.wrong === true, retryAfterSec: typeof j.retryAfterSec === 'number' ? j.retryAfterSec : undefined });
    if (typeof j.session === 'string' && typeof j.sessionExp === 'number') { session = j.session; sessionExp = j.sessionExp; }
    return j;
  };
  const withReauth = async (path: string) => {
    try { return await call(path); } catch (e) {
      // The session ended: use the passcode held in memory once.
      if (e instanceof ApiError && e.code === 'passcode' && code) { session = ''; return call(path); }
      throw e;
    }
  };
  return {
    async manifest(passcode?: string): Promise<Loaded> {
      if (passcode !== undefined) { code = passcode; session = ''; }
      const j = await withReauth('manifest');
      return { syncId: String(j.syncId), syncedAt: Number(j.syncedAt), manifest: j.manifest as ProjManifest };
    },
    async day(syncId: string, date: string): Promise<ProjDay> {
      return (await withReauth(`${syncId}/day/${date}`)).day as ProjDay;
    },
    /** A short-lived presigned URL for one photo of that sync. */
    async photoUrl(syncId: string, hash: string): Promise<string> {
      return String((await withReauth(`${syncId}/photo/${hash}`)).url);
    },
  };
}

/** A projection item as a TimelineItem, so the timeline components and `nest` can be reused. Nothing is editable. */
export function toTimelineItem(p: ProjItem): TimelineItem {
  return {
    id: p.id, kind: p.kind, start: p.start, end: p.end, placeName: p.placeName, status: p.status, title: p.title, text: p.text,
    refs: [], attachments: p.attachments, sessionId: p.sessionId, session: p.session, evidence: p.evidence, edited: p.edited, cover: p.cover, linked: p.linked, links: p.links,
  };
}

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
