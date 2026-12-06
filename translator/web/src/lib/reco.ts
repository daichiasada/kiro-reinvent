import { listEntries, listReports, run } from './db';
import { type AppEvent, type Plan, DAYS, TYPE_LABEL, dayOf, endMs, startMs, venueMatches } from './events';
import { TRACKS, keywordKeys, recoMeta } from './recoMeta';
import { venueById } from './venues';

/**
 * On-device recommendation. Everything in this file is pure (no React, no
 * network) except the small IndexedDB helpers at the bottom, so it can be run
 * from Node (web/scripts/reco-check.mjs). Method and rationale: RECOMMEND_SOURCES.md.
 */

// ---------- preferences ----------
export type Kind = 'session' | 'chalk-talk' | 'workshop' | 'code-talk';
export const KIND_LABEL: Record<Kind, string> = { session: 'セッション', 'chalk-talk': 'チョークトーク', workshop: 'ワークショップ', 'code-talk': 'コードトーク' };

export interface Role {
  id: string;
  label: string;
  /** Track ids this role usually follows (a weak signal, weaker than an explicit track choice). */
  tracks: string[];
  keys: string[];
}
export const ROLES: Role[] = [
  { id: 'dev', label: '開発者', tracks: ['DVT', 'AIM', 'SVS', 'API', 'CON'], keys: ['devtools'] },
  { id: 'data', label: 'データ', tracks: ['DAT', 'ANT', 'AIM'], keys: ['data'] },
  { id: 'sec', label: 'セキュリティ', tracks: ['SEC'], keys: ['security'] },
  { id: 'ops', label: '運用/インフラ', tracks: ['COP', 'CMP', 'NET', 'STG', 'CON', 'HMC'], keys: ['ops', 'cost'] },
  { id: 'arch', label: 'アーキテクト', tracks: ['ARC', 'MAM', 'NET'], keys: ['migration'] },
  { id: 'mgr', label: 'マネージャー', tracks: ['SNR', 'IND', 'BIZ', 'INV', 'AWS'], keys: [] },
];

/** Tracks offered in the onboarding sheet (the ones with enough sessions to matter). */
export const PICKABLE_TRACKS = ['AIM', 'DVT', 'SEC', 'DAT', 'ANT', 'COP', 'SVS', 'CMP', 'CON', 'NET', 'STG', 'MAM', 'ARC', 'IND', 'BIZ', 'API', 'HMC'];

export interface Prefs {
  key: 'reco';
  onboarded: boolean;
  roles: string[];
  tracks: string[];
  keywords: string;
  levelMin: number;
  levelMax: number;
  types: Kind[];
  venue: string;
  lowerSponsored: boolean;
  useMemo: boolean;
  /**
   * Bedrock day plan (FEAT-004). On by default; records saved before this field existed have no value and get the default,
   * so the older opt-in flag (useAi, default off) does not carry over.
   */
  aiPlan: boolean;
  /** The one-time notice about what the AI plan sends has been dismissed. */
  aiNoticeSeen?: boolean;
  /** Cached query embedding (Titan v2, 256 dims, normalized) and the hash of the text it came from. */
  queryHash?: string;
  queryVec?: number[];
  updatedAt?: number;
}

export const DEFAULT_PREFS: Prefs = {
  key: 'reco', onboarded: false, roles: [], tracks: [], keywords: '', levelMin: 100, levelMax: 400, types: [], venue: '',
  lowerSponsored: true, useMemo: false, aiPlan: true,
};

export async function loadPrefs(): Promise<Prefs> {
  const p = await run<Prefs | undefined>('prefs', 'readonly', (s) => s.get('reco'));
  return { ...DEFAULT_PREFS, ...p, key: 'reco' };
}
/** Read-modify-write of only the cached query vector, so concurrent saves of the user's choices are never overwritten. */
export const saveQueryVec = (queryHash: string, queryVec: number[]) =>
  run('prefs', 'readwrite', (s) => {
    const r = s.get('reco');
    r.onsuccess = () => s.put({ ...DEFAULT_PREFS, ...(r.result as Prefs | undefined), key: 'reco', queryHash, queryVec });
  });
