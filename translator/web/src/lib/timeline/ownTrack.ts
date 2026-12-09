import { dayKey } from './time';
import type { Fix } from './types';

/** Pure helpers for the map's 自分の記録 view: the owner's own local fixes, grouped by Los Angeles day. */

const HOUR = 3_600_000;
/** dayKey per whole UTC hour. LA's offset is a whole number of hours, so a day never changes inside one UTC hour.
 * Formatting a date is slow (tens of microseconds); with no limit on stored fixes this keeps 50,000 fixes fast. */
function hourlyDayKey() {
  const memo = new Map<number, string>();
  return (ts: number) => {
    const h = Math.floor(ts / HOUR);
    let k = memo.get(h);
    if (k === undefined) memo.set(h, (k = dayKey(h * HOUR)));
    return k;
  };
}

/** Fixes of one LA day, oldest first. */
export function fixesOfDay(fixes: Fix[], day: string): Fix[] {
  const key = hourlyDayKey();
  return fixes.filter((f) => key(f.ts) === day).sort((a, b) => a.ts - b.ts);
}

/** Days (LA) that have at least one fix, newest first. */
export function daysWithFixes(fixes: Fix[]): string[] {
  const key = hourlyDayKey();
  return [...new Set(fixes.map((f) => key(f.ts)))].sort().reverse();
}

/** Index of the last fix at or before `t` (0 when t is before all of them); -1 for no fixes. */
export function indexAt(day: Fix[], t: number): number {
  let best = day.length ? 0 : -1;
  for (let i = 0; i < day.length; i++) if (day[i].ts <= t) best = i;
  return best;
}

/** Shifts a "YYYY-MM-DD" key by whole days (calendar arithmetic, no time zone involved). */
export function shiftDay(key: string, delta: number): string {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + delta)).toISOString().slice(0, 10);
}
