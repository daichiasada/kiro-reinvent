// Turns Transcribe partial/final results into phrase chunks small enough to translate and speak
// while the speaker is still talking. Pure logic: time is passed in, nothing is scheduled here.

export interface SegWord {
  text: string;
  stable: boolean;
}

export interface SegInput {
  /** Transcribe ResultId. A new id starts a new utterance. */
  id: string;
  text: string;
  partial: boolean;
  words?: SegWord[];
}

export type FlushReason = 'sentence' | 'clause' | 'conjunction' | 'pause' | 'force' | 'final';

export interface Chunk {
  seq: number;
  /** Transcribe ResultId this chunk was cut from. */
  sourceId: string;
  text: string;
  /** True when the chunk ends a sentence (. ? !) or the utterance. */
  sentenceEnd: boolean;
  reason: FlushReason;
  /** Time the first word of this chunk became available. */
  startedAt: number;
  /** Time the chunk was emitted. */
  emittedAt: number;
}

export interface SegmenterOptions {
  pauseMs: number;
  forceMs: number;
  /** Minimum words before a comma/clause break or conjunction break is taken. */
  minClauseWords: number;
}

export const DEFAULT_SEG: SegmenterOptions = { pauseMs: 600, forceMs: 2500, minClauseWords: 3 };

/** Speed/accuracy trade-off: fast cuts every few words, accurate waits for sentence ends and pauses. */
export type SpeedMode = 'fast' | 'balanced' | 'accurate';
export const SPEED_SEG: Record<SpeedMode, SegmenterOptions> = {
  fast: { pauseMs: 350, forceMs: 1200, minClauseWords: 2 },
  balanced: DEFAULT_SEG,
  // minClauseWords above any real phrase turns off comma and conjunction cuts.
  accurate: { pauseMs: 900, forceMs: 12000, minClauseWords: 99 },
};