export const savePrefs = (p: Prefs) => run('prefs', 'readwrite', (s) => void s.put({ ...p, updatedAt: Date.now() }));

// ---------- text helpers ----------
const STOP = new Set(['aws', 'amazon', 'with', 'for', 'and', 'the', 'using', 'your', 'how', 'from', 'that', 'into', 'build', 'building', 'best', 'practices',
  'new', 'more', 'what', 'you', 'can', 'are', 'not', 'one', 'use', 'now', 'its', 'has', 'have', 'will', 'why', 'when', 'was', 'real', 'world', 'session', 'talk', 'workshop']);

export function tokens(text: string): string[] {
  const t = text.toLowerCase();
  const out = (t.match(/[a-z][a-z0-9]{2,}/g) ?? []).filter((w) => !STOP.has(w));
  return [...out, ...(t.match(/[ァ-ヶー]{3,}/g) ?? [])];
}

export function kindOf(e: AppEvent): Kind | null {
  if (e.source === 'user') return null;
  const l = (e.label ?? '').toLowerCase();
  if (l === 'code talk') return 'code-talk';
  if (e.type === 'chalk-talk') return 'chalk-talk';
  if (e.type === 'workshop') return 'workshop';
  if (e.type === 'session') return 'session';
  return null;
}

/** "COP344-S-SC2" and "COP344-R" share the base "COP344". */
export const baseCode = (e: AppEvent): string => (e.code ? (/^[A-Z]+\d+/.exec(e.code)?.[0] ?? e.code) : e.id);

const KEY_LABEL: Record<string, string> = {
  agent: 'エージェント', genai: '生成AI', ml: '機械学習', security: 'セキュリティ', container: 'コンテナ', serverless: 'サーバーレス', data: 'データ',
  cost: 'コスト', migration: '移行', network: 'ネットワーク', storage: 'ストレージ', devtools: '開発ツール', ops: '運用', iot: 'IoT/エッジ',
};

export function hashText(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}

/** Frequent terms from memo texts (computed locally; only this list is ever used or shown). */
export function extractTerms(texts: string[], max = 8): string[] {
  const n = new Map<string, number>();
  for (const t of texts) for (const w of tokens(t)) n.set(w, (n.get(w) ?? 0) + 1);
  return [...n].filter(([, c]) => c >= 2).sort((a, b) => b[1] - a[1]).slice(0, max).map(([w]) => w);
}

/** A literal keyword must match on word boundaries: Latin words need 3+ characters, others (e.g. Japanese) 2+. Shorter ones act only through keyword groups. */
const isLiteral = (w: string) => (/^[a-z0-9]+$/.test(w) ? w.length >= 3 : w.length >= 2);
const reCache = new Map<string, RegExp>();
export function titleHasWord(title: string, w: string): boolean {
  if (!/^[a-z0-9]+$/.test(w)) return title.includes(w);
  let re = reCache.get(w);
  if (!re) reCache.set(w, (re = new RegExp(`(?<![a-z0-9])${w}(?![a-z0-9])`)));
  return re.test(title);
}
const KEYWORD_CAP = 3;

const freeWords = (s: string) => s.split(/[\s,、，・/]+/).map((w) => w.trim().toLowerCase()).filter((w) => w.length >= 2);

/**
 * Text sent to the embedding model and part of the AI day plan profile: the user's own track choices and typed keywords only.
 * Memo-derived terms are deliberately not accepted here; they are used for on-device scoring only.
 */
export function interestText(p: Prefs): string {
  const trackIds = p.tracks.length ? p.tracks : ROLES.filter((r) => p.roles.includes(r.id)).flatMap((r) => r.tracks);
  const parts = [
    ...[...new Set(trackIds)].map((t) => TRACKS[t]?.en).filter(Boolean),
    ...freeWords(p.keywords),
  ];
  return parts.length ? `Interested in: ${parts.join(', ')}` : '';
}

