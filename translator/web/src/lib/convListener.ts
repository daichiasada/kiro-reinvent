/**
 * Always-on English listening for the 会話 tab (Issue #34, ENGLISH_ALWAYS_ON_DESIGN.md).
 *
 * One microphone capture is shared by two Transcribe streams through lib/micFanout.ts: en-US runs all the time,
 * ja-JP only while 自分が話す is held. The pure rules (limits, gates, filters, dedupe, backoff) live in lib/alwaysOn.ts.
 * The listener opens the microphone only when start() is called (from a tap) or when the browser already allows it
 * and the user turned the feature on; it closes everything when the tab is left, the page is hidden, another feature
 * (re:Voice) takes the mic, or the guards pause it.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { errorMessage } from './aws';
import {
  backoffMs, canAutoStart, EnglishGate, FinalDeduper, isTrivialText, MAX_RECONNECTS, resolveLimits, STABLE_MS, UsageMeter,
  type Limits, type MicPermission, type ResolvedLimits,
} from './alwaysOn';
import { openMic, type Mic } from './mic';
import { createFanout, type Fanout, type Tap } from './micFanout';
import { isMicBusy, subscribeMicLease } from './micLease';
import { startTranscriptionOn, type TranscriptEvent } from './transcribe';
import { onSpeakingChange, stopSpeaking } from './tts';

export type ListenerState =
  | 'off' // not listening (not started, turned off, or the page is hidden)
  | 'connecting'
  | 'listening'
  | 'reconnecting'
  | 'paused-idle' // no recognised speech for a long time
  | 'paused-limit' // the day's listening time is over the cap: needs a confirmation
  | 'busy' // another feature (re:Voice) has the microphone
  | 'denied'
  | 'error';

export type JaState = 'idle' | 'connecting' | 'live' | 'error';

export interface ListenerHooks {
  /** An English result to show (already filtered and de-duplicated). */
  onEnglish(e: TranscriptEvent): void;
  /** A Japanese result of the held button (passed on unchanged). */
  onJapanese(e: TranscriptEvent): void;
  /** An English result shown earlier must disappear (junk heard while speaking Japanese, echo, duplicate). */
  onRetract(id: string): void;
  onState(state: ListenerState, micOpen: boolean): void;
  onJaState(state: JaState): void;
  onLevel(level: number): void;
  onError(message: string | null): void;
  onNotice(message: string | null): void;
}

const noop = () => undefined;
const NO_HOOKS: ListenerHooks = { onEnglish: noop, onJapanese: noop, onRetract: noop, onState: noop, onJaState: noop, onLevel: noop, onError: noop, onNotice: noop };
const TICK_MS = 5000;
const FREE_DEBOUNCE_MS = 1500;

/** Open mics and streams of this page, for the QA hook (`?qa=1`): the shared capture must stay at one. */
export const listenStats = { mics: 0, streams: 0 };

export async function queryMicPermission(): Promise<MicPermission> {
  try {
    const s = await navigator.permissions?.query({ name: 'microphone' as PermissionName });
    return s ? (s.state as MicPermission) : 'unsupported';
  } catch {
    return 'unsupported';
  }
}

interface Stream {
  tap: Tap;
  session?: { stop(): void };
  openedAt: number;
  retired: boolean;
}

export class ConvListener {
  private hooks: ListenerHooks;
  private state: ListenerState = 'off';
  private mic: Mic | null = null;
  private fan: Fanout | null = null;
  private en: Stream | null = null;
  private ja: Stream | null = null;
  private gen = 0;
  private starting = false;
  private wanted = false;
  private resumeOnVisible = false;
  private failures = 0;
  private lastSpeechAt = 0;
  private lastTick = 0;
  private speaking = false;
  private disposed = false;
  private tickTimer?: ReturnType<typeof setInterval>;
  private refreshTimer?: ReturnType<typeof setTimeout>;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private freeTimer?: ReturnType<typeof setTimeout>;
  private micOpenedAt = 0;
  private beginP: Promise<boolean> | null = null;
  /** The 自分が話す button is down (also while the listener is still starting). */
  private jaWanted = false;
  private holdTimer?: ReturnType<typeof setTimeout>;
  private readonly gate = new EnglishGate();
  private readonly dedupe = new FinalDeduper();
  private readonly usage: UsageMeter;
  /** Open (partial) English results by id: committed as final when their stream ends, so nothing said is lost. */
  private open = new Map<string, TranscriptEvent>();
  private dropped = new Set<string>();
  private offSpeaking: () => void;
  private offLease: () => void;

