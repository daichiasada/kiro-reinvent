/**
 * Pure logic of the always-on English listening of the 会話 tab (Issue #34, ENGLISH_ALWAYS_ON_DESIGN.md).
 * No DOM, no AWS: scripts/conv-always-check.mjs asserts everything here, and lib/convListener.ts wires it to the
 * microphone and the Transcribe streams.
 */

// ---------- limits (cost guards, design note section 6) and the QA hook (section 11) ----------

export interface Limits {
  /** No recognised speech for this long: both streams are closed (tap to resume). */
  idleMs: number;
  /** Listening time per day and device; beyond it the user is asked to confirm. */
  dailyMs: number;
  /** One press of 自分が話す ends after this long. */
  holdMs: number;
  /** A Transcribe stream is replaced before the 4 h service limit. */
  refreshMs: number;
}

export const PROD_LIMITS: Limits = {
  idleMs: 30 * 60_000,
  dailyMs: 10 * 3_600_000,
  holdMs: 60_000,
  refreshMs: (3 * 60 + 50) * 60_000,
};

export type ResolvedLimits = Limits & { qa: boolean };

/**
 * The limits for this page. Only with `?qa=1` in the URL, `?qa_idle=<s>`, `?qa_cap=<s>` and `?qa_hold=<s>` are read,
 * and each value can only make a limit SHORTER (Math.min with the production value): a wrongly added flag is safe,
 * and no URL can lengthen a limit or switch a guard off. Values are whole seconds, at least 1.
 */
export function resolveLimits(search: string, prod: Limits = PROD_LIMITS): ResolvedLimits {
  const p = new URLSearchParams(search);
  if (p.get('qa') !== '1') return { ...prod, qa: false };
  const secs = (key: string): number | null => {
    const raw = p.get(key);
    if (raw === null || raw.trim() === '') return null;
    const n = Math.floor(Number(raw));
    return Number.isFinite(n) ? Math.max(1, n) * 1000 : null;
  };
  const idle = secs('qa_idle');
  const cap = secs('qa_cap');
  const hold = secs('qa_hold');
  return {
    idleMs: idle === null ? prod.idleMs : Math.min(prod.idleMs, idle),
    dailyMs: cap === null ? prod.dailyMs : Math.min(prod.dailyMs, cap),
    holdMs: hold === null ? prod.holdMs : Math.min(prod.holdMs, hold),
    refreshMs: prod.refreshMs,
    qa: true,
  };
}

// ---------- reconnect ----------

export const BACKOFF_BASE_MS = 1000;
export const BACKOFF_MAX_MS = 15_000;
/** After this many failed attempts in a row the listener gives up and shows an error. */
export const MAX_RECONNECTS = 5;
/** A stream that stayed open at least this long counts as healthy: the failure count starts again. */
export const STABLE_MS = 30_000;

/** 1 s, 2 s, 4 s, 8 s, then 15 s, each ±20%. `rand` is a number in [0, 1). */
export function backoffMs(attempt: number, rand = 0.5): number {
  const base = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.max(0, attempt));
  return Math.round(base * (0.8 + 0.4 * rand));
}

// ---------- which results are not translated ----------

const FILLERS = new Set(['um', 'umm', 'uh', 'uhh', 'hmm', 'hm', 'mm', 'mmm', 'mhm', 'erm', 'er']);

