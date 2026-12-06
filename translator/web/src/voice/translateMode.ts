// re:Voice translation mode. English around the user -> Japanese voice in the earphones and on the
// screen. The user answers in their own voice: a Japanese reply (headset button or screen button)
// becomes English text with a katakana reading on the screen, and is not spoken by the app.
// Final lines go to the same 会話 history (convSessions) as the main app's 会話 tab.
import { errorMessage } from '../lib/aws';
import { newId } from '../lib/db';
import { appendConvItem, CONV_SILENCE_MS, type ConvItem } from '../lib/history';
import { acquireMic } from '../lib/micLease';
import { startTranscription, type TranscriptionSession } from '../lib/transcribe';
import { translateText } from '../lib/translate';
import { TranslateLog } from '../lib/oplog/translateLog';
import { createAwsInterpreter } from '../sim/adapters';
import type { InterpretEngine } from '../sim/engine';
import type { SpeedMode } from '../sim/segmenter';
import type { PcmPlayer } from '../sim/pcmPlayer';
import { onSpeakingChange, speakAsync } from '../lib/tts';
import { isOwnReplyEcho, isStopTranslate } from './intentRules';
import { listenOnce } from './listen';
import { katakanaReading } from './pronounce';

export interface HeardLine {
  id: string;
  en: string;
  ja: string;
  partial: boolean;
  /** Judged to be the user reading a reply card aloud: shown dimmed, not translated, spoken or saved. */
  echo: boolean;
}

export interface ReplyCard {
  id: string;
  ja: string;
  en: string;
  /** Katakana reading; undefined while loading, '' when it failed. */
  kana?: string;
}

export interface TranslateView {
  active: boolean;
  /**
   * The user wears earphones, so the Japanese voice cannot reach the mic and the English capture stays open
   * while it plays. Off (default): the mic is muted while the app speaks. Persisted in localStorage.
   */
  earphone: boolean;
  /** Speed/accuracy trade-off of the interpreter. */
  speed: SpeedMode;
  /** Listening for the user's Japanese reply (English capture is muted meanwhile). */
  replying: boolean;
  replyPartial: string;
  lines: HeardLine[];
  replies: ReplyCard[];
  error?: string;
}

/** Why the mode ended on its own (the controller tells the user by voice). */
export type StopReason = { kind: 'idle' } | { kind: 'error'; message: string };

const MAX_LINES = 50;
/** Auto-stop after this long without an English sentence or a reply (Transcribe bills per minute). */
export const IDLE_STOP_MS = 10 * 60_000;
/** Reconnect attempts after the English stream ends (1 s, 2 s, 4 s), then the mode stops. */
const MAX_RETRIES = 3;
/** localStorage key of the speed switch ('fast' | 'accurate' | absent for balanced). */
export const SPEED_KEY = 'voiceSpeed';
const readSpeed = (): SpeedMode => {
  try {
    const v = localStorage.getItem(SPEED_KEY);
    return v === 'fast' || v === 'accurate' ? v : 'balanced';
  } catch { return 'balanced'; }
};

/** localStorage key of the earphone switch ('on' | absent). */
export const EARPHONE_KEY = 'voiceEarphone';
// Why a switch and not detection: on Android Chrome navigator.mediaDevices.enumerateDevices() lists
// audiooutput devices only partly (often a single 'default' entry, labels empty without a granted
// permission, and no devicechange for Bluetooth routing changes), so the output route cannot be told apart
// reliably. A wrong guess either echoes the app's own voice into the mic or silences listening, so the
// default is the safe mute-while-speaking and the user says when earphones are in.
const readEarphone = () => {
  try { return localStorage.getItem(EARPHONE_KEY) === 'on'; } catch { return false; }
};

/** How long after a reply card an English sentence that repeats it is treated as the user reading it aloud. */
const ECHO_WINDOW_MS = 90_000;

export class TranslateMode {
  view: TranslateView = { active: false, earphone: readEarphone(), speed: readSpeed(), replying: false, replyPartial: '', lines: [], replies: [] };
  private session?: TranscriptionSession;
  private token = 0;
  private conv?: { id: string; lastAt: number };
  private replyAbort?: AbortController;
  private offSpeaking?: () => void;
  private releaseMic?: () => void;
  private muted = { speaking: false, pcm: false, replying: false };
  private engine?: InterpretEngine;
  private player?: PcmPlayer;
  /** Japanese text of each phrase, by Transcribe result id then phrase number (shown live, saved when final). */
  private phrases = new Map<string, Map<number, string>>();
  private retries = 0;
  private idleTimer?: ReturnType<typeof setTimeout>;
  /** English of the recent reply cards, to drop the user's own voice reading them aloud. */
  private spoken: { en: string; at: number }[] = [];