  constructor(hooks: Partial<ListenerHooks>, private limits: Limits) {
    this.hooks = { ...NO_HOOKS, ...hooks };
    let store: Pick<Storage, 'getItem' | 'setItem'> | null = null;
    try { store = typeof localStorage === 'undefined' ? null : localStorage; } catch { /* no storage */ }
    this.usage = new UsageMeter(store);
    this.offSpeaking = onSpeakingChange((s) => {
      this.speaking = s;
      this.gate.setSpeaking(s, Date.now());
      this.applyMute();
    });
    this.offLease = subscribeMicLease('conv', {
      onBusy: () => this.yieldMic(),
      onFree: () => {
        // a short debounce: a re:Voice page that listens in short bursts would otherwise rebuild the capture each time
        clearTimeout(this.freeTimer);
        this.freeTimer = setTimeout(() => {
          if (this.state === 'busy' && this.wanted) void this.autoStart();
        }, FREE_DEBOUNCE_MS);
      },
    });
    document.addEventListener('visibilitychange', this.onVisibility);
    window.addEventListener('pagehide', this.onPageHide);
  }

  /** The button should use this listener's capture: it is open, or opening, or about to be reopened. Never the old transcriber. */
  get micOpen() {
    return this.routes(this.state);
  }
  private routes(s: ListenerState) {
    return !!this.fan || this.starting || (this.wanted && (s === 'connecting' || s === 'listening' || s === 'reconnecting'));
  }
  get current() {
    return this.state;
  }

  // ---------- public ----------

  /** Starts listening. Call it from a tap (the first time the browser asks for the microphone). Resolves true when listening, or when it was accepted and waits for another feature to release the mic. */
  async start(): Promise<boolean> {
    this.wanted = true;
    this.failures = 0;
    this.usage.overLimit(this.limits.dailyMs, Date.now()); // rolls the day over
    const ok = await this.begin();
    return ok || this.state === 'busy'; // busy: accepted, it starts by itself when the other feature lets go
  }

  /** Starts without a tap, only when the browser already allows the microphone and nobody else uses it. */
  async autoStart(): Promise<void> {
    this.wanted = true;
    if (this.starting || this.mic) return;
    if (document.hidden) {
      this.resumeOnVisible = true; // start when the page is shown again, also from busy
      return;
    }
    if (isMicBusy('conv')) return this.setState('busy');
    const granted = canAutoStart(true, await queryMicPermission());
    if (!granted) return this.setState('off'); // the page shows a start button
    if (this.starting || this.mic || this.disposed || !this.wanted) return;
    if (document.hidden) {
      this.resumeOnVisible = true;
      return;
    }
    if (isMicBusy('conv')) return this.setState('busy');
    await this.begin();
  }

  /** Turns listening off for good (until start()): releases the mic and both sockets. */
  stop() {
    this.wanted = false;
    this.resumeOnVisible = false;
    clearTimeout(this.freeTimer);
    this.teardown();
    this.setError(null);
    this.setState('off');
  }

  /** The user confirmed to go on after the daily cap. */
  confirmLimit() {
    this.usage.acknowledge(Date.now());
    void this.start();
  }