/** Fewer than 2 characters (ignoring spaces and punctuation), or only a filler word (um, uh, hmm, mm). */
export function isTrivialText(text: string): boolean {
  const core = text.replace(/[\s.,!?;:、。！？…'"“”‘’()\-]/g, '');
  if (core.length < 2) return true;
  return FILLERS.has(core.toLowerCase());
}

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/**
 * Drops final results already seen: the same result id (a re-sent final after a reconnect) and the same text again
 * within `windowMs` (the same sentence under a new id, e.g. from two overlapping streams).
 */
export class FinalDeduper {
  private ids = new Set<string>();
  private last = { text: '', at: -Infinity };
  private overlapUntil = -Infinity;
  constructor(private windowMs = 8000, private maxIds = 300) {}
  /**
   * A reconnect, stream refresh or mic restart happened: for one window, a final with the same text as the previous
   * one is taken as the replay of the same speech. Outside that window the text rule is off, so a partner saying
   * "Yes." twice is kept twice.
   */
  markOverlap(now: number) {
    this.overlapUntil = now + this.windowMs;
  }
  /** 'ok' = new; 'dup-id' = this id was already final; 'dup-text' = same sentence just before. */
  accept(id: string, text: string, now: number): 'ok' | 'dup-id' | 'dup-text' {
    if (this.ids.has(id)) return 'dup-id';
    const n = norm(text);
    if (n && n === this.last.text && now - this.last.at < this.windowMs && now < this.overlapUntil) return 'dup-text';
    this.ids.add(id);
    if (this.ids.size > this.maxIds) this.ids.delete(this.ids.values().next().value as string);
    this.last = { text: n, at: now };
    return 'ok';
  }
  isFinal(id: string) {
    return this.ids.has(id);
  }
}

/**
 * When English results are thrown away instead of shown:
 * - while Japanese is being held and the ja-JP stream has produced its first result (the Japanese voice also
 *   reaches the en-US stream and comes out as junk English), plus `graceMs` after the last Japanese result;
 * - while our own text-to-speech plays, plus `ttsTailMs` after it (speaker tail and Transcribe delay).
 * English before the first Japanese result of a hold is kept: the partner can speak during a hold.
 */
export class EnglishGate {
  private held = false;
  private jaSeen = false;
  private lastJaAt = -Infinity;
  private speaking = false;
  private speechEndedAt = -Infinity;
  constructor(private graceMs = 600, private ttsTailMs = 800) {}
  holdStart() {
    this.held = true;
    this.jaSeen = false;
  }
  holdEnd(now: number) {
    this.held = false;
    this.lastJaAt = now;
  }
  jaEvent(now: number) {
    this.jaSeen = true;
    this.lastJaAt = now;
  }
  setSpeaking(speaking: boolean, now: number) {
    if (!speaking && this.speaking) this.speechEndedAt = now;
    this.speaking = speaking;
  }
  isHeld() {
    return this.held;
  }
  shouldDrop(now: number): boolean {
    if (this.speaking || now - this.speechEndedAt < this.ttsTailMs) return true;
    if (!this.jaSeen) return false;
    return this.held || now - this.lastJaAt < this.graceMs;
  }
}

// ---------- daily listening time ----------

export type Store = Pick<Storage, 'getItem' | 'setItem'>;
export const USAGE_KEY = 'convListenUsage';
const dayKey = (now: number) => {
  const d = new Date(now);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
};

/**
 * Listening time of this device today (localStorage, resets at local midnight). `ack` is the total at the moment the
 * user confirmed to go on, so the next confirmation comes one full cap later.
 */
export class UsageMeter {
  private rec: { day: string; ms: number; ack: number };
  constructor(private store: Store | null, now = Date.now()) {
    let rec = { day: dayKey(now), ms: 0, ack: 0 };
    try {
      const v = JSON.parse(store?.getItem(USAGE_KEY) ?? 'null');
      if (v && v.day === rec.day && Number.isFinite(v.ms) && Number.isFinite(v.ack)) rec = { day: v.day, ms: Math.max(0, v.ms), ack: Math.max(0, v.ack) };
    } catch { /* broken JSON: start from zero */ }
    this.rec = rec;
  }
  private roll(now: number) {
    const day = dayKey(now);
    if (day !== this.rec.day) this.rec = { day, ms: 0, ack: 0 };
  }
  private save() {
    try { this.store?.setItem(USAGE_KEY, JSON.stringify(this.rec)); } catch { /* storage unavailable: counted in memory only */ }
  }
  add(ms: number, now: number) {
    this.roll(now);
    this.rec.ms += Math.max(0, ms);
    this.save();
  }
  total(now: number) {
    this.roll(now);
    return this.rec.ms;
  }
  overLimit(capMs: number, now: number) {
    this.roll(now);
    return this.rec.ms - this.rec.ack >= capMs;
  }
  acknowledge(now: number) {
    this.roll(now);
    this.rec.ack = this.rec.ms;
    this.save();
  }
}

// ---------- start policy ----------

export type MicPermission = 'granted' | 'prompt' | 'denied' | 'unsupported';

/** Automatic start (no tap) only when the user turned it on for this device AND the browser already allows the mic. */
export const canAutoStart = (preferenceOn: boolean, permission: MicPermission) => preferenceOn && permission === 'granted';
