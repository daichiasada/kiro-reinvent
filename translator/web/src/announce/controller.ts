import { errorMessage } from '../lib/aws';
import { openStandbyMic, type StandbyMic } from '../lib/standbyMic';
import { startTranscriptionOn, type TranscriptEvent } from '../lib/transcribe';
import { Budget } from './budget';
import { AudioFeed } from './feed';
import { StandbyGate } from './gate';
import { loadUsage, saveUsage, type StandbySettings } from './settings';
import { SENSITIVITY, type CloseReason } from './vad';

export type StandbyState = 'idle' | 'starting' | 'waiting' | 'listening' | 'capped' | 'error';

export interface StandbyView {
  state: StandbyState;
  /** Detections since standby was switched on. */
  detections: number;
  /** Transcribe seconds used in the last hour, and the cap. */
  usedSec: number;
  capSec: number;
  /** Mic level 0..1 for the meter. */
  level: number;
  /** Current level and the learned room level, dBFS (rounded). */
  db: number;
  floorDb: number;
  error?: string;
}

export interface DetectionInfo {
  /** Session start (the moment the detector opened, epoch ms). */
  at: number;
  /** Audio seconds sent to Transcribe (pre-roll included). */
  audioSec: number;
  reason: CloseReason | 'cap' | 'stop' | 'error';
}

export interface StandbyEvents {
  onView(v: StandbyView): void;
  /** English text from Transcribe while a detection is open. */
  onTranscript(e: TranscriptEvent): void;
  onOpen(at: number): void;
  onClose(info: DetectionInfo): void;
}

const CLOSE_GRACE_MS = 4000;

/**
 * Keeps the microphone open, runs the gate over every chunk and starts / ends a Transcribe stream per
 * announcement. Chunks reach the network only while a detection is open.
 */
export class StandbyController {
  private gate: StandbyGate;
  private budget: Budget;
  private mic: StandbyMic | null = null;
  private feed: AudioFeed | null = null;
  private stopSession: (() => void) | null = null;
  private view: StandbyView;
  private openAt = 0;
  private audioSec = 0;
  private muted = false;
  private closeTimer: ReturnType<typeof setTimeout> | undefined;
  private runId = 0;
  private lastLevelAt = 0;

  constructor(private ev: StandbyEvents, private settings: () => StandbySettings) {
    const s = settings();
    this.budget = new Budget(s.capMin * 60);
    this.budget.restore(loadUsage(), Date.now());
    this.gate = new StandbyGate(SENSITIVITY[s.sensitivity], this.budget);
    this.view = { state: 'idle', detections: 0, usedSec: Math.round(this.budget.used(Date.now())), capSec: s.capMin * 60, level: 0, db: -100, floorDb: -100 };
  }

  private set(p: Partial<StandbyView>) {
    this.view = { ...this.view, ...p };
    this.ev.onView(this.view);
  }

  /** Call when a setting changed while standing by. */
  applySettings() {
    const s = this.settings();
    this.gate.vad.cfg = SENSITIVITY[s.sensitivity];
    this.budget.setCap(s.capMin * 60);
    this.set({ capSec: s.capMin * 60 });
  }

  /** The app's own Japanese voice is playing (with no earphones the mic must not hear it). */
  setSpeaking(speaking: boolean) {
    this.muted = speaking && !this.settings().earphone;
  }

  async start() {
    if (this.mic || this.view.state === 'starting') return;
    const id = ++this.runId;
    this.gate = new StandbyGate(SENSITIVITY[this.settings().sensitivity], this.budget);
    this.set({ state: 'starting', error: undefined, level: 0 });
    try {
      const mic = await openStandbyMic((pcm, rms) => this.onChunk(pcm, rms), () => this.fail('マイクが止まりました。画面を閉じたか、他のアプリがマイクを使った可能性があります'));
      if (id !== this.runId) return mic.stop();
      this.mic = mic;
      this.set({ state: 'waiting' });
    } catch (err) {
      if (id === this.runId) this.fail(errorMessage(err));
    }
  }

  stop() {
    this.runId++;
    clearTimeout(this.closeTimer);
    if (this.gate.isOpen) this.gate.stop(Date.now());
    saveUsage(this.budget.snapshot(Date.now()));
    this.endSession('stop');
    this.mic?.stop();
    this.mic = null;
    this.set({ state: 'idle', level: 0 });
  }

  private fail(message: string) {
    if (this.gate.isOpen) this.gate.stop(Date.now());
    this.endSession('error');
    this.mic?.stop();
    this.mic = null;
    this.set({ state: 'error', error: message, level: 0 });
  }

  private onChunk(pcm: Uint8Array, rms: number) {
    const now = Date.now();
    // While the app's own voice plays without earphones: silence goes to the detector, not the room.
    const chunk = this.muted ? new Uint8Array(pcm.length) : pcm;
    const out = this.gate.feed(chunk, now);
    if (out.event?.type === 'open') this.beginSession(now);
    if (this.feed) {
      for (const c of out.send) { this.feed.push(c); this.audioSec += 0.1; }
    }
    if (out.event?.type === 'close') {
      saveUsage(this.budget.snapshot(now));
      const reason = out.event.reason;
      // Let Transcribe return what is still in flight, then finish.
      this.feed?.close();
      this.feed = null;
      const sec = this.audioSec;
      clearTimeout(this.closeTimer);
      this.closeTimer = setTimeout(() => this.endSession(reason, sec), CLOSE_GRACE_MS);
    }
    if (now - this.lastLevelAt > 250) {
      this.lastLevelAt = now;
      const state: StandbyState = out.state === 'capped' ? 'capped' : this.gate.isOpen || this.feed ? 'listening' : 'waiting';
      this.set({ db: Math.round(this.gate.lastDb), floorDb: Math.round(this.gate.vad.floorDb), level: this.muted ? 0 : Math.min(1, rms * 5), usedSec: Math.round(this.budget.used(now)), state: this.view.state === 'error' ? 'error' : state });
    }
  }

  private beginSession(now: number) {
    // A previous detection that is still waiting for its last results is finished first.
    clearTimeout(this.closeTimer);
    this.endSession('silence');
    this.openAt = now;
    this.audioSec = 0;
    const feed = new AudioFeed();
    this.feed = feed;
    this.set({ detections: this.view.detections + 1, state: 'listening' });
    this.ev.onOpen(now);
    startTranscriptionOn(feed, {
      onEvent: (e) => { if (this.feed === feed || this.stopSession) this.ev.onTranscript(e); },
      onEnd: (err) => {
        if (this.feed === feed) {
          // The service dropped the stream while the announcement was still running.
          this.feed = null;
          this.gate.stop(Date.now());
          this.set({ error: err ? errorMessage(err) : undefined });
          this.endSession(err ? 'error' : 'silence');
        }
      },
    }).then(
      (s) => { this.stopSession = s.stop; },
      (err) => {
        if (this.feed === feed) {
          this.feed = null;
          this.gate.stop(Date.now());
          this.set({ error: errorMessage(err) });
          this.endSession('error');
        }
      },
    );
  }

  /** Finishes the detection: stops listening to the stream and reports it once. */
  private endSession(reason: DetectionInfo['reason'], sec = this.audioSec) {
    clearTimeout(this.closeTimer);
    this.feed?.close();
    this.feed = null;
    this.stopSession?.();
    this.stopSession = null;
    if (!this.openAt) return;
    const info: DetectionInfo = { at: this.openAt, audioSec: Math.round(sec * 10) / 10, reason };
    this.openAt = 0;
    this.ev.onClose(info);
  }
}