  /** ja-JP stream for the held button. Resolves when the stream accepted the connection. */
  async openJa(): Promise<void> {
    this.jaWanted = true;
    if (!this.fan && this.routes(this.state)) {
      // pressed while the capture is starting or waiting to be reopened: use it as soon as it is there
      if (!this.starting) clearTimeout(this.reconnectTimer);
      const p = this.beginP ?? this.begin();
      await p;
      if (!this.jaWanted) return;
    }
    if (!this.fan) {
      this.jaWanted = false;
      this.setNotice(this.noMicNotice());
      return;
    }
    if (this.ja) return;
    stopSpeaking(); // pressing wins over a reading in progress
    this.gate.holdStart();
    this.applyMute();
    this.lastSpeechAt = Date.now();
    this.setNotice(null);
    const tap = this.fan.tap(); // audio is buffered from the press on, also while the stream connects
    const stream: Stream = { tap, openedAt: 0, retired: false };
    this.ja = stream;
    this.hooks.onJaState('connecting');
    listenStats.streams++;
    try {
      const s = await startTranscriptionOn(tap.chunks, {
        lang: 'ja-JP',
        onEvent: (e) => {
          if (this.disposed) return;
          this.gate.jaEvent(Date.now());
          this.lastSpeechAt = Date.now();
          this.hooks.onJapanese(e);
        },
        onEnd: (err) => {
          if (this.ja !== stream) return;
          this.ja = null;
          tap.close();
          this.endJaBookkeeping();
          this.hooks.onJaState('error');
          this.setError(`日本語の聞き取りが途切れました: ${errorMessage(err)}`);
        },
      });
      if (this.ja !== stream) return s.stop(); // released while connecting: the closed tap ends the stream
      stream.session = s;
      stream.openedAt = Date.now();
      this.hooks.onJaState('live');
      this.holdTimer = setTimeout(() => {
        if (this.ja !== stream) return;
        this.closeJa();
        this.setNotice(`長押しは ${Math.round(this.limits.holdMs / 1000)} 秒までです。もう一度押してください。`);
      }, this.limits.holdMs);
    } catch (err) {
      tap.close();
      if (this.ja !== stream) return;
      this.ja = null;
      this.endJaBookkeeping();
      this.hooks.onJaState('error');
      this.setError(`日本語の聞き取りを始められませんでした: ${errorMessage(err)}`);
    }
  }

  /** Why 自分が話す found no capture to use (shown on the button area instead of failing silently). */
  private noMicNotice() {
    switch (this.state) {
      case 'busy': return '他の機能がマイクを使用中のため、今は話せません。終わってからもう一度押してください。';
      case 'denied': return 'マイクが許可されていません。ブラウザの設定で許可してから、もう一度押してください。';
      case 'paused-limit': return '本日の聞き取り時間の上限に達しています。「聞き取り」をもう一度オンにして続けてください。';
      default: return this.state === 'error' ? 'マイクを開始できませんでした。聞き取りをもう一度オンにしてください。' : 'マイクを開始できませんでした。もう一度押してください。';
    }
  }

  /** Ends the ja-JP stream; its remaining results are still delivered. English listening continues without a gap. */
  closeJa() {
    this.jaWanted = false;
    const s = this.ja;
    if (!s) return;
    this.ja = null;
    s.tap.close();
    s.session?.stop();
    this.endJaBookkeeping();
    this.hooks.onJaState('idle');
  }

  dispose() {
    this.disposed = true;
    this.wanted = false;
    clearTimeout(this.freeTimer);
    this.teardown();
    this.offSpeaking();
    this.offLease();
    document.removeEventListener('visibilitychange', this.onVisibility);
    window.removeEventListener('pagehide', this.onPageHide);
    this.hooks = NO_HOOKS;
  }

  setHooks(h: Partial<ListenerHooks>) {
    if (!this.disposed) this.hooks = { ...NO_HOOKS, ...h };
  }

  // ---------- starting and the English stream ----------

  private begin(): Promise<boolean> {
    if (this.beginP) return this.beginP;
    const p = this.beginInner().finally(() => {
      if (this.beginP === p) this.beginP = null;
    });
    this.beginP = p;
    return p;
  }

