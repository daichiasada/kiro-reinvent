/**
 * Time handling. The conference is in Las Vegas, so every label uses an explicit
 * America/Los_Angeles zone and never the phone's zone (a phone still on JST would
 * otherwise show 9:00 sessions as 2:00).
 */
export const LA_TZ = 'America/Los_Angeles';
export const JST_TZ = 'Asia/Tokyo';
export type Zone = 'la' | 'jst';
const TZ: Record<Zone, string> = { la: LA_TZ, jst: JST_TZ };

const parts = (ms: number, zone: Zone) => {
  const p = new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ[zone], year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short',
  }).formatToParts(new Date(ms));
  const g = (t: string) => p.find((x) => x.type === t)!.value;
  return { y: g('year'), m: g('month'), d: g('day'), h: g('hour'), mi: g('minute'), wd: g('weekday') };
};

const WEEK_JA: Record<string, string> = { Sun: '日', Mon: '月', Tue: '火', Wed: '水', Thu: '木', Fri: '金', Sat: '土' };

/** "2026-11-30" in the given zone (LA by default). */
export function dayKey(ms: number, zone: Zone = 'la'): string {
  const p = parts(ms, zone);
  return `${p.y}-${p.m}-${p.d}`;
}

/** "9:00" (no leading zero on the hour). */
export function fmtTime(ms: number, zone: Zone = 'la'): string {
  const p = parts(ms, zone);
  return `${Number(p.h)}:${p.mi}`;
}

/** "9:00 - 10:00" in LA time. */
export const fmtRange = (start: number, end: number, zone: Zone = 'la') => `${fmtTime(start, zone)} - ${fmtTime(end, zone)}`;

/** "11/30 (月)" for a day key like "2026-11-30" (weekday of that calendar date). */
export function fmtDay(key: string): string {
  const [y, m, d] = key.split('-').map(Number);
  const wd = new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' });
  return `${m}/${d} (${WEEK_JA[wd] ?? wd})`;
}

/** Conference days (Sun to Fri) and the travel days next to them. */
export const TRIP_DAYS = ['2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04'];
export const TRAVEL_DAYS = ['2026-11-28', '2026-12-05'];
export const isTripDay = (key: string) => TRIP_DAYS.includes(key);

export interface DayGroup<T> {
  day: string;
  /** Conference days and adjacent travel days; other dates still appear under their own date. */
  inTrip: boolean;
  items: T[];
}

/** Group by LA date. All trip days (and travel days that have items) are listed, in date order. */
export function groupByDay<T extends { start: number }>(items: T[], keepEmpty = true): DayGroup<T>[] {
  const map = new Map<string, T[]>();
  if (keepEmpty) for (const d of TRIP_DAYS) map.set(d, []);
  for (const it of items) {
    const k = dayKey(it.start);
    map.set(k, [...(map.get(k) ?? []), it]);
  }
  return [...map.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([day, list]) => ({ day, inTrip: isTripDay(day) || TRAVEL_DAYS.includes(day), items: list.sort((a, b) => a.start - b.start) }));
}
