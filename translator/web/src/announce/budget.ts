/**
 * Transcribe seconds per rolling window (default one hour). Time is passed in. Usage is the audio seconds
 * sent to Transcribe (pre-roll included); streaming is billed per second with no minimum.
 */
export const HOUR_MS = 3_600_000;

export class Budget {
  private done: { at: number; sec: number }[] = [];
  private openAt: number | undefined;
  private openSec = 0;

  constructor(public capSec: number, private windowMs = HOUR_MS) {}

  private prune(now: number) {
    this.done = this.done.filter((u) => now - u.at < this.windowMs);
  }
  /** Seconds used in the window, including the session that is open now. */
  used(now: number): number {
    this.prune(now);
    return this.done.reduce((a, u) => a + u.sec, 0) + this.openSec;
  }
  remaining(now: number): number {
    return Math.max(0, this.capSec - this.used(now));
  }
  /** Over budget: a new session must not open. */
  isOver(now: number): boolean {
    return this.used(now) >= this.capSec;
  }
  begin(now: number) {
    this.openAt = now;
    this.openSec = 0;
  }
  /** Adds audio seconds to the open session. */
  add(sec: number) {
    if (this.openAt !== undefined) this.openSec += sec;
  }
  end(now: number) {
    if (this.openAt === undefined) return;
    this.done.push({ at: now, sec: this.openSec });
    this.openAt = undefined;
    this.openSec = 0;
  }
  /** Finished usage still inside the window, to keep across app restarts (the hour does not reset on reload). */
  snapshot(now: number): { at: number; sec: number }[] {
    this.prune(now);
    return this.done.map((u) => ({ ...u }));
  }
  restore(rows: unknown, now: number) {
    if (!Array.isArray(rows)) return;
    this.done = rows
      .filter((u): u is { at: number; sec: number } => !!u && typeof u.at === 'number' && typeof u.sec === 'number' && u.sec >= 0 && u.at <= now + 60_000)
      .map((u) => ({ at: u.at, sec: Math.min(u.sec, 3600) }));
    this.prune(now);
  }
  get isOpen() {
    return this.openAt !== undefined;
  }
  setCap(capSec: number) {
    this.capSec = capSec;
  }
}
