import type { ApiItem } from './api';

/** Venue names as written into exports. Each one is matched by the translator's matchVenue (eventsParse.ts). */
export const VENUE_LABEL: Record<string, string> = {
  venetian: 'Venetian',
  'caesars-forum': 'Caesars Forum',
  'caesars-palace': 'Caesars Palace',
  wynn: 'Wynn',
  mgm: 'MGM Grand',
};
export const VENUE_CHOICES = Object.entries(VENUE_LABEL).map(([id, ja]) => ({ id, ja }));

const WEEK = ['日', '月', '火', '水', '木', '金', '土'];
/** "2026-12-01" to "12/1 (火)". */
export function dayLabel(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()} (${WEEK[d.getUTCDay()]})`;
}
/** Local wall-clock "HH:mm" from an ISO string that carries the Las Vegas offset. */
export const hm = (iso: string) => iso.slice(11, 16);

/** Venue and room as two parts. The catalog room starts with the venue ("Wynn/Encore / Level 1 / Brahms 4"). */
export function venueRoom(it: Pick<ApiItem, 'venueId' | 'room'>): { venue: string; room: string } {
  const parts = it.room.split(' / ');
  const venue = VENUE_LABEL[it.venueId] ?? '';
  if (venue) return { venue, room: parts.slice(1).join(' / ') };
  return { venue: '', room: it.room };
}
export const placeText = (it: Pick<ApiItem, 'venueId' | 'room'>) => {
  const { venue, room } = venueRoom(it);
  return [venue, room].filter(Boolean).join(' / ') || it.room;
};
