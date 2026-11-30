import { run } from './db';
import { laDate, type ParsedEvent } from './eventsParse';
import { VENUES, venueAt, venueById } from './venues';

/**
 * Stamp rally data model. Events come from the bundled public catalog
 * (src/data/events.json, see EVENT_SOURCES.md) and from what the user adds or
 * imports. Plans and user events live only on this device (IndexedDB).
 */
export type EventType = 'keynote' | 'session' | 'workshop' | 'chalk-talk' | 'expo' | 'party' | 'other';

export interface AppEvent {
  id: string;
  title: string;
  titleJa?: string;
  start: string; // ISO with America/Los_Angeles offset
  end: string;
  venueId?: string;
  room: string;
  type: EventType;
  /** Catalog session type as printed (e.g. "Breakout session"). */
  label?: string;
  code?: string;
  /** 'catalog' / 'agenda' = bundled public data, 'user' = added or imported on this device. */
  source: 'catalog' | 'agenda' | 'user';
  url?: string;
}

export type PlanStatus = 'planned' | 'skipped' | 'attended';
export interface Plan {
  eventId: string;
  status: PlanStatus;
  stampedAt?: number;
  /** Venue where the stamp was pressed (may differ from the event venue, e.g. Wynn/Encore). */
  stampVenue?: string;
  via?: 'manual' | 'geofence' | 'checkin';
  note?: string;
}

export const TYPE_LABEL: Record<EventType, string> = {
  keynote: '基調講演', session: 'セッション', workshop: 'ワークショップ', 'chalk-talk': 'チョークトーク', expo: 'Expo / 展示', party: 'パーティー', other: 'その他',
};

export const DAYS = ['2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04'];
/** Days that count for the 「全日制覇」 achievement (the conference days Mon to Fri). */
export const CONFERENCE_DAYS = DAYS.slice(1);

export const startMs = (e: AppEvent) => +new Date(e.start);
export const endMs = (e: AppEvent) => +new Date(e.end);
export const dayOf = (e: AppEvent) => laDate(startMs(e));

// ---------- bundled data ----------
export interface Bundled {
  retrievedAt: string;
  sources: Record<string, string>;
  events: AppEvent[];
}
let bundled: Promise<Bundled> | undefined;
export function loadBundled(): Promise<Bundled> {
  return (bundled ??= import('../data/events.json').then((m) => m.default as unknown as Bundled));
}

// ---------- storage ----------
export const listUserEvents = () => run<AppEvent[]>('events', 'readonly', (s) => s.getAll());
export const saveUserEvent = (e: AppEvent) => run('events', 'readwrite', (s) => void s.put(e));
export async function deleteUserEvent(id: string) {
  await run('events', 'readwrite', (s) => void s.delete(id));
  await run('plans', 'readwrite', (s) => void s.delete(id));
}
export const listPlans = () => run<Plan[]>('plans', 'readonly', (s) => s.getAll());
export const savePlan = (p: Plan) => run('plans', 'readwrite', (s) => void s.put(p));
export const deletePlan = (eventId: string) => run('plans', 'readwrite', (s) => void s.delete(eventId));

export function fromParsed(p: ParsedEvent): AppEvent {
  return {
    id: `user-${crypto.randomUUID()}`, title: p.title, start: p.start, end: p.end, venueId: p.venueId, room: p.room,
    type: 'other', source: 'user', ...(p.url ? { url: p.url } : {}),
  };
}

/** Plan after the user taps one of the three buttons (tapping the active one clears it). */
export function nextPlan(old: Plan | undefined, eventId: string, status: PlanStatus, stamp?: { venue?: string; via: NonNullable<Plan['via']> }): Plan | null {
  if (old?.status === status && !stamp) return null;
  if (status === 'attended') {
    return { ...old, eventId, status, stampedAt: Date.now(), stampVenue: stamp?.venue, via: stamp?.via ?? 'manual' };
  }
  return { eventId, status, note: old?.note };
}

// ---------- conflicts ----------
/** Long all-day items (Expo, Customer Showcase) would overlap everything, so they never conflict. */
const canConflict = (e: AppEvent) => e.type !== 'expo' && endMs(e) - startMs(e) <= 4 * 3_600_000;

/** For each event the user plans to attend, the other planned events it overlaps in time. */
export function findConflicts(events: AppEvent[], plans: Map<string, Plan>): Map<string, AppEvent[]> {
  const mine = events
    .filter((e) => (plans.get(e.id)?.status === 'planned' || plans.get(e.id)?.status === 'attended') && canConflict(e))
    .sort((a, b) => startMs(a) - startMs(b));
  const out = new Map<string, AppEvent[]>();
  for (let i = 0; i < mine.length; i++) {
    for (let j = i + 1; j < mine.length && startMs(mine[j]) < endMs(mine[i]); j++) {
      out.set(mine[i].id, [...(out.get(mine[i].id) ?? []), mine[j]]);
      out.set(mine[j].id, [...(out.get(mine[j].id) ?? []), mine[i]]);
    }
  }
  return out;
}

