import type { Features } from './features';

/**
 * Voice activity state machine: idle -> candidate -> speaking -> hangover -> idle. No DOM, no clock:
 * the caller passes one Features per 100 ms frame. A frame counts as voiced when it is `marginDb` above an
 * adaptive noise floor, above an absolute level, inside the speech band and not flat like noise.
 */
export type SensitivityId = 'low' | 'medium' | 'high';
export type VadState = 'idle' | 'candidate' | 'speaking' | 'hangover';

export interface VadConfig {
  /** dB above the noise floor a frame needs to count as voiced. */
  marginDb: number;
  /** Absolute minimum level (dBFS). */
  minDb: number;
  /** Minimum share of energy inside 300-3400 Hz (rejects low rumble and very high hiss; speech itself is often low-heavy). */
  minSpeechRatio: number;
  /** Frames flatter than this are noise. */
  maxFlatness: number;
  /** Voiced time needed before a session opens. Shorter bursts (door, cough, clap) never open. */
  minSpeechMs: number;
  /** Unvoiced gap tolerated while a candidate is building up. */
  candidateGapMs: number;
  /** Silence that closes a session (hangover length). */
  endSilenceMs: number;
  /** A session is closed after this long no matter what. */
  maxSessionMs: number;
}

/** Right after start the detector only listens (3 s): the room level is learned and nothing opens. */
export const WARMUP_FRAMES = 30;
/**
 * Noise floor = the lowest frame level of the last FLOOR_WINDOW frames (minimum statistics), updated all the
 * time, also during a session. An announcement over chatter has pauses that fall back to the chatter level, so
 * its floor stays at the chatter; a room that suddenly gets louder is learned within this window, and a session
 * opened by that change closes after endSilenceMs once the floor has caught up.
 */
export const FLOOR_WINDOW = 40;
/** Frames below this are digital silence (track not delivering yet, muted): ignored for the floor. */
const DEAD_DB = -90;

export const SENSITIVITY: Record<SensitivityId, VadConfig> = {
  low: { marginDb: 16, minDb: -42, minSpeechRatio: 0.05, maxFlatness: 0.25, minSpeechMs: 800, candidateGapMs: 200, endSilenceMs: 1800, maxSessionMs: 45_000 },
  medium: { marginDb: 11, minDb: -46, minSpeechRatio: 0.04, maxFlatness: 0.3, minSpeechMs: 600, candidateGapMs: 300, endSilenceMs: 2000, maxSessionMs: 45_000 },
  high: { marginDb: 7, minDb: -50, minSpeechRatio: 0.03, maxFlatness: 0.4, minSpeechMs: 400, candidateGapMs: 300, endSilenceMs: 2500, maxSessionMs: 45_000 },
};

export const FRAME_MS = 100;
export type CloseReason = 'silence' | 'max';
export interface VadEvent {
  type: 'open' | 'close';
  reason?: CloseReason;
}

export class Vad {
  state: VadState = 'idle';
  floorDb = -60;
  private frames = 0;
  private hist: number[] = [];
  private voicedMs = 0;
  private gapMs = 0;
  private silentMs = 0;
  private sessionMs = 0;

  constructor(public cfg: VadConfig) {}

  /** True when the frame looks like speech (floor not updated). */
  isVoiced(f: Features): boolean {
    return f.db >= this.floorDb + this.cfg.marginDb && f.db >= this.cfg.minDb && f.speechRatio >= this.cfg.minSpeechRatio && f.flatness <= this.cfg.maxFlatness;
  }

  /** Feeds one 100 ms frame. Returns an event when a session opens or closes. */
  step(f: Features): VadEvent | undefined {
    this.frames++;
    if (f.db > DEAD_DB) {
      this.hist.push(f.db);
      if (this.hist.length > FLOOR_WINDOW) this.hist.shift();
      this.floorDb = Math.min(...this.hist);
    }
    if (this.frames <= WARMUP_FRAMES || this.hist.length < 10) return undefined;
    const voiced = this.isVoiced(f);
    switch (this.state) {
      case 'idle':
        if (voiced) { this.state = 'candidate'; this.voicedMs = FRAME_MS; this.gapMs = 0; }
        return undefined;
      case 'candidate':
        if (voiced) { this.voicedMs += FRAME_MS; this.gapMs = 0; }
        else if ((this.gapMs += FRAME_MS) > this.cfg.candidateGapMs) { this.state = 'idle'; this.voicedMs = 0; return undefined; }
        if (this.voicedMs >= this.cfg.minSpeechMs) {
          this.state = 'speaking';
          this.silentMs = 0;
          this.sessionMs = this.voicedMs + this.gapMs;
          return { type: 'open' };
        }
        return undefined;
      case 'speaking':
      case 'hangover':
        this.sessionMs += FRAME_MS;
        if (this.sessionMs >= this.cfg.maxSessionMs) return this.close('max');
        if (voiced) { this.state = 'speaking'; this.silentMs = 0; return undefined; }
        this.state = 'hangover';
        if ((this.silentMs += FRAME_MS) >= this.cfg.endSilenceMs) return this.close('silence');
        return undefined;
    }
  }

  /** Ends the session from outside (budget cap, stop button). */
  close(reason: CloseReason): VadEvent {
    this.state = 'idle';
    this.voicedMs = 0;
    this.gapMs = 0;
    this.silentMs = 0;
    this.sessionMs = 0;
    return { type: 'close', reason };
  }
}
