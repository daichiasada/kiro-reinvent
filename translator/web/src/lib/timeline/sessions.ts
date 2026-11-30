import type { AppEvent } from '../events';
import { TYPE_LABEL } from '../events';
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
