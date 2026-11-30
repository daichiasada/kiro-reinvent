// Chooses the speaking rate from the backlog and drops stale phrases when the interpreter
// falls too far behind. Pure logic.

export interface PacerOptions {
  minRate: number;
  maxRate: number;
  /** Drop queued phrases while the head is older than this (ms). */
  maxLagMs: number;
  /** Japanese characters spoken per second at 100% rate. */
  charsPerSec: number;
}

export const DEFAULT_PACER: PacerOptions = { minRate: 110, maxRate: 140, maxLagMs: 4000, charsPerSec: 7.5 };

export interface SpeechItem {
  id: number;
  text: string;
  /** When the source phrase was ready (ms), used for lag. */
  sourceAt: number;
}

/** Backlog in seconds -> speaking rate in percent (110, 120, 130, 140). */
export function rateForBacklog(backlogSec: number, o: PacerOptions = DEFAULT_PACER): number {
  const r = backlogSec < 1 ? 110 : backlogSec < 2 ? 120 : backlogSec < 3 ? 130 : 140;
  return Math.min(o.maxRate, Math.max(o.minRate, r));
}

export class Pacer {
  private queue: SpeechItem[] = [];
  private opts: PacerOptions;
  constructor(opts: Partial<PacerOptions> = {}) {
    this.opts = { ...DEFAULT_PACER, ...opts };
  }

  push(item: SpeechItem) {
    this.queue.push(item);
  }

  get length() {
    return this.queue.length;
  }

  clear() {
    this.queue = [];
  }

  /** Estimated seconds to speak the queued text at `rate`. */
  queuedSeconds(rate: number): number {
    const chars = this.queue.reduce((n, q) => n + q.text.length, 0);
    return chars / (this.opts.charsPerSec * (rate / 100));
  }

  /**
   * Takes the next phrase to speak. `playerQueuedSec` is audio already scheduled in the player.
   * Phrases whose lag (age plus audio ahead of them) exceeds maxLagMs are dropped, oldest first,
   * but the newest queued phrase is always kept so the listener still hears the current meaning.
   */
  next(now: number, playerQueuedSec: number): { item: SpeechItem; rate: number; dropped: SpeechItem[] } | null {
    const dropped: SpeechItem[] = [];
    while (this.queue.length > 1 && now - this.queue[0].sourceAt + playerQueuedSec * 1000 > this.opts.maxLagMs) {
      dropped.push(this.queue.shift()!);
    }
    const item = this.queue.shift();
    if (!item) return null;
    // Backlog: audio not yet played plus the phrases still queued behind this one.
    const backlog = playerQueuedSec + this.queuedSeconds(this.opts.minRate);
    return { item, rate: rateForBacklog(backlog, this.opts), dropped };
  }
}
