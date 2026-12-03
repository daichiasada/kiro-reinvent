import { KEYWORD_GROUPS, keywordKeys, recoMeta } from './meta';
import type { Experience, Format, Goal, PickerEvent, PickerInput, Scored } from './types';

// ---------- time and identity helpers ----------
export const startMs = (e: PickerEvent) => Date.parse(e.start);
export const endMs = (e: PickerEvent) => Date.parse(e.end);
/** Las Vegas local date (the ISO strings carry the local wall time). */
export const dayOf = (e: PickerEvent) => e.start.slice(0, 10);
export const hhmm = (iso: string) => iso.slice(11, 16);
/** "COP344-S-SC2" and "COP344-R" share the base "COP344". */
export const baseCode = (e: PickerEvent): string => (e.code ? (/^[A-Z]+\d+/.exec(e.code)?.[0] ?? e.code) : e.id);

/** Wynn and Encore are one resort (walkable inside). */
const venueGroup = (v?: string) => (v === 'encore' ? 'wynn' : (v ?? '?'));
export const venueMatches = (a?: string, b?: string) => !!a && !!b && venueGroup(a) === venueGroup(b);

export const MIN_GAP_MIN = 30;
export const TIGHT_MIN = 45;
export const overlaps = (a: PickerEvent, b: PickerEvent) => startMs(a) < endMs(b) && startMs(b) < endMs(a);

/** Can the traveler go from a to b? Cross-venue hops need MIN_GAP_MIN minutes. */
export function hop(a: PickerEvent, b: PickerEvent) {
  const gapMin = Math.round((startMs(b) - endMs(a)) / 60000);
  const change = !venueMatches(a.venueId, b.venueId);
  return { gapMin, change, tight: change && gapMin < TIGHT_MIN, ok: gapMin >= 0 && (!change || gapMin >= MIN_GAP_MIN) };
}
/** c neither overlaps nor is unreachable from/to any of others, and is not one of them. */
export function compatible(c: PickerEvent, others: PickerEvent[]): boolean {
  for (const o of others) {
    if (o.id === c.id || overlaps(o, c)) return false;
    if (!(endMs(o) <= startMs(c) ? hop(o, c) : hop(c, o)).ok) return false;
  }
  return true;
}

/** The recommendable format of an event, or null for meetups, expo, parties, games, exam prep and agenda items. */
export function formatOf(e: PickerEvent): Format | null {
  const l = (e.label ?? '').toLowerCase();
  if (e.type === 'keynote' || l === 'breakout session' || l === 'mainstage') return 'breakout';
  if (l === 'chalk talk') return 'chalk-talk';
  if (l === "builders' session") return 'builders';
  if (l === 'workshop' || l === 'lab' || l === 'bootcamp') return 'workshop';
  if (l === 'code talk') return 'code-talk';
  if (l === 'lightning talk') return 'lightning';
  return null;
}
export const FORMAT_JA: Record<Format, string> = {
  breakout: 'ブレイクアウト',
  'chalk-talk': 'チョークトーク',
  workshop: 'ワークショップ',
  builders: 'ビルダーズセッション',
  'code-talk': 'コードトーク',
  lightning: 'ライトニングトーク',
};

// ---------- embeddings (int8 x127, normalized, 256 dims) ----------
export interface Vectors {
  dims: number;
  data: Int8Array;
  row: Map<string, number>;
}
export function loadVectors(bin: Uint8Array, ids: string[], dims = 256): Vectors {
  if (bin.byteLength !== ids.length * dims) throw new Error(`vector size mismatch: ${bin.byteLength} bytes for ${ids.length} ids`);
  return { dims, data: new Int8Array(bin.buffer, bin.byteOffset, bin.byteLength), row: new Map(ids.map((id, i) => [id, i])) };
}
/** Cosine similarity of a normalized float query to the stored row (both normalized). 0 when missing. */
export function similarity(v: Vectors, q: ArrayLike<number>, id: string): number {
  const r = v.row.get(id);
  if (r === undefined) return 0;
  let d = 0;
  for (let k = 0; k < v.dims; k++) d += q[k] * v.data[r * v.dims + k];
  return d / 127;
}

// ---------- query text ----------
const SPLIT = /[,、，;；/／・\s]+/;
export const queryTokens = (s: string): string[] => s.toLowerCase().split(SPLIT).filter((t) => t.length >= 2).slice(0, 12);

/** Text embedded for the user's interests (sent to Titan; contains no free-form fields other than sanitized keywords). */
export function interestQuery(i: PickerInput, trackNames: (id: string) => string): string {
  const parts = [...i.tracks.map(trackNames), i.keywords];
  if (i.goal.includes('handson') || i.englishAnxiety) parts.push('hands-on workshop');
  return parts.filter(Boolean).join(' | ') || 'AWS architecture best practices';
}

// ---------- scoring ----------
export interface SelectOptions {
  /** event id -> Japanese title (matched in addition to the English title). */
  titlesJa?: Record<string, string>;
  vectors?: Vectors;
  /** Normalized float query embedding. */
  queryVec?: ArrayLike<number>;
}

