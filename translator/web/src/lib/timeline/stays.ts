import { distanceM } from '../venues';
import type { Fix } from './types';

/** Standing at one place at least this long counts as a stay. */
export const MIN_STAY_MS = 10 * 60_000;
/** No sample for this long means "unknown" (phone asleep, app closed), not "still there". */
export const GAP_MS = 20 * 60_000;
/** Unplaced samples (not inside a venue circle) belong to one spot within this distance. */
export const SAME_SPOT_M = 150;

export interface Stay {
  start: number;
  end: number;
  placeId?: string;
  lat: number;
  lng: number;
  fixes: number;
}
export interface Move {
  start: number;
  end: number;
  fromPlaceId?: string;
  toPlaceId?: string;
}
export interface Gap {
  start: number;
  end: number;
}
export interface Derived {
  stays: Stay[];
  moves: Move[];
  gaps: Gap[];
}

interface Run {
  fixes: Fix[];
}
const first = (r: Run) => r.fixes[0];
const last = (r: Run) => r.fixes[r.fixes.length - 1];

function sameSpot(r: Run, f: Fix): boolean {
  const a = first(r);
  if (a.placeId || f.placeId) return a.placeId === f.placeId;
  return distanceM(a, f) <= SAME_SPOT_M;
}

/** Splits samples into stays, the moves between stays, and gaps where samples are too far apart. */
export function deriveStays(input: Fix[], opts: { minStayMs?: number; gapMs?: number } = {}): Derived {
  const minStay = opts.minStayMs ?? MIN_STAY_MS;
  const gapMs = opts.gapMs ?? GAP_MS;
  const fixes = [...input].sort((a, b) => a.ts - b.ts);
  const gaps: Gap[] = [];
  // runs of consecutive samples at one spot with no gap; a gap or a change of spot ends the run
  const runs: Run[] = [];
  let cur: Run | undefined;
  for (const f of fixes) {
    if (cur) {
      const dt = f.ts - last(cur).ts;
      if (dt > gapMs) {
        gaps.push({ start: last(cur).ts, end: f.ts });
        cur = undefined;
      }
    }
    if (cur && sameSpot(cur, f)) cur.fixes.push(f);
    else {
      cur = { fixes: [f] };
      runs.push(cur);
    }
  }

  const stays: Stay[] = [];
  const moves: Move[] = [];
  let prevStay: Stay | undefined;
  for (const r of runs) {
    const a = first(r);
    const b = last(r);
    if (b.ts - a.ts >= minStay) {
      const s: Stay = { start: a.ts, end: b.ts, placeId: a.placeId, lat: a.lat, lng: a.lng, fixes: r.fixes.length };
      if (prevStay) {
        const gapBetween = gaps.some((g) => g.start >= prevStay!.end && g.end <= s.start);
        if (!gapBetween && (prevStay.placeId !== s.placeId || !prevStay.placeId)) {
          moves.push({ start: prevStay.end, end: s.start, fromPlaceId: prevStay.placeId, toPlaceId: s.placeId });
        }
      }
      stays.push(s);
      prevStay = s;
    }
  }
  return { stays, moves, gaps };
}
