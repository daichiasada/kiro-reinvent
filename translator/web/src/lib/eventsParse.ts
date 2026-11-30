import { VENUES, type Venue } from './venues';

/**
 * Pure helpers for the イベント tab: Las Vegas time handling and the paste / CSV / ICS
 * import parsers. No DOM, no IndexedDB, so they are easy to test.
 */
export const TZ = 'America/Los_Angeles';

export interface ParsedEvent {
  title: string;
  start: string; // ISO with offset
  end: string;
  venueId?: string;
  room: string;
  url?: string;
}

// ---------- time zone ----------
const pad = (n: number) => String(n).padStart(2, '0');

/** "-08:00" style offset of America/Los_Angeles at the given instant. */
export function laOffset(at: Date): string {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: TZ, timeZoneName: 'longOffset' }).formatToParts(at);
  const v = p.find((x) => x.type === 'timeZoneName')?.value ?? 'GMT-08:00';
  const m = /GMT([+-]\d{2}):?(\d{2})?/.exec(v);
  return m ? `${m[1]}:${m[2] ?? '00'}` : '-08:00';
}

/** Las Vegas wall-clock date + time ("2026-12-02", "09:30") to an ISO string with offset. */
export function laIso(date: string, time: string): string {
  const [h, mi] = time.split(':').map(Number);
  const guess = new Date(`${date}T${pad(h)}:${pad(mi)}:00Z`);
  // Offset at the target instant (use the guess as an approximation; DST edges are not relevant in Nov/Dec).
  return `${date}T${pad(h)}:${pad(mi)}:00${laOffset(guess)}`;
}

export function laParts(ms: number) {
  const p = new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(ms));
  const g = (t: string) => p.find((x) => x.type === t)!.value;
  return { date: `${g('year')}-${g('month')}-${g('day')}`, time: `${g('hour')}:${g('minute')}` };
}
export const laDate = (ms: number) => laParts(ms).date;
export const laTime = (ms: number) => laParts(ms).time;

// ---------- venue matching ----------
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9ぁ-んァ-ン一-龥]+/g, '');

const ALIASES: Record<string, string[]> = {
  venetian: ['venetian', 'palazzo', 'ベネチアン', 'ヴェネチアン', 'パラッツォ'],
  'caesars-forum': ['caesarsforum', 'forum', 'フォーラム'],
  'caesars-palace': ['caesarspalace', 'caesars', 'シーザース'],
  wynn: ['wynn', 'ウィン'],
  encore: ['encore', 'アンコール'],
  mgm: ['mgm', 'mgmgrand'],
};

/** Finds a venue named in free text (LOCATION field, "@venue" text). Longest alias wins. */
export function matchVenue(text: string): Venue | undefined {
  const t = norm(text);
  if (!t) return undefined;
  let best: { v: Venue; len: number } | undefined;
  for (const v of VENUES) {
    for (const a of [...(ALIASES[v.id] ?? []), norm(v.short), norm(v.name)]) {
      if (a && t.includes(a) && (!best || a.length > best.len)) best = { v, len: a.length };
    }
  }
  return best?.v;
}

// ---------- paste: one event per line ----------
const MD = /^(?:(\d{4})[-/])?(\d{1,2})[-/](\d{1,2})$/;

function toDate(tok: string, defaultYear: number): string | undefined {
  const m = MD.exec(tok);
  if (!m) return undefined;
  return `${m[1] ?? defaultYear}-${pad(+m[2])}-${pad(+m[3])}`;
}

/**
 * Paste/CSV dates without a year use this fixed year (re:Invent 2026), not the current year.
 * Write the year explicitly (YYYY-MM-DD) for other years.
 */
export const DEFAULT_YEAR = 2026;

/**
 * One event per line: `12/2 10:00-11:00 タイトル @Venetian Hall B`
 * (date as M/D or YYYY-MM-DD; time range H:MM-H:MM; `@会場 部屋` is optional).
 */
export function parseLines(text: string, defaultYear = DEFAULT_YEAR): { events: ParsedEvent[]; errors: string[] } {
  const events: ParsedEvent[] = [];
  const errors: string[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line) return;
    const m = /^(\S+)\s+(\d{1,2}:\d{2})\s*[-~〜–]\s*(\d{1,2}:\d{2})\s+(.+)$/.exec(line);
    const date = m && toDate(m[1], defaultYear);
    if (!m || !date) {
      errors.push(`${i + 1} 行目: 「日付 開始-終了 タイトル」の形式で書いてください`);
      return;
    }
    let title = m[4];
    let where = '';
    const at = title.search(/\s@|^@/);
    if (at >= 0) {
      where = title.slice(at).replace(/^\s*@/, '').trim();
      title = title.slice(0, at).trim();
    }
    if (!title) {
      errors.push(`${i + 1} 行目: タイトルが空です`);
      return;
    }
    events.push(build(title, laIso(date, m[2]), endIso(date, m[2], m[3]), where));
  });
  return { events, errors };
}

function endIso(date: string, start: string, end: string): string {
  // An end earlier than the start means the event runs past midnight.
  if (end.padStart(5, '0') >= start.padStart(5, '0')) return laIso(date, end);
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return laIso(d.toISOString().slice(0, 10), end);
}

function build(title: string, start: string, end: string, where: string, url?: string): ParsedEvent {
  const v = matchVenue(where);
  let room = where.trim();
  if (v) {
    // Strip the venue words so the room text keeps only the room ("@Venetian Hall B" -> "Hall B").
    for (const a of [...(ALIASES[v.id] ?? []), v.short, v.name]) room = room.replace(new RegExp(a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'ig'), ' ');
    room = room.replace(/[|,/]+/g, ' ').replace(/\s+/g, ' ').trim();
  }
  return { title, start, end, venueId: v?.id, room, ...(url ? { url } : {}) };
}

