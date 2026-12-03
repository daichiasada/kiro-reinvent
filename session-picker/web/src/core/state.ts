import { sanitizeText, validateInput, DAYS } from './schema';
import { recoMeta } from './meta';
import { FORMAT_JA, formatOf } from './select';
import type { PickerEvent, PickerInput } from './types';

/**
 * Saved picker state (the machine readable half of the exported HTML, see docs/HTML_EXPORT_SPEC.md).
 * Pure TypeScript with no DOM or Node APIs so the Lambda can import it for phase 2 (chat and session memory).
 * Results keep only ids, ranks and reasons. Titles, times and rooms are rebuilt from the bundled catalog on import.
 */
export const STATE_SCHEMA = 'reinvent-picker-state';
/** v2: input.experience/goal may be arrays and form.role/years are lists. Version 1 files are still read (see parseState). */
export const STATE_VERSION = 2;
/** Upper bound for a state file (bytes). Larger files are refused before parsing. */
export const MAX_STATE_BYTES = 512 * 1024;

export const STATE_LIMITS = { turns: 40, turnText: 2000, chatSummary: 2000, reason: 300, summary: 400, itemsPerDay: 40, list: 8, label: 60 } as const;

export interface FormExtras {
  /** Text typed in the free text box, without the profile words that are appended to input.keywords. */
  keywords: string;
  /** Multi-select lists. Version 1 stored a single string (read as a one element list). */
  role: string[];
  years: string[];
  certs: string[];
  services: string[];
}
export interface ChatTurn {
  role: 'user' | 'assistant';
  text: string;
}
/** Session memory of the chat: recent turns, a summary of older ones, and how many user messages were sent. */
export interface ChatState {
  turns: ChatTurn[];
  summary: string;
  /** Optional (added in phase 2 without a version change). Missing means the number of user turns kept. */
  turnCount?: number;
}
export interface StateItem {
  code: string;
  id: string;
  /** 1 = first candidate of a slot, 2 = second candidate, stored right after its first candidate. */
  rank: 1 | 2;
  reason: string;
  source: 'ai' | 'rule';
}
export interface StateDay {
  date: string;
  items: StateItem[];
}
export interface StateResult {
  summary: string;
  mode: 'ai' | 'fallback';
  /** 16 hex of the normalized input hash (share link key), or '' when unknown. */
  inputHash: string;
  /** Optional (no version change): which model made the plan. Missing in older files (means default). */
  model?: 'default' | 'ergo';
  days: StateDay[];
}
export interface PickerState {
  schema: typeof STATE_SCHEMA;
  version: number;
  createdAt: string;
  dataset: { eventsHash: string; count: number };
  input: PickerInput;
  form: FormExtras;
  chat: ChatState;
  result: StateResult | null;
}

export const emptyChat = (): ChatState => ({ turns: [], summary: '', turnCount: 0 });

/** Shape of what the UI holds after a recommendation (a subset of the API response). */
export interface ResultLike {
  summary: string;
  mode: 'ai' | 'fallback';
  inputHash?: string;
  model?: 'default' | 'ergo';
  days: { date: string; items: { id: string; code: string; reason: string; source: 'ai' | 'rule'; alt?: { id: string; code: string; reason: string; source: 'ai' | 'rule' } }[] }[];
}

export function buildState(p: { input: PickerInput; form: FormExtras; result: ResultLike | null; dataset: PickerState['dataset']; chat?: ChatState; now?: Date }): PickerState {
  const items = (d: ResultLike['days'][number]): StateItem[] =>
    d.items.flatMap((it) => [
      { code: it.code, id: it.id, rank: 1 as const, reason: it.reason, source: it.source },
      ...(it.alt ? [{ code: it.alt.code, id: it.alt.id, rank: 2 as const, reason: it.alt.reason, source: it.alt.source }] : []),
    ]);
  return {
    schema: STATE_SCHEMA,
    version: STATE_VERSION,
    createdAt: (p.now ?? new Date()).toISOString(),
    dataset: p.dataset,
    input: p.input,
    form: p.form,
    chat: p.chat ?? emptyChat(),
    result: p.result ? { summary: p.result.summary, mode: p.result.mode, inputHash: p.result.inputHash ?? '', ...(p.result.model === 'ergo' || p.result.model === 'default' ? { model: p.result.model } : {}), days: p.result.days.map((d) => ({ date: d.date, items: items(d) })) } : null,
  };
}