  /** Operation log for the timeline (logging only, never throws). */
  private oplog = new TranslateLog();

  constructor(
    private onChange: (v: TranslateView) => void,
    private onStopped: (reason?: StopReason) => void,
  ) {}

  private set(p: Partial<TranslateView>) {
    this.view = { ...this.view, ...p };
    this.onChange(this.view);
  }

  private applyMute() {
    // With earphones in, the app's own voice cannot reach the mic: keep listening while it plays.
    this.session?.setMuted(((this.muted.speaking || this.muted.pcm) && !this.view.earphone) || this.muted.replying);
  }

  setEarphone(on: boolean) {
    try {
      if (on) localStorage.setItem(EARPHONE_KEY, 'on');
      else localStorage.removeItem(EARPHONE_KEY);
    } catch { /* storage unavailable: the switch still works for this session */ }
    this.set({ earphone: on });
    this.applyMute();
    this.oplog.settings(this.view.speed, on);
  }

  setSpeed(mode: SpeedMode) {
    try {
      if (mode === 'balanced') localStorage.removeItem(SPEED_KEY);
      else localStorage.setItem(SPEED_KEY, mode);
    } catch { /* storage unavailable: the switch still works for this session */ }
    this.set({ speed: mode });
    this.engine?.setSpeed(mode);
    this.oplog.settings(mode, this.view.earphone);
  }