// ---------- CSV ----------
export function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let q = false;
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) {
      if (c === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((x) => x.trim())) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim())) rows.push(row);
  return rows;
}

/** `2026-12-02 10:00`, `2026-12-02T10:00`, `12/2 10:00`, or a full ISO string with offset. */
function toIso(v: string, defaultYear: number): string | undefined {
  const s = v.trim();
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(s) && /T/.test(s)) {
    const d = new Date(s);
    return Number.isNaN(+d) ? undefined : s;
  }
  const m = /^(\S+)[ T](\d{1,2}:\d{2})$/.exec(s);
  const date = m && toDate(m[1], defaultYear);
  return m && date ? laIso(date, m[2]) : undefined;
}

/** CSV with header `title,start,end,venue,room` (column order free, extra columns ignored). */
export function parseCsv(text: string, defaultYear = DEFAULT_YEAR): { events: ParsedEvent[]; errors: string[] } {
  const rows = parseCsvRows(text);
  const events: ParsedEvent[] = [];
  const errors: string[] = [];
  if (!rows.length) return { events, errors: ['データがありません'] };
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const col = (n: string) => head.indexOf(n);
  if (col('title') < 0 || col('start') < 0) return { events, errors: ['1 行目に title,start,end,venue,room のヘッダーが必要です'] };
  rows.slice(1).forEach((r, i) => {
    const get = (n: string) => (col(n) >= 0 ? (r[col(n)] ?? '').trim() : '');
    const title = get('title');
    const start = toIso(get('start'), defaultYear);
    if (!title || !start) {
      errors.push(`${i + 2} 行目: title と start (例 2026-12-02 10:00) が必要です`);
      return;
    }
    const end = toIso(get('end'), defaultYear) ?? new Date(+new Date(start) + 3_600_000).toISOString();
    const venueText = get('venue');
    const v = matchVenue(venueText);
    const room = get('room') || (v ? '' : venueText);
    events.push({ title, start, end, venueId: v?.id, room });
  });
  return { events, errors };
}

// ---------- ICS ----------
const unesc = (s: string) => s.replace(/\\n/gi, ' ').replace(/\\([,;\\])/g, '$1').trim();

function icsTime(prop: string, value: string, defaultYear: number): string | undefined {
  const v = value.trim();
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(v);
  if (!m) return undefined;
  const date = `${m[1]}-${m[2]}-${m[3]}`;
  if (m[4] === undefined) return laIso(date, '00:00'); // all-day
  if (m[7]) return `${date}T${m[4]}:${m[5]}:${m[6] ?? '00'}Z`;
  const tz = /TZID=([^;:]+)/i.exec(prop)?.[1]?.replace(/^"|"$/g, '');
  // A floating time (no TZID) is read as Las Vegas time. A named zone is converted with Intl.
  if (tz && tz !== TZ) {
    const iso = zonedIso(date, +m[4], +m[5], tz);
    if (iso) return iso;
  }
  return laIso(date, `${m[4]}:${m[5]}`);
}

/** Wall-clock time in an IANA zone to a UTC ISO string. Undefined if the zone is unknown. */
function zonedIso(date: string, h: number, mi: number, zone: string): string | undefined {
  try {
    const f = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    const wall = Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10), h, mi);
    const at = (t: number) => {
      const g = (ty: string) => +f.formatToParts(new Date(t)).find((x) => x.type === ty)!.value;
      return Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute')) - t; // zone offset at t
    };
    let t = wall - at(wall);
    t = wall - at(t);
    return new Date(t).toISOString();
  } catch {
    return undefined;
  }
}

export function parseIcs(text: string, defaultYear = DEFAULT_YEAR): { events: ParsedEvent[]; errors: string[] } {
  const lines = text.replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').split('\n');
  const events: ParsedEvent[] = [];
  const errors: string[] = [];
  let cur: Record<string, { prop: string; value: string }> | null = null;
  let n = 0;
  for (const line of lines) {
    if (/^BEGIN:VEVENT/i.test(line)) { cur = {}; n++; continue; }
    if (/^END:VEVENT/i.test(line) && cur) {
      const start = cur.DTSTART && icsTime(cur.DTSTART.prop, cur.DTSTART.value, defaultYear);
      const title = cur.SUMMARY ? unesc(cur.SUMMARY.value) : '';
      if (!title || !start) errors.push(`${n} 件目: SUMMARY と DTSTART が必要です`);
      else {
        const end = (cur.DTEND && icsTime(cur.DTEND.prop, cur.DTEND.value, defaultYear)) || new Date(+new Date(start) + 3_600_000).toISOString();
        events.push(build(title, start, end, cur.LOCATION ? unesc(cur.LOCATION.value) : '', cur.URL ? unesc(cur.URL.value) : undefined));
      }
      cur = null;
      continue;
    }
    if (!cur) continue;
    const i = line.indexOf(':');
    if (i < 0) continue;
    const prop = line.slice(0, i);
    cur[prop.split(';')[0].toUpperCase()] = { prop, value: line.slice(i + 1) };
  }
  if (!n) errors.push('VEVENT が見つかりません (.ics ファイルか確認してください)');
  return { events, errors };
}

/** Picks the right parser for pasted text. */
export function parseAny(text: string): { events: ParsedEvent[]; errors: string[] } {
  const t = text.trim();
  if (/^BEGIN:VCALENDAR/i.test(t) || /BEGIN:VEVENT/i.test(t)) return parseIcs(t);
  if (/^title\s*,/i.test(t)) return parseCsv(t);
  return parseLines(t);
}