  private async beginInner(): Promise<boolean> {
    if (this.starting || this.mic) return !!this.mic;
    if (document.hidden) {
      // never open the microphone of a hidden page: wait for it to become visible
      this.resumeOnVisible = true;
      this.setState('off');
      return false;
    }
    if (isMicBusy('conv')) {
      // a tap does not override another feature that is listening: no second capture
      this.setState('busy');
      return false;
    }
    if (this.usage.overLimit(this.limits.dailyMs, Date.now())) {
      this.setState('paused-limit');
      return false;
    }
    this.starting = true;
    const gen = ++this.gen;
    this.setError(null);
    this.setState(this.failures ? 'reconnecting' : 'connecting');
    let mic: Mic;
    try {
      mic = await openMic((l) => this.hooks.onLevel(l), () => this.onMicEnded(gen));
    } catch (err) {
      if (gen !== this.gen) return false; // torn down meanwhile: a newer start owns `starting`
      this.starting = false;
      const denied = err instanceof DOMException && ['NotAllowedError', 'SecurityError', 'PermissionDeniedError'].includes(err.name);
      this.setError(denied ? 'マイクが許可されていません。ブラウザの設定でこのサイトのマイクを許可してから、もう一度お試しください。' : errorMessage(err));
      this.setState(denied ? 'denied' : 'error');
      return false;
    }
    if (gen === this.gen) this.starting = false;
    if (gen !== this.gen || this.disposed) {
      mic.stop();
      return false;
    }
    listenStats.mics++;
    this.mic = mic;
    this.micOpenedAt = Date.now();
    this.fan = createFanout(mic.chunks);
    this.applyMute();
    const now = Date.now();
    this.lastSpeechAt = now;
    this.lastTick = now;
    this.tickTimer = setInterval(() => this.tick(), TICK_MS);
    await this.openEn(gen);
    return this.state === 'listening';
  }

  private async openEn(gen: number) {
    if (!this.fan || gen !== this.gen) return;
    const tap = this.fan.tap(); // buffers while the stream connects
    const stream: Stream = { tap, openedAt: 0, retired: false };
    listenStats.streams++;
    try {
      const s = await startTranscriptionOn(tap.chunks, {
        lang: 'en-US',
        stability: 'medium',
        onEvent: (e) => this.onEnglish(e),
        onEnd: (err) => this.onEnEnd(stream, gen, err),
      });
      if (gen !== this.gen) {
        tap.close();
        listenStats.streams--;
        return s.stop();
      }
      stream.session = s;
      stream.openedAt = Date.now();
      const old = this.en;
      this.en = stream;
      if (old || this.failures > 0) this.dedupe.markOverlap(Date.now());
      if (old) this.retire(old);
      this.setState('listening');
      clearTimeout(this.refreshTimer);
      this.refreshTimer = setTimeout(() => void this.openEn(this.gen), this.limits.refreshMs);
    } catch (err) {
      tap.close();
      listenStats.streams--;
      if (gen !== this.gen) return;
      this.scheduleReconnect(err, gen);
    }
  }

  private retire(s: Stream) {
    s.retired = true;
    s.tap.close();
    s.session?.stop();
    listenStats.streams--;
  }

  private onEnEnd(stream: Stream, gen: number, err: unknown) {
    if (stream.retired || stream !== this.en || gen !== this.gen) return;
    this.en = null;
    stream.retired = true;
    stream.tap.close();
    listenStats.streams--;
    this.commitOpen();
    this.scheduleReconnect(err, gen, stream.openedAt);
  }

