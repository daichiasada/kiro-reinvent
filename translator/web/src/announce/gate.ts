import { Budget } from './budget';
import { frameFeatures } from './features';
import { PreRoll } from './ring';
import { FRAME_MS, Vad, type CloseReason, type VadConfig, type VadState } from './vad';

/** What the gate wants done with one chunk. */
export interface GateOut {
  /** Chunks to send to Transcribe now: on opening, the pre-roll then the live chunk; while open, the live chunk. */
  send: Uint8Array[];
  event?: { type: 'open' } | { type: 'close'; reason: CloseReason | 'cap' };
  /** The detector wanted to open but the hourly cap blocked it. */
  blocked?: boolean;
  state: VadState | 'capped';
}

/**
 * Ties pre-roll, detector and budget together. Chunks are 100 ms of 16 kHz PCM; `now` is passed in.
 * While no session is open every chunk only goes into the ring buffer (nothing leaves the device).
 */
export class StandbyGate {
  readonly ring: PreRoll;
  readonly vad: Vad;
  readonly budget: Budget;
  private open = false;

  constructor(cfg: VadConfig, budget: Budget, preRollSec = 3) {
    this.vad = new Vad(cfg);
    this.budget = budget;
    this.ring = new PreRoll(preRollSec);
  }

  get isOpen() {
    return this.open;
  }

  /** Level of the last chunk in dBFS (for the screen). */
  lastDb = -100;

  feed(chunk: Uint8Array, now: number): GateOut {
    const f = frameFeatures(chunk);
    this.lastDb = f.db;
    const ev = this.vad.step(f);
    if (this.open) {
      this.budget.add(FRAME_MS / 1000);
      if (ev?.type === 'close') return this.finish(now, ev.reason ?? 'silence', [chunk]);
      if (this.budget.isOver(now)) { this.vad.close('max'); return this.finish(now, 'cap', [chunk]); }
      return { send: [chunk], state: this.vad.state };
    }
    this.ring.push(chunk);
    if (ev?.type === 'open') {
      if (this.budget.isOver(now)) {
        // Over budget: stay shut, and keep the detector from reporting a session that does not exist.
        this.vad.close('max');
        return { send: [], blocked: true, state: 'capped' };
      }
      this.open = true;
      this.budget.begin(now);
      const send = this.ring.drain();
      this.budget.add((send.length * FRAME_MS) / 1000);
      return { send, event: { type: 'open' }, state: this.vad.state };
    }
    return { send: [], state: this.budget.isOver(now) ? 'capped' : this.vad.state };
  }

  /** Closes an open session from outside (stop button). Returns true when one was open. */
  stop(now: number): boolean {
    if (!this.open) return false;
    this.vad.close('max');
    this.finish(now, 'silence', []);
    return true;
  }

  private finish(now: number, reason: CloseReason | 'cap', send: Uint8Array[]): GateOut {
    this.open = false;
    this.budget.end(now);
    this.ring.clear();
    return { send, event: { type: 'close', reason }, state: this.vad.state };
  }
}