export type ParseResult = { ok: true; state: PickerState; warnings: string[] } | { ok: false; error: string };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const own = (o: Record<string, unknown>, k: string): unknown => (Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);
const ID_RE = /^[A-Za-z0-9._-]{1,40}@\d{4}-\d\d-\d\d(T\d\d:\d\d)?$/;
const CODE_RE = /^[A-Za-z0-9-]{0,40}$/;
const ISO_RE = /^\d{4}-\d\d-\d\dT[\d:.]{5,12}(Z|[+-]\d\d:\d\d)?$/;

/** Short label (role, years, cert, service): sanitized, bounded. */
const label = (v: unknown): string => sanitizeText(v, STATE_LIMITS.label);

/** A label list from a version 2 array or a version 1 string ('' is an empty list). */
export function labelList(v: unknown): string[] {
  const a = Array.isArray(v) ? v.slice(0, STATE_LIMITS.list) : typeof v === 'string' ? [v] : [];
  return a.map(label).filter(Boolean);
}

/**
 * Strict, allowlist based reader. Never throws. Unknown fields are dropped, wrong types are errors, an unknown (newer)
 * version is read as far as the v1 fields allow and reported in warnings.
 */
export function parseState(text: unknown): ParseResult {
  if (typeof text !== 'string') return { ok: false, error: 'ファイルを読み取れませんでした。' };
  // Characters can be up to 3 bytes in UTF-8, so a longer string is certainly over the limit.
  if (text.length > MAX_STATE_BYTES || new TextEncoder().encode(text).length > MAX_STATE_BYTES) return { ok: false, error: 'ファイルが大きすぎます (最大 512 KB)。' };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: '状態データ (JSON) が壊れています。' };
  }
  if (!isObj(raw)) return { ok: false, error: '状態データの形式が正しくありません。' };
  if (own(raw, 'schema') !== STATE_SCHEMA) return { ok: false, error: 'このアプリで書き出した JSON または HTML ではありません。' };
  const version = own(raw, 'version');
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) return { ok: false, error: '状態データの版数が正しくありません。' };
  const warnings: string[] = [];
  if (version > STATE_VERSION) warnings.push(`新しい版 (v${version}) で保存されたファイルです。読み取れる項目だけを復元しました。`);

  const inputRaw = own(raw, 'input');
  const v = validateInput(inputRaw);
  if (!v.ok || !v.value) return { ok: false, error: `入力条件が正しくありません (${v.errors.slice(0, 2).join(' / ')})。` };

  const formRaw = isObj(own(raw, 'form')) ? (own(raw, 'form') as Record<string, unknown>) : {};
  const list = (k: string): string[] => {
    const a = own(formRaw, k);
    return Array.isArray(a) ? a.slice(0, STATE_LIMITS.list).map(label).filter(Boolean) : [];
  };
  const form: FormExtras = {
    keywords: sanitizeText(own(formRaw, 'keywords'), 200),
    role: labelList(own(formRaw, 'role')),
    years: labelList(own(formRaw, 'years')),
    certs: list('certs'),
    services: list('services'),
  };

  const chatRaw = isObj(own(raw, 'chat')) ? (own(raw, 'chat') as Record<string, unknown>) : {};
  const turnsRaw = own(chatRaw, 'turns');
  const turns: ChatTurn[] = [];
  if (Array.isArray(turnsRaw)) {
    for (const t of turnsRaw.slice(0, STATE_LIMITS.turns)) {
      if (!isObj(t)) continue;
      const role = own(t, 'role');
      const txt = sanitizeText(own(t, 'text'), STATE_LIMITS.turnText);
      if ((role === 'user' || role === 'assistant') && txt) turns.push({ role, text: txt });
    }
  }
  const tcRaw = own(chatRaw, 'turnCount');
  const turnCount = typeof tcRaw === 'number' && Number.isInteger(tcRaw) && tcRaw >= 0 && tcRaw <= 1000 ? tcRaw : turns.filter((t) => t.role === 'user').length;
  const chat: ChatState = { turns, summary: sanitizeText(own(chatRaw, 'summary'), STATE_LIMITS.chatSummary), turnCount };

  const dsRaw = isObj(own(raw, 'dataset')) ? (own(raw, 'dataset') as Record<string, unknown>) : {};
  const hash = own(dsRaw, 'eventsHash');
  const count = own(dsRaw, 'count');
  const dataset = {
    eventsHash: typeof hash === 'string' && /^[0-9a-f]{16}$/.test(hash) ? hash : '',
    count: typeof count === 'number' && Number.isInteger(count) && count >= 0 && count < 1e6 ? count : 0,
  };

  let result: StateResult | null = null;
  const rRaw = own(raw, 'result');
  if (rRaw !== undefined && rRaw !== null) {
    if (!isObj(rRaw)) return { ok: false, error: '結果データの形式が正しくありません。' };
    const daysRaw = own(rRaw, 'days');
    if (!Array.isArray(daysRaw) || daysRaw.length > DAYS.length) return { ok: false, error: '結果データの日数が正しくありません。' };
    const days: StateDay[] = [];
    for (const d of daysRaw) {
      if (!isObj(d)) return { ok: false, error: '結果データの日別の形式が正しくありません。' };
      const date = own(d, 'date');
      const itemsRaw = own(d, 'items');
      if (typeof date !== 'string' || !(DAYS as readonly string[]).includes(date) || !Array.isArray(itemsRaw)) return { ok: false, error: '結果データの日別の形式が正しくありません。' };
      if (itemsRaw.length > STATE_LIMITS.itemsPerDay) return { ok: false, error: '結果データの件数が多すぎます。' };
      const items: StateItem[] = [];
      for (const it of itemsRaw) {
        if (!isObj(it)) return { ok: false, error: '結果データの項目の形式が正しくありません。' };
        const id = own(it, 'id');
        const code = own(it, 'code');
        const rank = own(it, 'rank');
        const source = own(it, 'source');
        if (typeof id !== 'string' || !ID_RE.test(id) || typeof code !== 'string' || !CODE_RE.test(code) || (rank !== 1 && rank !== 2) || (source !== 'ai' && source !== 'rule')) {
          return { ok: false, error: '結果データの項目の値が正しくありません。' };
        }
        items.push({ code, id, rank, reason: sanitizeText(own(it, 'reason'), STATE_LIMITS.reason), source });
      }
      days.push({ date, items });
    }
    const mode = own(rRaw, 'mode');
    const ih = own(rRaw, 'inputHash');
    result = {
      summary: sanitizeText(own(rRaw, 'summary'), STATE_LIMITS.summary),
      mode: mode === 'fallback' ? 'fallback' : 'ai',
      inputHash: typeof ih === 'string' && /^[0-9a-f]{16}$/.test(ih) ? ih : '',
      ...(own(rRaw, 'model') === 'ergo' || own(rRaw, 'model') === 'default' ? { model: own(rRaw, 'model') as 'ergo' | 'default' } : {}),
      days,
    };
  }

  const created = own(raw, 'createdAt');
  return {
    ok: true,
    warnings,
    state: { schema: STATE_SCHEMA, version: STATE_VERSION, createdAt: typeof created === 'string' && ISO_RE.test(created) ? created : '', dataset, input: v.value, form, chat, result },
  };
}

