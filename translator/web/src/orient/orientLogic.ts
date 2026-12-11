// TEMPORARY tool (re:Orient, /orient/): pure logic, no DOM and no AWS. To remove the whole tool see translator/PHOTO_ORIENT_TOOL.md.
import { addTurn, type Step, type Turn } from '../lib/rotateMath';

export const MIN_CONFIDENCE = 0.6;
export const MAX_PARALLEL = 3;
export const MAX_PER_RUN = 200;
export const SEND_SIDE = 768;
export const SEND_QUALITY = 0.7;
export const MAX_RETRIES = 2;
export const CACHE_KEY = 'orientScanV2';

/** Two passes over a 2x2 contact sheet; the tile order differs so no letter or position bias survives both. */
export const PASS_ORDERS: Turn[][] = [[0, 90, 180, 270], [270, 180, 90, 0]];
export const PASSES = PASS_ORDERS.length;
export const AGREE_CONFIDENCE = 0.9;
export const DISAGREE_CONFIDENCE = 0.3;
const LABELS = ['A', 'B', 'C', 'D'] as const;

/** The tile with label L shows the photo turned clockwise by `turn`. Answering L means rotate_cw = that turn. */
export const tilesFor = (passIndex: number): { label: string; turn: Turn }[] =>
  PASS_ORDERS[passIndex].map((turn, i) => ({ label: LABELS[i], turn }));

export const SHEET_PROMPT = [
  'You see ONE image: a 2x2 contact sheet of the SAME photo turned in four different ways. The tiles are labelled A, B, C, D in their corners.',
  'Exactly one tile shows the photo the way a person would normally see it (upright). Pick that tile. Judge only from what you see.',
  'Answer with strict JSON only, no other text: {"upright":"A"|"B"|"C"|"D"|null,"reason":"<=15 words naming what is at the top and bottom"}',
  'Use null for upright when you are unsure. Never guess.',
  'Clues: slides and text: follow the reading direction of the text, a headline is at the top. People: heads up, feet down. Food: the plate and table edge are at the bottom. Dark scenes: use light sources and the floor. Screens: status bar or window title is at the top. Floors and ceilings: the floor is at the bottom, the ceiling at the top.',
].join('\n');

export interface SheetAnswer { turn: Turn | null; reason: string }

/** Reads the model text of one pass. Tolerates fences and prose. Only an exact A-D (any case) counts; anything else is null. Extra fields (such as a self-reported confidence) are ignored. */
export function parseSheetAnswer(text: string, passIndex: number): SheetAnswer {
  const none: SheetAnswer = { turn: null, reason: '' };
  const m = /\{[^{}]*\}/.exec(text ?? '');
  if (!m) return none;
  let o: unknown;
  try { o = JSON.parse(m[0]); } catch { return none; }
  if (!o || typeof o !== 'object') return none;
  const r = o as { upright?: unknown; reason?: unknown };
  const reason = typeof r.reason === 'string' ? r.reason.trim().slice(0, 120) : '';
  if (typeof r.upright !== 'string' || !/^[A-Da-d]$/.test(r.upright)) return { turn: null, reason };
  const label = r.upright.toUpperCase();
  const tile = tilesFor(passIndex).find((t) => t.label === label);
  return { turn: tile ? tile.turn : null, reason };
}

export interface Verdict { turn: Turn | null; confidence: number }

/** Confidence comes from agreement only: every pass names the same turn => AGREE, anything else (a null, a difference) => unsure. */
export function combinePasses(passes: (Turn | null)[]): Verdict {
  const first = passes[0];
  if (passes.length > 0 && first !== null && first !== undefined && passes.every((t) => t === first)) return { turn: first, confidence: AGREE_CONFIDENCE };
  return { turn: null, confidence: DISAGREE_CONFIDENCE };
}

/** Turn the AI gave to use by default: only a sure verdict counts, else 0 (leave as is). */
export const defaultTurn = (v: { turn: Turn | null; confidence: number }): Turn => (v.turn !== null && v.confidence >= MIN_CONFIDENCE ? v.turn : 0);
export const isUnsure = (v: { turn: Turn | null; confidence: number }) => v.turn === null || v.confidence < MIN_CONFIDENCE;
/** Pre-selected for apply: AI turn != 0 and confidence >= MIN_CONFIDENCE. */
export const defaultSelected = (v: { turn: Turn | null; confidence: number }) => defaultTurn(v) !== 0;

/** Clockwise turn to the rotation step handed to rotateCaptionPhoto (0 = nothing to do). */
export function stepFor(turn: Turn): Step | null {
  switch (turn) {
    case 90: return 90;
    case 270: return -90;
    case 180: return 180;
    default: return null;
  }
}

/** THE mapping from a chosen turn to a rotation step, used by both the preview and the apply (0 = nothing to do). */
export const previewStep = (turn: Turn): Step | 0 => stepFor(turn) ?? 0;

