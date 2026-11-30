import { distanceM, placeAt } from '../venues';
import { putMissingIn } from '../idbUtil';
import type { Fix, Override } from './types';

/**
 * Opt-in location log for the timeline. Lives in its own IndexedDB
 * (`retranslate-timeline`) so the shared `retranslate` database (also opened by
 * the /voice/ bundle) never needs a version bump. Stores coarse samples only:
 * coordinates are rounded to 3 decimals (about 110 m) and the place id from the
 * venue circles. Nothing leaves the device. See TIMELINE_DESIGN.md.
 */
const DB_NAME = 'retranslate-timeline';
const PREF = 'timelineRec';
export const MIN_FIX_INTERVAL_MS = 60_000;
export const MIN_FIX_MOVE_M = 50;
/** While standing still, one sample every few minutes is enough to prove presence. */
export const FIX_HEARTBEAT_MS = 5 * 60_000;
/** Newest samples kept (about 14 days at one per 5 min). */
export const MAX_FIXES = 4000;

/** IndexedDB version of this database. Independent of TIMELINE_SCHEMA_VERSION (the export file format). */
const DB_VERSION = 1;
const round3 = (n: number) => Math.round(n * 1e3) / 1e3;

// ---- opt-in preference (default OFF) ----
export const isRecording = () => typeof localStorage !== 'undefined' && localStorage.getItem(PREF) === 'on';
export const setRecordingPref = (on: boolean) => localStorage.setItem(PREF, on ? 'on' : 'off');

// ---- database ----
let dbPromise: Promise<IDBDatabase> | undefined;
function db(): Promise<IDBDatabase> {
  return (dbPromise ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      // Create only what is missing, so a later version bump can never hit ConstraintError.
      const d = req.result;
      if (!d.objectStoreNames.contains('fixes')) d.createObjectStore('fixes', { keyPath: 'ts' });
      if (!d.objectStoreNames.contains('overrides')) d.createObjectStore('overrides', { keyPath: 'id' });
    };
    req.onsuccess = () => {
      const d = req.result;
      d.onversionchange = () => { d.close(); dbPromise = undefined; };
      resolve(d);
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('他のタブが古い版を開いています。閉じてから再読み込みしてください'));
  })).catch((e) => {
    dbPromise = undefined;
    throw e;
  });
}

type Store = 'fixes' | 'overrides';
function run<T>(store: Store, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  return db().then((d) => new Promise<T>((resolve, reject) => {
    const tx = d.transaction(store, mode);
    const req = fn(tx.objectStore(store));
    tx.oncomplete = () => resolve(req ? req.result : (undefined as T));
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('transaction aborted'));
  }));
}

// ---- fixes ----
/** Pure: the stored form of a raw position (rounded, with place). */
export function toFix(ts: number, lat: number, lng: number): Fix {
  const r = { lat: round3(lat), lng: round3(lng) };
  const place = placeAt(r.lat, r.lng);
  return { ts, ...r, ...(place ? { placeId: place.id } : {}) };
}

/** Pure: whether a new sample is worth storing after the previous stored one. */
export function shouldRecord(prev: Fix | undefined, next: Fix): boolean {
  if (!prev) return true;
  const since = next.ts - prev.ts;
  if (since < MIN_FIX_INTERVAL_MS) return false;
  return distanceM(prev, next) >= MIN_FIX_MOVE_M || since >= FIX_HEARTBEAT_MS || prev.placeId !== next.placeId;
}

let lastFix: Fix | undefined;

/** Appends a sample when recording is on and the throttle allows it. Never throws. */
export async function recordPosition(lat: number, lng: number, ts = Date.now()): Promise<boolean> {
  if (!isRecording()) return false;
  const fix = toFix(ts, lat, lng);
  if (!shouldRecord(lastFix, fix)) return false;
  lastFix = fix;
  try {
    await run('fixes', 'readwrite', (s) => void s.put(fix));
    await trimFixes();
    return true;
  } catch {
    lastFix = undefined;
    return false;
  }
}

async function trimFixes() {
  const n = await run<number>('fixes', 'readonly', (s) => s.count());
  if (n <= MAX_FIXES) return;
  await run('fixes', 'readwrite', (s) => {
    let drop = n - MAX_FIXES;
    const c = s.openCursor();
    c.onsuccess = () => {
      const cur = c.result;
      if (cur && drop-- > 0) { cur.delete(); cur.continue(); }
    };
  });
}

export const listFixes = async (): Promise<Fix[]> => (await run<Fix[]>('fixes', 'readonly', (s) => s.getAll())).sort((a, b) => a.ts - b.ts);

// ---- overrides (hide, time edit, "I was here", attach / detach) ----
export const listOverrides = () => run<Override[]>('overrides', 'readonly', (s) => s.getAll());
export const saveOverride = (o: Override) => run('overrides', 'readwrite', (s) => void s.put(o));
export const deleteOverride = (id: string) => run('overrides', 'readwrite', (s) => void s.delete(id));

// ---- usage and delete ----
export interface TimelineUsage {
  fixes: number;
  overrides: number;
  bytes: number;
}

export async function timelineUsage(): Promise<TimelineUsage> {
  const [fixes, overrides] = await Promise.all([
    run<Fix[]>('fixes', 'readonly', (s) => s.getAll()),
    run<Override[]>('overrides', 'readonly', (s) => s.getAll()),
  ]);
  const bytes = new Blob([JSON.stringify(fixes), JSON.stringify(overrides)]).size;
  return { fixes: fixes.length, overrides: overrides.length, bytes };
}

/** Deletes every sample and every edit. Recording stays as the user set it. */
export async function deleteAllTimeline() {
  lastFix = undefined;
  await run('fixes', 'readwrite', (s) => void s.clear());
  await run('overrides', 'readwrite', (s) => void s.clear());
}

// ---- backup / restore (see lib/backup.ts) ----
export const dumpTimelineDb = async () => ({
  fixes: await run<Fix[]>('fixes', 'readonly', (s) => s.getAll()),
  overrides: await run<Override[]>('overrides', 'readonly', (s) => s.getAll()),
});
/** Adds rows that are missing on this device; never overwrites. Returns how many were added. */
export async function restoreTimelineDb(d: { fixes?: Fix[]; overrides?: Override[] }): Promise<number> {
  let added = 0;
  for (const [store, key, rows] of [['fixes', 'ts', d.fixes], ['overrides', 'id', d.overrides]] as const) {
    if (!rows?.length) continue;
    let c: { added: number } = { added: 0 };
    await run(store, 'readwrite', (s) => void (c = putMissingIn(s, rows, key)));
    added += c.added;
  }
  return added;
}