  private scheduleReconnect(err: unknown, gen: number, openedAt = 0) {
    if (openedAt && Date.now() - openedAt > STABLE_MS) this.failures = 0;
    this.failures++;
    if (this.failures > MAX_RECONNECTS) {
      this.teardown();
      this.setError(`聞き取りを止めました: ${errorMessage(err)}`);
      this.setState('error');
      return;
    }
    this.setState('reconnecting');
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => void this.openEn(gen), backoffMs(this.failures - 1, Math.random()));
  }

  /** The OS took the microphone away: start again from the mic, with the same backoff. */
  private onMicEnded(gen: number) {
    if (gen !== this.gen || this.disposed) return;
    const stable = Date.now() - this.micOpenedAt > STABLE_MS;
    this.teardown();
    if (stable) this.failures = 0; // a long healthy capture: this drop is not part of a failure streak
    this.failures++;
    if (this.failures > MAX_RECONNECTS) {
      this.setError('マイクが使えなくなりました。他のアプリがマイクを使っていないか確認してください。');
      this.setState('error');
      return;
    }
    this.setState('reconnecting');
    this.reconnectTimer = setTimeout(() => void this.begin(), backoffMs(this.failures - 1, Math.random()));
  }

  // ---------- results ----------

  private onEnglish(e: TranscriptEvent) {
    if (this.disposed) return;
    const now = Date.now();
    if (this.dropped.has(e.id) || this.gate.shouldDrop(now)) {
      this.dropped.add(e.id);
      if (this.dropped.size > 300) this.dropped.delete(this.dropped.values().next().value as string);
      this.open.delete(e.id);
      if (!this.dedupe.isFinal(e.id)) this.hooks.onRetract(e.id);
      return;
    }
    if (isTrivialText(e.text)) {
      if (!e.partial) {
        this.open.delete(e.id);
        if (!this.dedupe.isFinal(e.id)) this.hooks.onRetract(e.id);
      }
      return;
    }
    if (e.partial) {
      if (this.dedupe.isFinal(e.id)) return;
      this.open.set(e.id, e);
    } else {
      this.open.delete(e.id);
      const verdict = this.dedupe.accept(e.id, e.text, now);
      if (verdict !== 'ok') {
        if (verdict === 'dup-text') this.hooks.onRetract(e.id);
        return;
      }
    }
    this.lastSpeechAt = now;
    this.hooks.onEnglish(e);
  }

  /** The stream ended with sentences still open: treat them as final so they are translated once. */
  private commitOpen() {
    const open = [...this.open.values()];
    this.open.clear();
    if (open.length) this.dedupe.markOverlap(Date.now());
    for (const e of open) this.onEnglish({ ...e, partial: false });
  }

  // ---------- guards and lifecycle ----------

  private tick() {
    const now = Date.now();
    this.usage.add(now - this.lastTick, now);
    this.lastTick = now;
    if (this.usage.overLimit(this.limits.dailyMs, now)) return this.pause('paused-limit');
    if (!this.gate.isHeld() && now - this.lastSpeechAt >= this.limits.idleMs) this.pause('paused-idle');
  }

  private pause(state: 'paused-idle' | 'paused-limit') {
    this.teardown();
    this.setState(state);
  }

  private yieldMic() {
    clearTimeout(this.freeTimer);
    // a pause (idle or daily cap) stays until the user taps: yielding to re:Voice must not turn it into an auto restart
    if (this.state === 'paused-idle' || this.state === 'paused-limit') return;
    // error and denied stay too: a lease cycle must not hide a failure behind one silent retry
    if (this.state === 'error' || this.state === 'denied') return;
    if (this.state === 'off' && !this.wanted) return;
    const running = !!this.mic || this.starting;
    this.teardown();
    if (running || this.wanted) {
      this.setState('busy');
    }
  }

  private onVisibility = () => {
    if (document.hidden) {
      if (this.mic || this.starting || this.state === 'reconnecting') {
        this.resumeOnVisible = true;
        this.teardown();
        this.setState('off');
      } else if (this.wanted && this.state === 'busy') {
        this.resumeOnVisible = true; // freed while hidden: start on return
      }
    } else if (this.resumeOnVisible) {
      this.resumeOnVisible = false;
      if (this.wanted) void this.autoStart();
    }
  };
  private onPageHide = () => {
    if (this.mic || this.starting || this.state === 'reconnecting') {
      this.resumeOnVisible = true;
      this.teardown();
      this.setState('off');
    }
  };

  private applyMute() {
    this.mic?.setMuted(this.speaking && !this.gate.isHeld());
  }

  private endJaBookkeeping() {
    clearTimeout(this.holdTimer);
    this.gate.holdEnd(Date.now());
    listenStats.streams--;
    this.applyMute();
  }

  /** Closes the mic and both streams. The state is set by the caller. */
  private teardown() {
    this.gen++;
    this.starting = false;
    this.beginP = null; // a start in flight is stale now: the next begin() must open its own capture
    clearInterval(this.tickTimer);
    clearTimeout(this.refreshTimer);
    clearTimeout(this.reconnectTimer);
    if (this.mic) {
      const now = Date.now();
      this.usage.add(now - this.lastTick, now);
    }
    this.commitOpen();
    if (this.ja) this.closeJa();
    if (this.en) {
      this.retire(this.en);
      this.en = null;
    }
    this.fan?.close();
    this.fan = null;
    if (this.mic) {
      this.mic.stop();
      this.mic = null;
      listenStats.mics--;
    }
    this.hooks.onLevel(0);
  }

  private setState(s: ListenerState) {
    // A press notice (busy, hold cap) is stale once the listener returns to listening.
    if (s === 'listening' && this.state !== 'listening') this.setNotice(null);
    this.state = s;
    this.hooks.onState(s, this.routes(s));
  }
  private setError(m: string | null) {
    this.hooks.onError(m);
  }
  private setNotice(m: string | null) {
    this.hooks.onNotice(m);
  }
}