// ---------- reasons ----------
export type ReasonKind = 'track' | 'role' | 'keyword' | 'embed' | 'hist-track' | 'hist-title' | 'level' | 'type' | 'venue-pref' | 'venue-cont' | 'basis';
export interface Reason {
  kind: ReasonKind;
  arg?: string;
}
/** Japanese text with hedged wording; only claims things visible in title, track and label. */
export function reasonText(r: Reason): string {
  switch (r.kind) {
    case 'track': return `興味に『${r.arg}』を選択`;
    case 'role': return `${r.arg}向けのトラック`;
    case 'keyword': return `題名に『${r.arg}』を含みます`;
    case 'embed': return '関心と題名の意味が近いようです';
    case 'hist-track': return `過去に参加した『${r.arg}』と同じトラック`;
    case 'hist-title': return '過去に参加したセッションと近い題名';
    case 'level': return `レベル ${r.arg} (希望の範囲)`;
    case 'type': return `希望の形式 (${r.arg})`;
    case 'venue-pref': return '希望の会場';
    case 'venue-cont': return '直前の予定と同じ会場';
    case 'basis': return r.arg ?? '';
  }
}

// ---------- scoring ----------
export interface ScoreInput {
  prefs: Prefs;
  /** Every known event (used for idf and history). */
  events: AppEvent[];
  plans: Map<string, Plan>;
  /** Cosine similarity per event id when a query vector exists. */
  sims?: Map<string, number>;
  memoTerms?: string[];
}
interface Ctx extends ScoreInput {
  selTracks: Set<string>;
  roleTracks: Map<string, string>;
  kwKeys: Set<string>;
  kwLits: string[];
  idf: Map<string, number>;
  maxIdf: number;
  trackAff: Map<string, number>;
  tokenW: Map<string, number>;
}
export interface Scored {
  event: AppEvent;
  score: number;
  reasons: Reason[];
  kind: Kind | null;
  sponsored: boolean;
}

const idfCache = new WeakMap<AppEvent[], { idf: Map<string, number>; max: number }>();
function idfOf(events: AppEvent[]) {
  let c = idfCache.get(events);
  if (!c) {
    const df = new Map<string, number>();
    for (const e of events) for (const w of new Set(tokens(e.title))) df.set(w, (df.get(w) ?? 0) + 1);
    const idf = new Map<string, number>();
    const n = events.length || 1;
    for (const [w, d] of df) idf.set(w, Math.log(1 + n / d));
    c = { idf, max: Math.log(1 + n) };
    idfCache.set(events, c);
  }
  return c;
}

function makeCtx(inp: ScoreInput): Ctx {
  const { prefs, events, plans } = inp;
  const roleTracks = new Map<string, string>();
  const kwKeys = new Set<string>();
  for (const r of ROLES) {
    if (!prefs.roles.includes(r.id)) continue;
    for (const t of r.tracks) if (!roleTracks.has(t)) roleTracks.set(t, r.label);
    for (const k of r.keys) kwKeys.add(k);
  }
  const words = [...freeWords(prefs.keywords), ...(prefs.useMemo ? (inp.memoTerms ?? []) : [])];
  for (const w of words) for (const k of keywordKeys(w)) kwKeys.add(k);
  const { idf, max } = idfOf(events);
  const trackAff = new Map<string, number>();
  const tokenW = new Map<string, number>();
  const byId = new Map(events.map((e) => [e.id, e]));
  for (const p of plans.values()) {
    const e = byId.get(p.eventId);
    if (!e || e.source === 'user') continue;
    const sign = p.status === 'skipped' ? -1 : 1;
    const t = recoMeta(e.code).track.id;
    trackAff.set(t, (trackAff.get(t) ?? 0) + sign);
    for (const w of new Set(tokens(e.title))) tokenW.set(w, (tokenW.get(w) ?? 0) + sign);
  }
  return { ...inp, selTracks: new Set(prefs.tracks), roleTracks, kwKeys, kwLits: [...new Set(words.filter(isLiteral))], idf, maxIdf: max, trackAff, tokenW };
}

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

