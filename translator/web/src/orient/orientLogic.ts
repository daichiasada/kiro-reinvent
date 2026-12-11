// TEMPORARY tool (re:Orient, /orient/): pure logic, no DOM and no AWS. To remove the whole tool see translator/PHOTO_ORIENT_TOOL.md.
import { addTurn, type Step, type Turn } from '../lib/rotateMath';

export const MIN_CONFIDENCE = 0.6;
export const MAX_PARALLEL = 3;
export const MAX_PER_RUN = 200;
export const SEND_SIDE = 768;
export const SEND_QUALITY = 0.7;
export const MAX_RETRIES = 2;
export const CACHE_KEY = 'orientScanV1';

export const ORIENT_PROMPT = [
  'You look at ONE photo and decide how many degrees it must be rotated CLOCKWISE to be upright (the way a person would hold it to view it normally).',
  'The image may be rotated by 0, 90, 180 or 270 degrees. Do not assume the EXIF orientation is correct; judge only from what you see.',
  'Answer with strict JSON only, no other text: {"rotate_cw":0|90|180|270|null,"confidence":0..1}',
  'rotate_cw is the clockwise rotation in degrees that makes the image upright. 0 means it is already upright.',
  'Use null for rotate_cw when you are unsure (confidence low). Never guess.',
  'Clues: slides and text: follow the reading direction of the text, a headline is at the top. People: heads up, feet down. Food: the plate and table edge are at the bottom. Dark scenes: use light sources and the floor. Screens: status bar or window title is at the top. Floors and ceilings: the floor is at the bottom, the ceiling at the top.',
].join('\n');

export interface Verdict { turn: Turn | null; confidence: number }

const clamp01 = (n: number) => (n < 0 ? 0 : n > 1 ? 1 : n);

/** Reads the model text. Tolerates code fences and prose around the JSON. Garbage, null or a non multiple of 90 is "unsure" (turn null). */
export function parseVerdict(text: string): Verdict {
  const unsure: Verdict = { turn: null, confidence: 0 };
  const m = /\{[^{}]*\}/.exec(text ?? '');
  if (!m) return unsure;
  let o: unknown;
  try { o = JSON.parse(m[0]); } catch { return unsure; }
  if (!o || typeof o !== 'object') return unsure;
  const r = o as { rotate_cw?: unknown; confidence?: unknown };
  const c = typeof r.confidence === 'number' && Number.isFinite(r.confidence) ? clamp01(r.confidence) : 0;
  const d = typeof r.rotate_cw === 'number' ? r.rotate_cw : NaN;
  if (!Number.isInteger(d) || d < 0 || d > 270 || d % 90 !== 0) return { turn: null, confidence: c };
  return { turn: d as Turn, confidence: c };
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

/** Manual fix: 左に回す / 右に回す on the chosen turn. */
export const turnLeft = (cur: Turn): Turn => addTurn(cur, -90);
export const turnRight = (cur: Turn): Turn => addTurn(cur, 90);

export interface ScanRecord { rev: number; turn: Turn | null; confidence: number }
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
      if (r && typeof r.rev === 'number' && typeof r.confidence === 'number' && (r.turn === null || [0, 90, 180, 270].includes(r.turn))) out[id] = r;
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