// ---------- React ----------

declare global {
  interface Window {
    __convListen?: { state: ListenerState; mics: number; streams: number; limits: ResolvedLimits };
  }
}

/** The held 自分が話す button as seen by usePushToTalk: same shape as the relevant part of useTranscriber. */
export interface JaSource {
  state: 'idle' | 'connecting' | 'live' | 'error';
  mode: 'ja-JP' | null;
  start(m: unknown): Promise<void>;
  stop(): void;
}

export function useAlwaysListen(o: {
  /** Solo layout and the preference is on. */
  enabled: boolean;
  onEnglish(e: TranscriptEvent): void;
  onJapanese(e: TranscriptEvent): void;
  onRetract(id: string): void;
}) {
  const [state, setState] = useState<ListenerState>('off');
  const [micOpen, setMicOpen] = useState(false);
  const [ja, setJa] = useState<JaState>('idle');
  const [level, setLevel] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Counts entries into paused-limit, so the confirmation can open again when a tap hits the cap while already paused.
  const [limitHits, setLimitHits] = useState(0);
  const ref = useRef<ConvListener | null>(null);
  const cb = useRef(o);
  cb.current = o;
  const limits = useMemo(() => resolveLimits(typeof location === 'undefined' ? '' : location.search), []);

  useEffect(() => {
    const l = new ConvListener(
      {
        onEnglish: (e) => cb.current.onEnglish(e),
        onJapanese: (e) => cb.current.onJapanese(e),
        onRetract: (id) => cb.current.onRetract(id),
        onState: (s, open) => { setState(s); setMicOpen(open); if (s === 'paused-limit') setLimitHits((n) => n + 1); },
        onJaState: setJa,
        onLevel: setLevel,
        onError: setError,
        onNotice: setNotice,
      },
      limits,
    );
    ref.current = l;
    if (limits.qa) {
      Object.defineProperty(window, '__convListen', {
        configurable: true,
        get: () => ({ state: l.current, mics: listenStats.mics, streams: listenStats.streams, limits }),
      });
    }
    return () => {
      l.dispose();
      ref.current = null;
      if (limits.qa) delete window.__convListen;
    };
  }, [limits]);

  useEffect(() => {
    const l = ref.current;
    if (!l) return;
    if (o.enabled) void l.autoStart();
    else if (l.current !== 'off') l.stop();
  }, [o.enabled]);

  const start = useCallback(() => ref.current?.start() ?? Promise.resolve(false), []);
  const stop = useCallback(() => ref.current?.stop(), []);
  const confirmLimit = useCallback(() => ref.current?.confirmLimit(), []);

  const jaSource: JaSource = {
    state: ja,
    mode: ja === 'idle' ? null : 'ja-JP',
    start: async () => { await ref.current?.openJa(); },
    stop: () => ref.current?.closeJa(),
  };
  const active = state === 'connecting' || state === 'listening' || state === 'reconnecting';
  return { state, active, micOpen, ja, jaSource, level, error, notice, limitHits, start, stop, confirmLimit };
}
