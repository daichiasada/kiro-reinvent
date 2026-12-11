import { openTab, venueMatches } from '../events';
import { placeById } from '../venues';
import { dayKey } from './time';
import type { TimelineItem } from './types';

/**
 * Links between the timeline (time axis) and the map (place axis). Each side keeps its own view; a jump carries
 * the other axis through sessionStorage and is read once on mount, like the floor request in lib/events.ts.
 */

/** How far back the map can replay (same 30-day value as the team retention in lib/team.ts, which is not imported here so this file stays testable in node). */
export const MAP_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
/** Margin so an item right at the edge is still inside the data the map loads a moment later. */
export const MAP_WINDOW_MARGIN_MS = 5 * 60 * 1000;

export interface MapRequest { place: string; at?: number }
/** `itemId` is a timeline item id (`entry:<id>` or `cam:<id>`) to scroll into view; it is only a hint. */
export interface TimelineRequest { day?: string; placeId?: string; itemId?: string }

const MAP_KEY = 'openMapAt';
const TIMELINE_KEY = 'openTimelineAt';
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const ITEM_RE = /^(entry|cam):[A-Za-z0-9_-]{1,80}$/;

/** Validates untrusted input (sessionStorage text). Returns null when the place is unknown. */
export function parseMapRequest(raw: unknown): MapRequest | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.place !== 'string' || !placeById(r.place)) return null;
  const out: MapRequest = { place: r.place };
  if (typeof r.at === 'number' && Number.isFinite(r.at)) out.at = r.at;
  return out;
}

/** Validates untrusted input. Bad fields are dropped; returns null when nothing usable is left. */
export function parseTimelineRequest(raw: unknown): TimelineRequest | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const out: TimelineRequest = {};
  if (typeof r.day === 'string' && DAY_RE.test(r.day)) out.day = r.day;
  if (typeof r.placeId === 'string' && placeById(r.placeId)) out.placeId = r.placeId;
  if (typeof r.itemId === 'string' && ITEM_RE.test(r.itemId)) out.itemId = r.itemId;
  return out.day || out.placeId || out.itemId ? out : null;
}

/** Where to open the map for an item. `at` is set only while the map can still replay that moment. */
export function mapTargetOf(item: Pick<TimelineItem, 'placeId' | 'start'>, now: number): MapRequest | null {
  if (!item.placeId || !placeById(item.placeId)) return null;
  const within = Number.isFinite(item.start) && item.start <= now && now - item.start <= MAP_WINDOW_MS - MAP_WINDOW_MARGIN_MS;
  return within ? { place: item.placeId, at: item.start } : { place: item.placeId };
}

/** Latest day (LA) that has a visible item at this place. */
export function newestDayAt(items: Pick<TimelineItem, 'placeId' | 'start' | 'hidden'>[], placeId: string): string | undefined {
  let best: string | undefined;
  for (const i of items) {
    if (i.hidden || !venueMatches(i.placeId, placeId)) continue;
    const d = dayKey(i.start);
    if (!best || d > best) best = d;
  }
  return best;
}

// ---------- browser side ----------
function put(key: string, value: unknown) {
  try { sessionStorage.setItem(key, JSON.stringify(value)); } catch { /* storage blocked: the tab still opens */ }
}
function take(key: string): unknown {
  try {
    const v = sessionStorage.getItem(key);
    if (v === null) return null;
    sessionStorage.removeItem(key);
    return JSON.parse(v);
  } catch {
    return null;
  }
}

export function openMapAt(req: MapRequest) {
  put(MAP_KEY, req);
  openTab('map');
}
// A first mount can be thrown away before it commits (a child suspends while its chunk loads) and React then runs
// the state initializer again. The request is kept in memory for a moment so that second run still sees it.
const REMOUNT_MS = 3000;
let lastMap: { req: MapRequest; at: number } | null = null;
/** Called by MapView once its first mount has committed, so the request cannot be replayed on a later visit. */
export const settleMapRequest = () => { lastMap = null; };
/** Read once by MapView on mount. */
export function takeMapRequest(): MapRequest | null {
  const req = parseMapRequest(take(MAP_KEY));
  if (req) { lastMap = { req, at: Date.now() }; return req; }
  return lastMap && Date.now() - lastMap.at < REMOUNT_MS ? lastMap.req : null;
}

export function openTimelineAt(req: TimelineRequest) {
  put(TIMELINE_KEY, req);
  openTab('timeline');
}
/** Read once by TimelineView on mount. */
export const takeTimelineRequest = (): TimelineRequest | null => parseTimelineRequest(take(TIMELINE_KEY));

// ---------- own location history (Issue #37 phase D) ----------
/** Opens the map's 自分の記録 view. `at` is the moment to select on that day. */
export interface OwnRequest { day: string; at?: number }
const OWN_KEY = 'openOwnAt';

/** Validates untrusted input (sessionStorage text). */
export function parseOwnRequest(raw: unknown): OwnRequest | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.day !== 'string' || !DAY_RE.test(r.day)) return null;
  const out: OwnRequest = { day: r.day };
  if (typeof r.at === 'number' && Number.isFinite(r.at)) out.at = r.at;
  return out;
}

/** Items older than the team replay window open the owner's own local history for that day and time. Null for newer or future items. */
export function ownTargetOf(item: Pick<TimelineItem, 'start'>, now: number): OwnRequest | null {
  if (!Number.isFinite(item.start) || item.start > now) return null;
  if (now - item.start <= MAP_WINDOW_MS - MAP_WINDOW_MARGIN_MS) return null;
  return { day: dayKey(item.start), at: item.start };
}

export function openOwnHistoryAt(req: OwnRequest) {
  put(OWN_KEY, req);
  openTab('map');
}
let lastOwn: { req: OwnRequest; at: number } | null = null;
export const settleOwnRequest = () => { lastOwn = null; };
/** Read once by MapView on mount (kept briefly for a discarded first mount, see takeMapRequest). */
export function takeOwnRequest(): OwnRequest | null {
  const req = parseOwnRequest(take(OWN_KEY));
  if (req) { lastOwn = { req, at: Date.now() }; return req; }
  return lastOwn && Date.now() - lastOwn.at < REMOUNT_MS ? lastOwn.req : null;
}