// ---------- venues ----------
/** The catalog lists Wynn and Encore together; standing in either one counts. */
export function venueMatches(eventVenue: string | undefined, here: string | undefined): boolean {
  if (!eventVenue || !here) return false;
  if (eventVenue === here) return true;
  return (eventVenue === 'wynn' || eventVenue === 'encore') && (here === 'wynn' || here === 'encore');
}

export const STAMP_LEAD_MS = 15 * 60_000;
export const inStampWindow = (e: AppEvent, now: number) => now >= startMs(e) - STAMP_LEAD_MS && now <= endMs(e);

// ---------- where am I (latest known position, never starts its own watcher) ----------
export interface Fix {
  venue?: string;
  ts: number;
  from: 'gps' | 'checkin';
  acc?: number;
}
const FIX_MAX_AGE = 10 * 60_000;
const CHECKIN_KEY = 'lastCheckinVenue';

/** Called when the user checks in on a floor map; lets the イベント tab offer a stamp. */
export function noteCheckin(venue: string | undefined) {
  if (venue) localStorage.setItem(CHECKIN_KEY, JSON.stringify({ venue, ts: Date.now() }));
}
export function recentCheckin(now = Date.now()): Fix | undefined {
  try {
    const c = JSON.parse(localStorage.getItem(CHECKIN_KEY) ?? 'null') as { venue: string; ts: number } | null;
    return c && now - c.ts < 30 * 60_000 ? { venue: c.venue, ts: c.ts, from: 'checkin' } : undefined;
  } catch {
    return undefined;
  }
}

export function fixFromPosition(p: { lat: number; lng: number; acc?: number; ts: number }): Fix {
  return { venue: venueAt(p.lat, p.lng)?.id, ts: p.ts, from: 'gps', acc: p.acc };
}
export const fixFresh = (f: Fix | undefined, now = Date.now()) => !!f && now - f.ts < FIX_MAX_AGE;

/** Planned events the user can stamp right now from where they are. */
export function stampable(events: AppEvent[], plans: Map<string, Plan>, fixes: (Fix | undefined)[], now: number) {
  const out: { event: AppEvent; fix: Fix }[] = [];
  const usable = fixes.filter((f): f is Fix => fixFresh(f, now) && !!f?.venue);
  for (const e of events) {
    if (plans.get(e.id)?.status !== 'planned' || !inStampWindow(e, now)) continue;
    const fix = usable.find((f) => venueMatches(e.venueId, f.venue));
    if (fix) out.push({ event: e, fix });
  }
  return out;
}

// ---------- gamification ----------
export interface Progress {
  stamped: number;
  total: number; // planned + attended
  venues: Set<string>;
  days: Set<string>;
  achievements: { id: string; label: string; done: boolean }[];
}

export function progress(events: AppEvent[], plans: Map<string, Plan>): Progress {
  const byId = new Map(events.map((e) => [e.id, e]));
  let stamped = 0;
  let total = 0;
  const venues = new Set<string>();
  const days = new Set<string>();
  for (const p of plans.values()) {
    if (p.status === 'skipped') continue;
    if (byId.has(p.eventId)) total++;
    if (p.status !== 'attended') continue;
    const e = byId.get(p.eventId);
    stamped++;
    const v = p.stampVenue ?? e?.venueId;
    if (v && venueById(v)) venues.add(v);
    if (e) days.add(dayOf(e));
  }
  return {
    stamped, total, venues, days,
    achievements: [
      { id: 'first', label: '初スタンプ', done: stamped >= 1 },
      { id: 'days', label: '全日制覇 (11/30〜12/4)', done: CONFERENCE_DAYS.every((d) => days.has(d)) },
      { id: 'venues', label: '全会場制覇 (6 会場)', done: venueIds().every((v) => venues.has(v)) },
    ],
  };
}

const venueIds = () => VENUES.map((v) => v.id);

// ---------- navigation to the 位置 tab ----------
export const GOTO_EVENT = 'retranslate:goto';
const FLOOR_KEY = 'openFloorVenue';
export interface FloorRequest {
  venue: string;
  /** Floor level (FloorMap.level) to open, when one was asked for. */
  floor?: number;
}
/** Stored as "<venueId>" or "<venueId>@<floor>", so values written by older code still parse. */
export function setFloorRequest(venueId: string, floor?: number) {
  sessionStorage.setItem(FLOOR_KEY, Number.isInteger(floor) ? `${venueId}@${floor}` : venueId);
}
/** Asks the shell to switch to another tab (see App.tsx TABS). */
export const openTab = (id: string) => window.dispatchEvent(new CustomEvent(GOTO_EVENT, { detail: id }));
export function openFloorMap(venueId: string, floor?: number) {
  setFloorRequest(venueId, floor);
  window.dispatchEvent(new CustomEvent(GOTO_EVENT, { detail: 'map' }));
}
/** Read once by MapView on mount. */
export function takeFloorRequest(): FloorRequest | null {
  const v = sessionStorage.getItem(FLOOR_KEY);
  if (!v) return null;
  sessionStorage.removeItem(FLOOR_KEY);
  const m = /^(.+)@(-?\d+)$/.exec(v);
  return m ? { venue: m[1], floor: Number(m[2]) } : { venue: v };
}