function levelFitOne(level: number, exp: Experience, goals: readonly Goal[]): { v: number; tag?: string } {
  const center = exp === 'saa' ? [200, 300] : exp === 'pro' ? [300, 400] : [400, 500];
  if (center.includes(level)) return { v: 1, tag: 'level' };
  if (exp === 'saa') {
    if (level === 100) return goals.includes('basics') ? { v: 0.9, tag: 'level' } : { v: 0.2 };
    if (level === 400) return goals.includes('deep') ? { v: 0.9, tag: 'level' } : { v: -1.2 };
    return { v: -1.5 }; // L500 is far from SAA
  }
  return { v: -0.6 + (Math.abs(level - center[0]) <= 100 ? 0.6 : 0) };
}

/** Several experience levels: the best fit among them (union of the level centers). None selected: neutral. */
function levelFit(level: number, i: PickerInput): { v: number; tag?: string } {
  if (level === 0) return { v: -0.3 };
  let best: { v: number; tag?: string } | null = null;
  for (const e of i.experience) {
    const f = levelFitOne(level, e, i.goal);
    if (!best || f.v > best.v) best = f;
  }
  return best ?? { v: 0 };
}

/** Hard filters then additive score. Everything about the person is in `i`; nothing else is used. */
export function scoreEvents(events: PickerEvent[], i: PickerInput, o: SelectOptions = {}): Scored[] {
  const days = new Set(i.days);
  const venues = new Set(i.venues);
  const kw = queryTokens(i.keywords);
  const kwGroups = keywordKeys(i.keywords);
  const avoid = queryTokens(i.avoid);
  const avoidGroups = keywordKeys(i.avoid);
  const formats = new Set(i.formats);
  const out: Scored[] = [];
  for (const e of events) {
    const fmt = formatOf(e);
    if (!fmt || !e.code) continue;
    if (!days.has(dayOf(e)) || hhmm(e.start) < i.timeFrom || hhmm(e.end) > i.timeTo) continue;
    const en = e.title.toLowerCase();
    const text = `${en} ${(o.titlesJa?.[e.id] ?? '').toLowerCase()}`;
    if (avoid.some((t) => text.includes(t)) || keywordKeys(text).some((k) => avoidGroups.includes(k))) continue;
    const m = recoMeta(e.code);
    let score = 0;
    const reasons: string[] = [];
    if (i.tracks.includes(m.track.id)) { score += 1.5; reasons.push('track'); }
    const hit = kw.find((t) => text.includes(t));
    const gHit = keywordKeys(text).find((k) => kwGroups.includes(k));
    if (hit || gHit) { score += hit ? 1.2 : 0.9; reasons.push('keyword'); }
    const lv = levelFit(m.level, i);
    score += lv.v;
    if (lv.tag) reasons.push(lv.tag);
    if (formats.size) {
      if (formats.has(fmt)) { score += 0.8; reasons.push('format'); } else score -= 1.5;
    }
    if (i.englishAnxiety) {
      if (fmt === 'workshop' || fmt === 'builders') { score += 1.2; reasons.push('handson'); }
      else if (fmt === 'chalk-talk') score += 0.4;
      else if (fmt === 'breakout' || fmt === 'lightning') score -= 0.3;
    } else if (i.goal.includes('handson') && (fmt === 'workshop' || fmt === 'builders' || fmt === 'code-talk')) { score += 0.6; reasons.push('handson'); }
    if (venues.size) {
      if (venues.has(venueGroup(e.venueId)) || (e.venueId && venues.has(e.venueId))) { score += 0.4; reasons.push('venue'); } else score -= 0.4;
    }
    if (m.sponsored) score -= 0.5;
    if (o.vectors && o.queryVec) {
      const s = similarity(o.vectors, o.queryVec, e.id);
      score += Math.max(0, s) * 4;
      if (s > 0.35) reasons.push('semantic');
    }
    out.push({ event: e, score, reasons });
  }
  return out;
}

/** Best slot per session code (repeats of one session are hidden), best first. */
export function dedupe(list: Scored[]): Scored[] {
  const best = new Map<string, Scored>();
  for (const s of list) {
    const k = baseCode(s.event);
    const b = best.get(k);
    if (!b || s.score > b.score) best.set(k, s);
  }
  return [...best.values()].sort((a, b) => b.score - a.score || (a.event.id < b.event.id ? -1 : 1));
}

/** Candidates for the model: per selected day the best `perDayCap`, at most `maxTotal`, best first. */
export function selectCandidates(events: PickerEvent[], i: PickerInput, o: SelectOptions = {}, perDayCap = i.perDay * 6, maxTotal = 120): Scored[] {
  const all = dedupe(scoreEvents(events, i, o));
  const per = new Map<string, number>();
  const out: Scored[] = [];
  for (const s of all) {
    const d = dayOf(s.event);
    if ((per.get(d) ?? 0) >= perDayCap) continue;
    per.set(d, (per.get(d) ?? 0) + 1);
    out.push(s);
    if (out.length >= maxTotal) break;
  }
  return out;
}

const REASON_JA: Record<string, string> = {
  track: '選んだ分野に合う',
  keyword: 'キーワードに近い',
  level: 'SAA 取得者向けのレベル',
  format: '希望の形式',
  handson: '手を動かせる形式',
  venue: '希望の会場',
  semantic: '関心に意味が近い',
};
export const reasonText = (s: Scored): string => s.reasons.slice(0, 2).map((r) => REASON_JA[r]).filter(Boolean).join('・');

export { KEYWORD_GROUPS };
