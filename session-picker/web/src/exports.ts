import { placeText, venueRoom } from './labels';
import { sourceLink } from './core';
import type { ApiDay, ApiItem } from './api';

/**
 * CSV and ICS exports in the format the re:Translate イベント tab imports (reinvent-translator
 * web/src/lib/eventsParse.ts: CSV header `title,start,end,venue,room`, ICS VEVENT with SUMMARY, DTSTART, DTEND, LOCATION).
 * The source link goes only into ICS (URL and DESCRIPTION); CSV keeps its five columns so the importer is unaffected.
 * scripts/export-check.mjs parses these outputs with a copy of that parser on every build.
 */

const flat = (days: ApiDay[]): ApiItem[] => days.flatMap((d) => d.items);

/** Title shown in the calendar: session code and Japanese title. */
export function eventTitle(it: Pick<ApiItem, 'code' | 'titleJa' | 'title'>): string {
  const t = [it.code, it.titleJa || it.title].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  // A leading = + - @ is read as a formula by spreadsheets.
  return /^[=+\-@]/.test(t) ? `'${t}` : t;
}

function csvCell(v: string): string {
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/** `title,start,end,venue,room` with ISO start/end (Las Vegas offset). The BOM lets Excel read Japanese. */
export function toCsv(days: ApiDay[]): string {
  const rows = [['title', 'start', 'end', 'venue', 'room']];
  for (const it of flat(days)) {
    const { venue, room } = venueRoom(it);
    rows.push([eventTitle(it), it.start, it.end, venue, room]);
  }
  return '\uFEFF' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

const icsEsc = (s: string) => s.replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/;/g, '\\;').replace(/,/g, '\\,');
const icsUtc = (iso: string) => new Date(iso).toISOString().replace(/[-:]|\.\d{3}/g, '');

/** RFC 5545 line folding at 75 octets, never inside a UTF-8 character. */
export function fold(line: string): string[] {
  const enc = new TextEncoder();
  const out: string[] = [];
  let cur = '';
  let bytes = 0;
  let limit = 75;
  for (const ch of line) {
    const n = enc.encode(ch).length;
    if (bytes + n > limit) {
      out.push(cur);
      cur = ' ';
      bytes = 1;
      limit = 75;
    }
    cur += ch;
    bytes += n;
  }
  out.push(cur);
  return out;
}

export function toIcs(days: ApiDay[], now = new Date()): string {
  const stamp = icsUtc(now.toISOString());
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//re:Invent 2026 Session Picker//JA', 'CALSCALE:GREGORIAN'];
  for (const it of flat(days)) {
    const url = sourceLink(it);
    const desc = [it.title !== it.titleJa ? it.title : '', it.reason, url ? `元ページ (カタログ検索): ${url}` : ''].filter(Boolean).join('\n');
    lines.push(
      'BEGIN:VEVENT',
      `UID:${it.id.replace(/[^A-Za-z0-9-]/g, '-')}@reinvent-picker`,
      `DTSTAMP:${stamp}`,
      `DTSTART:${icsUtc(it.start)}`,
      `DTEND:${icsUtc(it.end)}`,
      `SUMMARY:${icsEsc(eventTitle(it))}`,
      `LOCATION:${icsEsc(placeText(it))}`,
      ...(url ? [`URL:${url}`] : []),
      ...(desc ? [`DESCRIPTION:${icsEsc(desc)}`] : []),
      'END:VEVENT',
    );
  }
  lines.push('END:VCALENDAR');
  return lines.flatMap(fold).join('\r\n') + '\r\n';
}
