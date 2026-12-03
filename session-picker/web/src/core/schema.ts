import { sha256Hex } from './hash';
import { TRACKS } from './meta';
import { FORMATS, type Experience, type Format, type Goal, type PickerInput } from './types';

/** Conference days with sessions (Las Vegas local dates). */
export const DAYS = ['2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04'] as const;
export const VENUE_IDS = ['venetian', 'caesars-forum', 'caesars-palace', 'wynn', 'mgm'] as const;
export const EXPERIENCES: Experience[] = ['saa', 'pro', 'expert'];
export const GOALS: Goal[] = ['basics', 'handson', 'latest', 'deep'];
export const LIMITS = { keywords: 200, avoid: 100, perDayMin: 2, perDayMax: 8, maxBody: 4000 } as const;

export const DEFAULT_INPUT: PickerInput = {
  experience: ['saa'],
  goal: ['handson'],
  tracks: [],
  keywords: '',
  formats: [],
  days: ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03'],
  timeFrom: '08:00',
  timeTo: '20:00',
  venues: [],
  avoid: '',
  englishAnxiety: false,
  perDay: 5,
};

/**
 * Free text: NFKC, strip control chars, HTML tags and angle brackets/backticks, collapse spaces, cut to max.
 * The result is only ever embedded in the prompt as quoted data.
 */
export function sanitizeText(v: unknown, max: number): string {
  if (typeof v !== 'string') return '';
  let t = v.normalize('NFKC');
  t = t.replace(/<[^>]*>/g, ' ').replace(/[<>`\\{}]/g, ' ');
  t = t.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, ' ');
  t = t.replace(/\s+/g, ' ').trim();
  return [...t].slice(0, max).join('');
}

export interface ValidationResult {
  ok: boolean;
  value?: PickerInput;
  errors: string[];
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * Allowlist validation. Unknown top-level fields are ignored (never forwarded), wrong types or values outside the
 * allowlists are errors. Missing fields take the defaults.
 */
export function validateInput(raw: unknown): ValidationResult {
  const errors: string[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, errors: ['入力はオブジェクトで指定してください'] };
  const o = raw as Record<string, unknown>;
  const d = DEFAULT_INPUT;

  /** Scalar (legacy) or array. Absent keeps the default, null or [] means no preference. */
  const manyOf = <T extends string>(k: string, list: readonly T[], def: T[]): T[] => {
    const v = o[k];
    if (v === undefined) return [...def];
    if (v === null) return [];
    const arr = typeof v === 'string' ? [v] : v;
    if (!Array.isArray(arr) || arr.length > list.length) {
      errors.push(`${k}: 許可されていない値です`);
      return [...def];
    }
    const out: T[] = [];
    for (const x of arr) {
      if (typeof x !== 'string' || !(list as readonly string[]).includes(x)) {
        errors.push(`${k}: 許可されていない値です`);
        continue;
      }
      if (!out.includes(x as T)) out.push(x as T);
    }
    return list.filter((x) => out.includes(x));
  };
  const listOf = <T extends string>(k: string, allow: readonly T[], max: number): T[] => {
    if (o[k] === undefined) return [];
    if (!Array.isArray(o[k]) || (o[k] as unknown[]).length > max) {
      errors.push(`${k}: 配列 (最大 ${max} 件) で指定してください`);
      return [];
    }
    const out: T[] = [];
    for (const x of o[k] as unknown[]) {
      if (typeof x !== 'string' || !(allow as readonly string[]).includes(x)) {
        errors.push(`${k}: 許可されていない値が含まれています`);
        continue;
      }
      if (!out.includes(x as T)) out.push(x as T);
    }
    return out;
  };
  const text = (k: string, max: number): string => {
    if (o[k] === undefined) return '';
    if (typeof o[k] !== 'string') {
      errors.push(`${k}: 文字列で指定してください`);
      return '';
    }
    if ((o[k] as string).length > max * 4) errors.push(`${k}: 長すぎます (最大 ${max} 文字)`);
    return sanitizeText(o[k], max);
  };
  /** Absent keeps the legacy default; null or '' means no limit (00:00 / 23:59). */
  const time = (k: string, def: string, open: string): string => {
    if (o[k] === undefined) return def;
    if (o[k] === null || o[k] === '') return open;
    if (typeof o[k] === 'string' && HHMM.test(o[k] as string)) return o[k] as string;
    errors.push(`${k}: HH:MM 形式で指定してください`);
    return def;
  };
  const bool = (k: string): boolean => {
    if (o[k] === undefined) return false;
    if (typeof o[k] === 'boolean') return o[k] as boolean;
    errors.push(`${k}: 真偽値で指定してください`);
    return false;
  };

  let perDay = d.perDay;
  if (o.perDay !== undefined && o.perDay !== null) {
    if (typeof o.perDay === 'number' && Number.isInteger(o.perDay) && o.perDay >= LIMITS.perDayMin && o.perDay <= LIMITS.perDayMax) perDay = o.perDay;
    else errors.push(`perDay: ${LIMITS.perDayMin} から ${LIMITS.perDayMax} の整数で指定してください`);
  }
  // Absent keeps the legacy default (4 days). An explicit empty list (or null) means no constraint: all conference days.
  let days = o.days === undefined ? [...d.days] : o.days === null ? [] : listOf('days', DAYS, DAYS.length);
  if (o.days !== undefined && days.length === 0) days = [...DAYS];
  const value: PickerInput = {
    experience: manyOf('experience', EXPERIENCES, d.experience),
    goal: manyOf('goal', GOALS, d.goal),
    tracks: listOf('tracks', Object.keys(TRACKS), 6),
    keywords: text('keywords', LIMITS.keywords),
    formats: listOf('formats', FORMATS.map((f) => f.id) as Format[], FORMATS.length),
    days: days.toSorted(),
    timeFrom: time('timeFrom', d.timeFrom, '00:00'),
    timeTo: time('timeTo', d.timeTo, '23:59'),
    venues: listOf('venues', VENUE_IDS, VENUE_IDS.length),
    avoid: text('avoid', LIMITS.avoid),
    englishAnxiety: bool('englishAnxiety'),
    perDay,
  };
  if (value.timeFrom >= value.timeTo && !errors.some((e) => e.startsWith('time'))) errors.push('timeFrom は timeTo より前にしてください');
  return errors.length ? { ok: false, errors } : { ok: true, value, errors };
}

/** Canonical JSON (sorted keys and sets) so equal inputs give equal hashes. */
export function normalizeInput(i: PickerInput): string {
  // Legacy shape: exactly one experience/goal is a plain string, so every hash computed before multi-select is unchanged.
  const one = <T extends string>(a: readonly T[] | T): T | T[] => {
    const l = (Array.isArray(a) ? [...a] : [a]) as T[];
    return l.length === 1 ? l[0] : l.toSorted();
  };
  const norm = {
    ...i,
    experience: one(i.experience),
    goal: one(i.goal),
    tracks: i.tracks.toSorted(),
    formats: i.formats.toSorted(),
    days: i.days.toSorted(),
    venues: i.venues.toSorted(),
    keywords: i.keywords.toLowerCase(),
    avoid: i.avoid.toLowerCase(),
  };
  return JSON.stringify(Object.fromEntries(Object.entries(norm).sort(([a], [b]) => (a < b ? -1 : 1))));
}
export const inputHash = (i: PickerInput): string => sha256Hex(normalizeInput(i));