function scoreEvent(e: AppEvent, c: Ctx): Scored {
  const m = recoMeta(e.code);
  const kind = kindOf(e);
  const p = c.prefs;
  const reasons: Reason[] = [];
  let s = 0;
  const title = e.title.toLowerCase();

  if (c.selTracks.has(m.track.id)) {
    s += 3;
    reasons.push({ kind: 'track', arg: m.track.ja });
  } else if (c.roleTracks.has(m.track.id)) {
    s += 1.5;
    reasons.push({ kind: 'role', arg: c.roleTracks.get(m.track.id) });
  }

  // keyword groups (JA/EN synonyms) and literal words weighted by idf (TF-IDF style)
  const groups = keywordKeys(e.title).filter((k) => c.kwKeys.has(k));
  groups.slice(0, 2).forEach((k) => {
    s += 1.6;
    reasons.push({ kind: 'keyword', arg: KEY_LABEL[k] ?? k });
  });
  const tt = new Set(tokens(e.title));
  let lit = 0;
  let litScore = 0;
  for (const w of c.kwLits) {
    if (groups.length && keywordKeys(w).some((k) => groups.includes(k))) continue;
    if (titleHasWord(title, w)) {
      lit++;
      litScore += 1 + 0.6 * Math.min(1, (c.idf.get(w) ?? (tt.has(w) ? 3 : 4)) / (c.maxIdf * 0.7));
      if (lit <= 2) reasons.push({ kind: 'keyword', arg: w });
    }
  }
  s += Math.min(KEYWORD_CAP, litScore);

  const sim = c.sims?.get(e.id);
  if (sim !== undefined) {
    const x = clamp((sim - 0.2) / 0.35, 0, 1);
    s += 3 * x;
    if (x > 0.45) reasons.push({ kind: 'embed' });
  }

  if (m.level) {
    const d = m.level < p.levelMin ? p.levelMin - m.level : m.level > p.levelMax ? m.level - p.levelMax : 0;
    s += d === 0 ? 0.8 : d <= 100 ? -0.3 : -1.2;
    if (d === 0 && (p.levelMin > 100 || p.levelMax < 400)) reasons.push({ kind: 'level', arg: String(m.level) });
  }

  if (p.types.length && kind) {
    if (p.types.includes(kind)) {
      s += 1;
      reasons.push({ kind: 'type', arg: KIND_LABEL[kind] });
    } else s -= 0.5;
  }
  if (p.venue && venueMatches(e.venueId, p.venue)) {
    s += 0.6;
    reasons.push({ kind: 'venue-pref' });
  }

  const aff = clamp(c.trackAff.get(m.track.id) ?? 0, -3, 3);
  s += 0.5 * aff;
  if (aff > 0) reasons.push({ kind: 'hist-track', arg: m.track.ja });
  let h = 0;
  for (const w of tt) h += (c.tokenW.get(w) ?? 0) * (c.idf.get(w) ?? 0);
  const hs = clamp(h / 8, -1, 1.5) * 1.5;
  s += hs;
  if (hs > 0.4) reasons.push({ kind: 'hist-title' });

  if (p.lowerSponsored && m.sponsored) s -= 2.5;
  if (!reasons.length) reasons.push({ kind: 'basis', arg: `${m.track.ja}トラックの${e.label ?? TYPE_LABEL[e.type]}` });
  return { event: e, score: s, reasons, kind, sponsored: m.sponsored };
}

// ---------- schedule feasibility ----------
export const MIN_GAP_MIN = 30;
export const TIGHT_MIN = 45;
const MIN_SCORE = 1.5;
const PICK_COST = 1;
const CHANGE_PENALTY = 0.5;

export interface Hop {
  gapMin: number;
  change: boolean;
  tight: boolean;
}
/** Can the user go from a to b? Cross-venue hops need MIN_GAP_MIN minutes; under TIGHT_MIN is marked ギリギリ. */
export function hop(a: AppEvent, b: AppEvent): (Hop & { ok: boolean }) {
  const gapMin = Math.round((startMs(b) - endMs(a)) / 60000);
  const change = !venueMatches(a.venueId, b.venueId);
  return { gapMin, change, tight: change && gapMin < TIGHT_MIN, ok: gapMin >= 0 && (!change || gapMin >= MIN_GAP_MIN) };
}