/** Result item as the UI shows it (same shape as the API's ApiItem). */
export interface RebuiltItem {
  id: string;
  code: string;
  title: string;
  titleJa: string;
  start: string;
  end: string;
  room: string;
  venueId: string;
  track: string;
  level: number;
  format: string;
  reason: string;
  source: 'ai' | 'rule';
  alt?: Omit<RebuiltItem, 'alt'>;
}
export interface RebuiltDay {
  date: string;
  items: RebuiltItem[];
}

/**
 * Rebuild the display data from ids and the bundled catalog. Ids that are not in the catalog are skipped, and the number
 * skipped is returned. A second candidate without a first one is skipped too.
 */
export function rebuildDays(result: StateResult, byId: (id: string) => PickerEvent | undefined, titleJa: (id: string) => string | undefined): { days: RebuiltDay[]; skipped: number } {
  let skipped = 0;
  const make = (it: StateItem, e: PickerEvent): Omit<RebuiltItem, 'alt'> => {
    const f = formatOf(e);
    return {
      id: e.id, code: e.code ?? '', title: e.title, titleJa: titleJa(e.id) ?? e.title, start: e.start, end: e.end, room: e.room ?? '', venueId: e.venueId ?? '',
      track: recoMeta(e.code).track.ja, level: recoMeta(e.code).level, format: f ? FORMAT_JA[f] : '', reason: it.reason, source: it.source,
    };
  };
  const days: RebuiltDay[] = [];
  for (const d of result.days) {
    const items: RebuiltItem[] = [];
    let last: RebuiltItem | null = null;
    for (const it of d.items) {
      const e = byId(it.id);
      if (!e) {
        skipped++;
        if (it.rank === 1) last = null;
        continue;
      }
      if (it.rank === 1) {
        last = make(it, e);
        items.push(last);
      } else if (last && !last.alt) last.alt = make(it, e);
      else skipped++;
    }
    days.push({ date: d.date, items });
  }
  return { days, skipped };
}