const SENTENCE_END = /[.?!。？！]["')\]]*$/;
const CLAUSE_END = /[,;:、]["')\]]*$/;
const CONJ = new Set(['and', 'but', 'so', 'because', 'which', 'that', 'while', 'then', 'when', 'where', 'or']);

// A phrase must not end on a word that needs the next one: translated alone, "do not have to" became
// 「繰り返してください」 (meaning reversed), "connect it to a" became 「a に接続します」 and "with a single"
// became 「シングルで」 (qa/eval, TRANSLATION_QUALITY.md). Pause and force cuts move back before such words.
const DANGLING = new Set([
  'a', 'an', 'the', 'to', 'of', 'in', 'on', 'at', 'for', 'with', 'from', 'by', 'about', 'into', 'onto', 'over', 'under',
  'than', 'as', 'like', 'via', 'per', 'across', 'between', 'through', 'without', 'and', 'or', 'but', 'not', 'no', 'never',
  "don't", "doesn't", "didn't", "can't", "won't", "isn't", "aren't", "wasn't", "weren't", "shouldn't", "wouldn't", "couldn't",
  'will', 'would', 'can', 'could', 'should', 'may', 'might', 'must', 'shall', 'do', 'does', 'did', 'is', 'are', 'was',
  'were', 'be', 'been', 'being', 'am', 'has', 'have', 'had', 'very', 'more', 'most', 'our', 'your', 'their', 'my', 'his',
  'her', 'its', 'this', 'these', 'those', 'every', 'each', 'some', 'any', 'million', 'billion', 'thousand', 'hundred',
  // nouns that are followed by a number: "room" + "302"
  'room', 'gate', 'level', 'floor', 'track',
]);
/** Determiner + one of these adjectives still needs its noun ("a single", "the new"). */
const DET = new Set(['a', 'an', 'the', 'our', 'your', 'their', 'my', 'his', 'her', 'its', 'this', 'these', 'those', 'every', 'each']);
const ADJ = new Set(['single', 'new', 'few', 'little', 'lot', 'couple', 'number', 'bit', 'quick', 'great', 'big', 'small', 'first', 'last', 'next', 'whole', 'entire', 'same', 'other', 'different', 'better', 'best']);
/** Adverbs that do not complete a verb group ("can now", "will also"). */
const ADV = new Set(['now', 'also', 'just', 'really', 'actually', 'still', 'even', 'only', 'already']);
/** Numbers and times wait for their unit ("11:00" + "a.m.", "10" + "minutes"). */
const NUMBERISH = /^\$?[\d.,:]+$/;
const bare = (w: string) => w.toLowerCase().replace(/^["'(]+|["')\]]+$/g, '');

/**
 * Number of leading words that can end a phrase without a dangling tail. Words with a clause or sentence
 * mark end safely. Exported for sim-check.
 */
export function safeCut(words: string[], n = words.length): number {
  while (n > 0) {
    const raw = words[n - 1];
    if (SENTENCE_END.test(raw) || CLAUSE_END.test(raw)) break;
    const w = bare(raw);
    const prev = n >= 2 ? bare(words[n - 2]) : '';
    if (DANGLING.has(w) || NUMBERISH.test(w)) { n--; continue; }
    if (ADV.has(w) && DANGLING.has(prev)) { n -= 2; continue; }
    if (ADJ.has(w) && DET.has(prev)) { n -= 2; continue; }
    break;
  }
  return Math.max(0, n);
}

interface State {
  id: string;
  /** Number of words already emitted for this result id. */
  emitted: number;
  /** Stable (or final) words not yet emitted. */
  pending: string[];
  startedAt: number;
  lastGrow: number;
}

export class Segmenter {
  private seq = 0;
  private states = new Map<string, State>();
  private opts: SegmenterOptions;

  constructor(opts: Partial<SegmenterOptions> = {}) {
    this.opts = { ...DEFAULT_SEG, ...opts };
  }

  setOptions(opts: Partial<SegmenterOptions>) {
    this.opts = { ...this.opts, ...opts };
  }

  /** Feeds one Transcribe result; returns chunks that are ready now. */
  push(input: SegInput, now: number): Chunk[] {
    const words = input.words?.length
      ? input.words
      : // No word info: treat everything but the last (still changing) word as stable.
        input.text.split(/\s+/).filter(Boolean).map((t, i, a) => ({ text: t, stable: !input.partial || i < a.length - 1 }));
    let stableCount = words.length;
    if (input.partial) {
      stableCount = 0;
      while (stableCount < words.length && words[stableCount].stable) stableCount++;
    }
    let st = this.states.get(input.id);
    if (!st) this.states.set(input.id, (st = { id: input.id, emitted: 0, pending: [], startedAt: now, lastGrow: now }));
    const avail = words.slice(st.emitted, stableCount).map((w) => w.text);
    if (avail.length > st.pending.length) {
      if (st.pending.length === 0) st.startedAt = now;
      st.lastGrow = now;
    }
    st.pending = avail;

    const out = this.cut(st, now, false);
    if (!input.partial) {
      const rest = this.take(st, st.pending.length, 'final', now, true);
      if (rest) out.push(rest);
      this.states.delete(input.id);
    }
    return out;
  }

  /** Call regularly (e.g. every 100 ms) so pauses and the force limit fire without new input. */
  tick(now: number): Chunk[] {
    const out: Chunk[] = [];
    for (const st of this.states.values()) out.push(...this.cut(st, now, true));
    return out;
  }

  /** Emits whatever is pending (stream ended). */
  flush(now: number): Chunk[] {
    const out: Chunk[] = [];
    for (const st of this.states.values()) {
      const c = this.take(st, st.pending.length, 'final', now, true);
      if (c) out.push(c);
    }
    this.states.clear();
    return out;
  }

  private cut(st: State, now: number, timed: boolean): Chunk[] {
    const out: Chunk[] = [];
    for (;;) {
      const p = st.pending;
      if (!p.length) break;
      // 1. Sentence end: cut after the last sentence-ending word.
      let idx = -1;
      for (let i = 0; i < p.length; i++) if (SENTENCE_END.test(p[i])) idx = i;
      if (idx >= 0) {
        out.push(this.take(st, idx + 1, 'sentence', now, true)!);
        continue;
      }
      // 2. Clause end (comma etc.) once the clause has enough words.
      let ci = -1;
      for (let i = 0; i < p.length; i++) if (CLAUSE_END.test(p[i]) && i + 1 >= this.opts.minClauseWords) ci = i;
      if (ci >= 0) {
        out.push(this.take(st, ci + 1, 'clause', now, false)!);
        continue;
      }
      // 3. Before a conjunction that follows a long enough phrase.
      let ji = -1;
      for (let i = this.opts.minClauseWords + 2; i < p.length; i++) if (CONJ.has(p[i].toLowerCase())) { ji = i; break; }
      if (ji >= 0) {
        out.push(this.take(st, ji, 'conjunction', now, false)!);
        continue;
      }
      break;
    }
    if (st.pending.length) {
      // Pause and force cuts stop before a dangling tail; the held words start the next phrase.
      const minSafe = Math.min(this.opts.minClauseWords, 3);
      const n = safeCut(st.pending);
      if (now - st.startedAt >= this.opts.forceMs) {
        out.push(this.take(st, n >= minSafe ? n : st.pending.length, 'force', now, false)!);
      } else if (timed && now - st.lastGrow >= this.opts.pauseMs && n >= minSafe) {
        out.push(this.take(st, n, 'pause', now, false)!);
      } else if (timed && now - st.lastGrow >= this.opts.pauseMs * 2) {
        // The hold is bounded: after a second pause length the words are spoken anyway (latency first).
        out.push(this.take(st, st.pending.length, 'pause', now, false)!);
      }
    }
    return out;
  }

  private take(st: State, n: number, reason: FlushReason, now: number, sentenceEnd: boolean): Chunk | null {
    if (n <= 0 || !st.pending.length) return null;
    const words = st.pending.splice(0, n);
    st.emitted += n;
    const startedAt = st.startedAt;
    st.startedAt = now;
    st.lastGrow = now;
    return { seq: ++this.seq, sourceId: st.id, text: words.join(' '), sentenceEnd, reason, startedAt, emittedAt: now };
  }
}