export const overlaps = (a: AppEvent, b: AppEvent) => startMs(a) < endMs(b) && startMs(b) < endMs(a);
/** Long all-day items (Expo, showcases) never conflict, as in events.ts. */
export const blocks = (e: AppEvent) => e.type !== 'expo' && endMs(e) - startMs(e) <= 4 * 3_600_000;

/** Events the user committed to (planned or attended) that can clash with a candidate. */
export function fixedEvents(events: AppEvent[], plans: Map<string, Plan>): AppEvent[] {
  return events.filter((e) => {
    const s = plans.get(e.id)?.status;
    return (s === 'planned' || s === 'attended') && blocks(e);
  });
}
/** c neither overlaps nor is unreachable (hop) from/to any of others, and is not one of them. */
export function compatible(c: AppEvent, others: AppEvent[]): boolean {
  for (const o of others) {
    if (o.id === c.id) return false;
    if (overlaps(o, c)) return false;
    const r = endMs(o) <= startMs(c) ? hop(o, c) : hop(c, o);
    if (!r.ok) return false;
  }
  return true;
}

// ---------- day plan ----------
export interface Slot {
  pick: Scored;
  alt?: Scored;
  /** Travel from the previous event (planned or recommended) on the same day. */
  from?: { title: string; gapMin: number; change: boolean; tight: boolean };
}
export interface DayPlan {
  day: string;
  slots: Slot[];
  /** Number of scored candidates that passed feasibility. */
  candidates: number;
  fixed: AppEvent[];
}

function candidatePool(inp: ScoreInput, day: string, ctx: Ctx, fixed: AppEvent[]): Scored[] {
  const { events, plans } = inp;
  const plannedBases = new Set(events.filter((e) => ['planned', 'attended'].includes(plans.get(e.id)?.status ?? '')).map(baseCode));
  const pool: Scored[] = [];
  for (const e of events) {
    if (dayOf(e) !== day || !kindOf(e) || !blocks(e)) continue;
    if (plans.has(e.id) || plannedBases.has(baseCode(e))) continue; // planned, attended, skipped, or a repeat of a planned session
    if (!compatible(e, fixed)) continue;
    const sc = scoreEvent(e, ctx);
    // continuity: the last committed event before this one is in the same venue
    const prev = fixed.filter((f) => endMs(f) <= startMs(e) && startMs(e) - endMs(f) <= 3 * 3_600_000).sort((a, b) => endMs(b) - endMs(a))[0];
    if (prev && !hop(prev, e).change) {
      sc.score += 0.5;
      sc.reasons.push({ kind: 'venue-cont' });
    }
    pool.push(sc);
  }
  return pool;
}

/** Keep the best-fitting slot per session code (repeats of the same session are hidden). */
function dedupe(pool: Scored[]): Scored[] {
  const best = new Map<string, Scored>();
  for (const s of pool) {
    const k = baseCode(s.event);
    const b = best.get(k);
    if (!b || s.score > b.score) best.set(k, s);
  }
  return [...best.values()];
}

/** Weighted interval scheduling: maximise total score, penalise venue changes and tight hops. */
function bestChain(pool: Scored[]): Scored[] {
  const cand = pool.toSorted((a, b) => startMs(a.event) - startMs(b.event) || b.score - a.score);

  const best: number[] = [];
  const prev: number[] = [];
  for (let i = 0; i < cand.length; i++) {
    let bv = 0;
    let bj = -1;
    for (let j = 0; j < i; j++) {
      if (endMs(cand[j].event) > startMs(cand[i].event)) continue;
      const h = hop(cand[j].event, cand[i].event);
      if (!h.ok) continue;
      const v = best[j] - (h.change ? CHANGE_PENALTY : 0) - (h.tight ? 0.2 : 0);
      if (v > bv) {
        bv = v;
        bj = j;
      }
    }
    best[i] = bv + cand[i].score - PICK_COST;
    prev[i] = bj;
  }
  let top = -1;
  for (let i = 0; i < cand.length; i++) if (best[i] > 0 && (top < 0 || best[i] > best[top])) top = i;
  const chain: Scored[] = [];
  for (let i = top; i >= 0; i = prev[i]) chain.unshift(cand[i]);

  return chain;
}