  private jaOf(id: string) {
    const m = this.phrases.get(id);
    return m ? [...m.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1]).join('') : '';
  }

  private setPhrase(sourceId: string, chunkId: number, ja: string) {
    let m = this.phrases.get(sourceId);
    if (!m) this.phrases.set(sourceId, (m = new Map()));
    m.set(chunkId, ja);
    const i = this.view.lines.findIndex((l) => l.id === sourceId);
    if (i < 0) return;
    const lines = this.view.lines.slice();
    lines[i] = { ...lines[i], ja: this.jaOf(sourceId) };
    this.set({ lines });
  }

  private record(item: ConvItem) {
    if (!this.conv || item.at - this.conv.lastAt > CONV_SILENCE_MS) this.conv = { id: newId(), lastAt: item.at };
    this.conv.lastAt = item.at;
    this.oplog.line(item.lang === 'ja-JP' ? 'reply' : 'heard', this.conv.id);
    appendConvItem(this.conv.id, item).catch((err) => console.warn('history save failed', err));
  }

  private touch() {
    clearTimeout(this.idleTimer);
    const my = this.token;
    this.idleTimer = setTimeout(() => my === this.token && this.view.active && this.stop({ kind: 'idle' }), IDLE_STOP_MS);
  }

  async start(): Promise<void> {
    if (this.view.active) return;
    this.conv = undefined;
    this.retries = 0;
    this.spoken = [];
    this.phrases.clear();
    this.muted.pcm = false;
    const { engine, player } = createAwsInterpreter({
      onTranslation: (ja, _revisable, chunkId, sourceId) => this.setPhrase(sourceId, chunkId, ja),
      onSpeakingChange: (s) => {
        this.muted.pcm = s;
        this.applyMute();
      },
      onError: (err) => console.warn('interpret failed', err),
    });
    this.engine = engine;
    engine.setSpeed(this.view.speed);
    this.player = player;
    // Starts inside the user's gesture chain (mic button / headset button); Chrome keeps the activation.
    void player.resume().catch((err) => console.warn('audio resume failed', err));
    this.set({ active: true, replying: false, replyPartial: '', lines: [], replies: [], error: undefined });
    this.oplog.begin(this.view.speed, this.view.earphone);
    this.releaseMic = acquireMic('voice'); // the 会話 tab's always-on listening yields until stop()
    // Mute the English capture while a spoken answer of the app plays (pronunciation, stop message), unless earphones.
    this.offSpeaking = onSpeakingChange((s) => {
      this.muted.speaking = s;
      this.applyMute();
    });
    try {
      await this.connect();
    } catch (err) {
      this.stop();
      throw err;
    }
    this.touch();
  }

  private isEcho(text: string, partial: boolean) {
    const now = Date.now();
    this.spoken = this.spoken.filter((s) => now - s.at < ECHO_WINDOW_MS);
    return isOwnReplyEcho(text, this.spoken.map((s) => s.en), partial);
  }

  private async connect() {
    const my = ++this.token;
    try {
      const s = await startTranscription({
        mode: 'en-US',
        stability: 'high',
        onEvent: (e) => {
          if (my !== this.token) return;
          this.retries = 0;
          const echo = this.isEcho(e.text, e.partial);
          this.upsert({ id: e.id, en: e.text, ja: '', partial: e.partial, echo });
          if (echo) {
            // The user reading their reply card aloud: shown dimmed (so a wrong guess stays visible),
            // but not translated, spoken or saved as the other person's speech.
            if (!e.partial) this.touch();
            return;
          }
          // Phrase by phrase: the engine translates stable words as they come and speaks each Japanese piece once.
          this.engine?.handleTranscript(e);
          if (!e.partial) {
            this.touch();
            void this.finishLine(e.id, e.text);
          }
        },
        onEnd: (err) => {
          if (my !== this.token) return;
          this.reconnect(err);
        },
      });
      if (my !== this.token) return s.stop();
      this.session = s;
      this.applyMute();
      if (this.view.error) this.set({ error: undefined });
    } catch (err) {
      if (my !== this.token) return;
      throw err;
    }
  }

  /** Network drop, the service closed the stream, or the mic went away: retry, then stop and say so. */
  private reconnect(err: unknown) {
    this.session = undefined;
    if (this.retries >= MAX_RETRIES) return this.stop({ kind: 'error', message: errorMessage(err) });
    const delay = 1000 * 2 ** this.retries;
    this.retries++;
    this.set({ error: errorMessage(err) });
    const my = this.token;
    setTimeout(() => {
      if (my !== this.token || !this.view.active) return;
      this.connect().catch((e) => {
        if (this.view.active) this.reconnect(e);
      });
    }, delay);
  }

  private upsert(line: HeardLine) {
    const i = this.view.lines.findIndex((l) => l.id === line.id);
    const lines = this.view.lines.slice();
    if (i < 0) lines.push(line);
    else lines[i] = { ...lines[i], ...line, ja: line.ja || lines[i].ja };
    this.set({ lines: lines.slice(-MAX_LINES) });
  }

  /** After the last phrase of a result is translated: shows the full Japanese line and saves the pair to history. */
  private async finishLine(id: string, en: string) {
    const my = this.token;
    await this.engine?.whenIdle();
    if (my !== this.token || !this.view.active) return;
    const ja = this.jaOf(id);
    this.phrases.delete(id);
    this.upsert({ id, en, ja: ja || '(翻訳できませんでした)', partial: false, echo: false });
    this.record({ at: Date.now(), lang: 'en-US', original: en, translated: ja });
  }

  /** Listens once for the user's Japanese reply and shows it in English with a katakana reading. */
  async reply(): Promise<void> {
    if (!this.view.active) return;
    if (this.view.replying) {
      this.replyAbort?.abort();
      return;
    }
    this.touch();
    const ac = new AbortController();
    this.replyAbort = ac;
    this.muted.replying = true;
    this.applyMute();
    this.set({ replying: true, replyPartial: '' });
    let ja = '';
    try {
      ja = await listenOnce({ lang: 'ja-JP', timeoutMs: 8000, signal: ac.signal, onPartial: (t) => this.set({ replyPartial: t }) });
    } catch (err) {
      this.set({ error: errorMessage(err) });
    } finally {
      this.muted.replying = false;
      this.applyMute();
      this.set({ replying: false, replyPartial: '' });
    }
    if (!ja || !this.view.active) return;
    if (isStopTranslate(ja)) {
      this.stop();
      void speakAsync('翻訳を止めました。', 'ja-JP');
      return;
    }
    const id = newId();
    let en = '';
    try {
      en = await translateText(ja, 'ja-JP');
    } catch (err) {
      this.set({ error: errorMessage(err) });
      return;
    }
    // From here the user may read this English aloud into the same mic: remember it before showing it.
    this.spoken.push({ en, at: Date.now() });
    this.set({ replies: [...this.view.replies, { id, ja, en }].slice(-MAX_LINES) });
    this.record({ at: Date.now(), lang: 'ja-JP', original: ja, translated: en });
    this.touch();
    const kana = await katakanaReading(en).catch((err) => {
      console.warn('reading failed', err);
      return '';
    });
    this.set({ replies: this.view.replies.map((r) => (r.id === id ? { ...r, kana } : r)) });
  }

  stop(reason?: StopReason) {
    if (!this.view.active) return;
    this.token++;
    clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
    this.replyAbort?.abort();
    this.session?.stop();
    this.session = undefined;
    this.offSpeaking?.();
    this.offSpeaking = undefined;
    this.releaseMic?.();
    this.releaseMic = undefined;
    this.engine?.stop();
    void this.player?.close();
    this.engine = undefined;
    this.player = undefined;
    this.phrases.clear();
    this.muted = { speaking: false, pcm: false, replying: false };
    this.set({ active: false, replying: false, replyPartial: '' });
    this.oplog.end(reason?.kind);
    this.onStopped(reason);
  }
}
