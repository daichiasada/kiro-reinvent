import type { Fix, Override } from '../timeline/types';

/** Same window as timeline/build.ts FIX_NEAR_MS: a fix this close in time stands for where the photo was taken. */
export const NEAR_MS = 15 * 60_000;
/** Most pins ever handed to the map (newest first). Keeps the map light with thousands of photos. */
export const MAX_PINS = 500;

export type PhotoSource = 'entry' | 'cam';

/** Metadata only: never carries a blob. */
export interface PhotoMeta {
  source: PhotoSource;
  id: string;
  at: number;
  /** Issue #39: EXIF time (UTC ms). Preferred over `at` (an edited time still wins). */
  takenAt?: number;
  /** Issue #39: EXIF position. Preferred over the nearest fix. */
  takenPos?: { lat: number; lng: number };
}

export interface PhotoPoint extends PhotoMeta {
  /** Timeline item id (`entry:<id>` or `cam:<id>`), the key used by overrides. */
  itemId: string;
  /** Time used for placing, day filter, ordering and the timeline link: `override.start ?? at`. */
  effectiveAt: number;
  lat: number;
  lng: number;
  /** Distance in time to the fix that supplied the position. */
  gapMs: number;
  /** Where the position came from: the photo's own EXIF GPS or the nearest location fix. */
  from: 'exif' | 'fix';
}

export interface LocateResult {
  points: PhotoPoint[];
  /** Photos that got a position (before the cap, hidden excluded). */
  located: number;
  /** Photos considered (hidden excluded). */
  total: number;
  capped: boolean;
}

const validTime = (t: unknown): t is number => typeof t === 'number' && Number.isFinite(t);
const validPos = (q: { lat: number; lng: number } | undefined) =>
  q && typeof q.lat === 'number' && typeof q.lng === 'number' && Math.abs(q.lat) <= 90 && Math.abs(q.lng) <= 180 && !(q.lat === 0 && q.lng === 0) ? q : undefined;

export const itemIdOf = (m: PhotoMeta) => `${m.source}:${m.id}`;

/** Index of the fix nearest to `t` in time-sorted `fixes`, or -1 when empty. Binary search. */
export function nearestFixIndex(fixes: readonly Fix[], t: number): number {
  let lo = 0;
  let hi = fixes.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (fixes[mid].ts < t) lo = mid + 1;
    else hi = mid;
  }
  if (lo === 0) return fixes.length ? 0 : -1;
  if (lo === fixes.length) return fixes.length - 1;
  return t - fixes[lo - 1].ts <= fixes[lo].ts - t ? lo - 1 : lo;
}

/**
 * Pure. Photos carry only a timestamp, so the position is the photo's EXIF position (takenPos) or else the nearest recorded fix within NEAR_MS.
 * Photos with neither are dropped. Hidden photos (timeline override) are skipped. Never reads blobs.
 * An edited time (override.start) is honoured, like on the timeline.
 */
export function locatePhotos(
  photos: readonly PhotoMeta[],
  fixes: readonly Fix[],
  overrides: readonly Override[] = [],
  opts: { nearMs?: number; maxPins?: number } = {},
): LocateResult {
  const nearMs = opts.nearMs ?? NEAR_MS;
  const maxPins = opts.maxPins ?? MAX_PINS;
  const ov = new Map(overrides.map((o) => [o.id, o]));
  const sorted = fixes.every((f, i) => i === 0 || fixes[i - 1].ts <= f.ts) ? fixes : [...fixes].sort((a, b) => a.ts - b.ts);
  const points: PhotoPoint[] = [];
  let total = 0;
  for (const p of photos) {
    const itemId = itemIdOf(p);
    const o = ov.get(itemId);
    if (o?.hidden) continue;
    total++;
    const t = o?.start ?? (validTime(p.takenAt) ? p.takenAt : p.at);
    const pos = validPos(p.takenPos);
    if (pos) {
      points.push({ ...p, itemId, effectiveAt: t, lat: pos.lat, lng: pos.lng, gapMs: 0, from: 'exif' });
      continue;
    }
    const i = nearestFixIndex(sorted, t);
    if (i < 0) continue;
    const gapMs = Math.abs(sorted[i].ts - t);
    if (gapMs > nearMs) continue;
    points.push({ ...p, itemId, effectiveAt: t, lat: sorted[i].lat, lng: sorted[i].lng, gapMs, from: 'fix' });
  }
  points.sort((a, b) => b.effectiveAt - a.effectiveAt || (a.itemId < b.itemId ? -1 : 1));
  const located = points.length;
  return { points: points.slice(0, maxPins), located, total, capped: located > maxPins };
}