export function planDay(inp: ScoreInput, day: string): DayPlan {
  const ctx = makeCtx(inp);
  const fixed = fixedEvents(inp.events, inp.plans);
  const pool = candidatePool(inp, day, ctx, fixed).filter((s) => s.score >= MIN_SCORE).sort((a, b) => b.score - a.score).slice(0, 150);
  // Repeats of one session stay in the pool so the DP can pick the one that fits the chain; a chain never holds two of the same code.
  let avail = pool;
  let chain: Scored[] = [];
  for (;;) {
    chain = bestChain(avail);
    const seen = new Map<string, Scored>();
    let drop: Scored | undefined;
    for (const c of chain) {
      const k = baseCode(c.event);
      const o = seen.get(k);
      if (o) drop = o.score >= c.score ? c : o;
      else seen.set(k, c);
    }
    if (!drop) break;
    const d = drop;
    avail = avail.filter((x) => x !== d);
  }

  const everything = [...fixed.filter((f) => dayOf(f) === day), ...chain.map((c) => c.event)].sort((a, b) => startMs(a) - startMs(b));
  const slots: Slot[] = chain.map((pick) => {
    const others = everything.filter((o) => o.id !== pick.event.id);
    const p = others.filter((o) => endMs(o) <= startMs(pick.event)).sort((a, b) => endMs(b) - endMs(a))[0];
    const alt = pool.find((s) => baseCode(s.event) !== baseCode(pick.event) && s.event.id !== pick.event.id && overlaps(s.event, pick.event) && compatible(s.event, others));
    const h = p ? hop(p, pick.event) : undefined;
    return { pick, alt, from: p && h ? { title: p.title, gapMin: h.gapMin, change: h.change, tight: h.tight } : undefined };
  });
  return { day, slots, candidates: new Set(pool.map((x) => baseCode(x.event))).size, fixed: fixed.filter((f) => dayOf(f) === day) };
}

/** Replacements for the slot of eventId (same time window, still feasible with the rest of the plan), best first. */
export function alternativesFor(inp: ScoreInput, eventId: string, n = 3): Scored[] {
  const e = inp.events.find((x) => x.id === eventId);
  if (!e) return [];
  const plans = new Map(inp.plans);
  plans.delete(eventId);
  const sub = { ...inp, plans };
  const ctx = makeCtx(sub);
  const fixed = fixedEvents(inp.events, plans);
  return dedupe(candidatePool(sub, dayOf(e), ctx, fixed))
    .filter((s) => s.event.id !== eventId && overlaps(s.event, e))
    .sort((a, b) => b.score - a.score)
    .slice(0, n);
}

/**
 * The best n candidates of a day for the Bedrock day plan: same pool as planDay (excludes planned/skipped events, repeats of
 * planned sessions and anything that clashes with or is unreachable from the user's plans), one slot per session code.
 */
export function topCandidates(inp: ScoreInput, day: string, n = 30): Scored[] {
  const ctx = makeCtx(inp);
  const fixed = fixedEvents(inp.events, inp.plans);
  return dedupe(candidatePool(inp, day, ctx, fixed).filter((s) => s.score >= MIN_SCORE))
    .sort((a, b) => b.score - a.score || startMs(a.event) - startMs(b.event) || (a.event.id < b.event.id ? -1 : 1))
    .slice(0, n);
}

/** Days with at least one catalog session, in order (for tests and the day selector). */
export const RECO_DAYS = DAYS;

export function methodLabel(hasSims: boolean): string {
  return hasSims ? '端末内ルール + 意味検索' : 'オフライン用の簡易おすすめ (ルールのみ)';
}

export const trackIdOf = (e: AppEvent): string => recoMeta(e.code).track.id;
export const venueShort = (id?: string) => venueById(id)?.short ?? '会場未設定';

// ---------- memo-derived interests (read on device, used only for local scoring, never sent) ----------
export async function loadMemoTerms(): Promise<string[]> {
  const texts: string[] = [];
  for (const r of await listReports()) {
    texts.push(r.title);
    for (const en of await listEntries(r.id)) if (en.text) texts.push(en.text);
  }
  return extractTerms(texts);
}
