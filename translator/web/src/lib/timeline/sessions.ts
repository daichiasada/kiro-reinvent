import type { AppEvent } from '../events';
import { TYPE_LABEL, endMs, startMs } from '../events';
import { recoMeta } from '../recoMeta';
import type { SessionSummary } from './types';

/**
 * Session facts for the timeline and the report: title, code, type, level, track, venue, room, time and
 * the official catalog link. Descriptions and speakers are deliberately not ingested (EVENT_SOURCES.md).
 */
export const CATALOG_URL = 'https://registration.awsevents.com/flow/awsevents/reinvent2026/eventcatalog/page/eventcatalog';

export const LEVEL_LABEL: Record<number, string> = {
  100: 'L100 入門', 200: 'L200 基礎', 300: 'L300 中級', 400: 'L400 上級', 500: 'L500 エキスパート',
};

/** Catalog search deep link for a session code (same rule as re:Invent Picker). Null when the code is unusable. */
export function sourceLink(code?: string | null): string | null {
  const c = (code ?? '').trim();
  if (!/^[A-Za-z]{2,5}\d{2,4}(-[A-Za-z0-9]{1,6}){0,3}$/.test(c)) return null;
  return `${CATALOG_URL}?search=${encodeURIComponent(c)}`;
}

export function summarize(e: AppEvent, titlesJa?: Record<string, string>): SessionSummary {
  const m = recoMeta(e.code);
  return {
    eventId: e.id,
    title: e.title,
    titleJa: e.titleJa ?? titlesJa?.[e.id],
    code: e.code,
    typeLabel: e.label ?? TYPE_LABEL[e.type],
    level: m.level,
    levelLabel: m.level ? LEVEL_LABEL[m.level] : undefined,
    trackId: m.track.id,
    trackJa: m.track.ja,
    venueId: e.venueId,
    room: e.room,
    link: sourceLink(e.code),
  };
}

let titles: Promise<Record<string, string>> | undefined;
/** Japanese titles for catalog sessions, loaded on demand as a separate chunk (about 300 KB). */
export function loadTitlesJa(): Promise<Record<string, string>> {
  return (titles ??= import('../../data/titlesJa.json').then((m) => m.default as unknown as Record<string, string>).catch(() => ({})));
}

const HOUR_MS = 3_600_000;
/**
 * Resident (all-day) catalog listings: SWAG pickup, Merch Store, Expo booths, Self-Paced Labs. They are open all day
 * and not attended start to end, so the timeline does not show them as spans and never attaches anything to them.
 * Rule (catalog entries only, never the user's own events): length of 6h or more (any type, e.g. Lab workshops),
 * or type 'expo' longer than 3h, or type 'other' longer than 2.5h. Pure; derived from existing fields only.
 */
export function isResident(e: Pick<AppEvent, 'type' | 'start' | 'end' | 'source'>): boolean {
  if (e.source === 'user') return false;
  const len = endMs(e as AppEvent) - startMs(e as AppEvent);
  if (!(len > 0)) return false;
  if (len >= 6 * HOUR_MS) return true;
  if (e.type === 'expo') return len > 3 * HOUR_MS;
  if (e.type === 'other') return len > 2.5 * HOUR_MS;
  return false;
}