/** Detail page routes: #/photo/<id>. */
export const photoHref = (id: string) => '#/photo/' + encodeURIComponent(id);
export function parseRoute(hash: string): { name: 'list' } | { name: 'photo'; id: string } {
  const m = /^#\/photo\/(.+)$/.exec(hash ?? '');
  if (!m) return { name: 'list' };
  try { return { name: 'photo', id: decodeURIComponent(m[1]) }; } catch { return { name: 'list' }; }
}
/** Previous and next id in the list (no wrap-around). A missing id has index -1 and no neighbours. */
export function neighbors(ids: string[], id: string): { prev?: string; next?: string; index: number; total: number } {
  const index = ids.indexOf(id);
  if (index < 0) return { index: -1, total: ids.length };
  return { prev: index > 0 ? ids[index - 1] : undefined, next: index < ids.length - 1 ? ids[index + 1] : undefined, index, total: ids.length };
}

/** On-device self-check: photos turned by these clockwise angles are judged; the right answer is the turn that undoes it. */
export const SELF_CHECK_TURNS: Turn[] = [180, 180, 90, 270, 180, 90];
export const SELF_CHECK_MAX = 6;
export const expectedFor = (appliedTurn: Turn): Turn => ((360 - appliedTurn) % 360) as Turn;
export function summarizeSelfCheck(rows: { applied: Turn; got: Turn | null }[]): { total: number; right: number; wrong: number; unsure: number } {
  let right = 0, wrong = 0, unsure = 0;
  for (const r of rows) {
    if (r.got === null) unsure++;
    else if (r.got === expectedFor(r.applied)) right++;
    else wrong++;
  }
  return { total: rows.length, right, wrong, unsure };
}

/** Manual fix: 左に回す / 右に回す on the chosen turn. */
export const turnLeft = (cur: Turn): Turn => addTurn(cur, -90);
export const turnRight = (cur: Turn): Turn => addTurn(cur, 90);

export interface ScanRecord { rev: number; turn: Turn | null; confidence: number; passes: (Turn | null)[]; reasons: string[] }
export type ScanCache = Record<string, ScanRecord>;

export const isFresh = (r: ScanRecord | undefined, currentRev: number): r is ScanRecord => !!r && r.rev === currentRev;

export function pruneCache(cache: ScanCache, liveIds: Iterable<string>): ScanCache {
  const live = new Set(liveIds);
  return Object.fromEntries(Object.entries(cache).filter(([id]) => live.has(id)));
}

/** Reads a stored cache defensively (a broken value is an empty cache). */
export function readCache(raw: string | null): ScanCache {
  if (!raw) return {};
  try {
    const o = JSON.parse(raw) as ScanCache;
    const out: ScanCache = {};
    for (const [id, r] of Object.entries(o ?? {})) {
      const isTurn = (t: unknown) => t === null || (typeof t === 'number' && [0, 90, 180, 270].includes(t));
      if (r && typeof r.rev === 'number' && typeof r.confidence === 'number' && isTurn(r.turn)
        && Array.isArray(r.passes) && r.passes.every(isTurn) && Array.isArray(r.reasons) && r.reasons.every((x) => typeof x === 'string')) out[id] = r;
    }
    return out;
  } catch { return {}; }
}

/** Runs worker over the items not fresh in the cache: at most `parallel` at once, at most MAX_PER_RUN started, stops starting new ones when shouldStop() is true. Returns how many were started. */
export async function runLimited<T extends { id: string; rev: number }>(
  items: T[], cache: ScanCache, worker: (item: T) => Promise<void>, parallel = MAX_PARALLEL, shouldStop: () => boolean = () => false, maxPerRun = MAX_PER_RUN,
): Promise<number> {
  const todo = items.filter((it) => !isFresh(cache[it.id], it.rev)).slice(0, maxPerRun);
  let next = 0;
  let started = 0;
  const lane = async () => {
    while (next < todo.length && !shouldStop()) {
      const it = todo[next++];
      started++;
      await worker(it);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(parallel, MAX_PARALLEL)) }, lane));
  return started;
}

export const isThrottle = (err: unknown) => {
  const n = (err as { name?: string } | null)?.name ?? '';
  return n === 'ThrottlingException' || n === 'ServiceUnavailableException' || n === 'ServiceUnavailable';
};
export const backoffMs = (attempt: number) => 800 * 2 ** attempt;

/** Apply loop. Rotates each item by its chosen turn, but only while the photo is still the picture that was judged and shown:
 * when the current rev differs from the item's rev (or the photo is gone), it is skipped and counted as failed. Turn 0 is skipped silently.
 * One failing photo never stops the others. */
export async function applyRotations<U>(
  items: { id: string; rev: number; turn: Turn }[],
  deps: { currentRev: (id: string) => Promise<number | undefined>; rotate: (id: string, step: Step) => Promise<U> },
): Promise<{ done: U[]; failed: string[] }> {
  const done: U[] = [];
  const failed: string[] = [];
  for (const it of items) {
    const step = stepFor(it.turn);
    if (!step) continue;
    try {
      const rev = await deps.currentRev(it.id);
      if (rev === undefined || rev !== it.rev) { failed.push(it.id); continue; }
      done.push(await deps.rotate(it.id, step));
    } catch { failed.push(it.id); }
  }
  return { done, failed };
}

/** Bulk undo in reverse order of the rotations. Returns how many were left as they are (undo refused or threw). */
export async function undoBatch<U>(undos: U[], undo: (u: U) => Promise<boolean>): Promise<number> {
  let kept = 0;
  for (const u of [...undos].reverse()) { try { if (!(await undo(u))) kept++; } catch { kept++; } }
  return kept;
}
