// Simultaneous interpretation engine: Transcribe events -> segmenter -> translation -> pacer -> player.
// No DOM or UI use. Network access comes in through `deps`, so it can move server side.
import { normalizeEnglish, toSsml } from './glossary';
import { translatePhrase, type ContextPair, type TranslateResult, type TranslatorDeps } from './llmTranslate';
import { Pacer, type SpeechItem } from './pacer';
import { Segmenter, SPEED_SEG, type Chunk, type SegInput, type SpeedMode } from './segmenter';

export interface PlayerLike {
  enqueue(stream: Promise<ReadableStream<Uint8Array>>): Promise<void>;
  queuedSeconds(): number;
  readonly inFlight: number;
  stop(): void;
}

export interface SegmentMetric {
  chunkId: number;
  /** Time from the phrase being ready to the first Japanese piece. */
  translateMs: number;
  usedFallback: boolean;
  /** Time from the phrase being ready to the first speech request. */
  speakRequestMs?: number;
  /** Lag (ms) at the moment the piece was handed to the player. */
  lagMs?: number;
  rate?: number;
  dropped: number;
}

export interface EngineDeps {
  translator: TranslatorDeps;
  /** Polly (or other) synthesis: SSML in, 16 kHz 16-bit mono PCM stream out. */
  synth(ssml: string, signal: AbortSignal): Promise<ReadableStream<Uint8Array>>;
  player: PlayerLike;
  now?: () => number;
  /** Interval for pause/force timers; set 0 to drive tick() manually (tests). */
  tickMs?: number;
  maxInFlight?: number;
  onSourceText?(en: string, partial: boolean): void;
  /** Japanese text for the screen. revisable=true while the phrase is still being translated. */
  onTranslation?(ja: string, revisable: boolean, chunkId: number, sourceId: string): void;
  onSpeakingChange?(speaking: boolean): void;
  onMetric?(m: SegmentMetric): void;
  onError?(err: unknown): void;
}

export class InterpretEngine {
  private seg = new Segmenter();
  private pacer = new Pacer();
  private ctxPairs: ContextPair[] = [];
  private ac = new AbortController();
  private timer: ReturnType<typeof setInterval> | undefined;
  private muted = false;
  private speed: SpeedMode = 'balanced';
  private stopped = false;
  private chain: Promise<void> = Promise.resolve();
  private itemSeq = 0;
  private now: () => number;
  private metrics = new Map<number, SegmentMetric>();
  private itemChunk = new Map<number, number>();

  constructor(private d: EngineDeps) {
    this.now = d.now ?? (() => Date.now());
    const ms = d.tickMs ?? 100;
    if (ms > 0) this.timer = setInterval(() => this.tick(), ms);
  }

  /** Feed a Transcribe event (lib/transcribe TranscriptEvent is structurally compatible). */
  handleTranscript(e: SegInput & { lang?: string }) {
    if (this.stopped) return;
    const text = normalizeEnglish(e.text);
    this.d.onSourceText?.(text, e.partial);
    const words = e.words?.map((w) => ({ ...w, text: normalizeEnglish(w.text) }));
    this.consume(this.seg.push({ id: e.id, text, partial: e.partial, words }, this.now()));
  }

  /** Resolves when every phrase handed in so far has been translated (or has failed). */
  whenIdle(): Promise<void> {
    return this.chain;
  }

  tick() {
    if (this.stopped) return;
    this.consume(this.seg.tick(this.now()));
    this.pump();
  }

  /** fast: short phrases, Amazon Translate only, no context. balanced (default) / accurate: LLM with context. */
  setSpeed(mode: SpeedMode) {
    this.speed = mode;
    this.seg.setOptions(SPEED_SEG[mode]);
  }

  /** Muted: text still flows to the screen, but nothing is spoken. */
  setMuted(m: boolean) {
    this.muted = m;
    if (m) {
      this.pacer.clear();
      this.d.player.stop();
    }
  }

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.ac.abort();
    this.pacer.clear();
    this.d.player.stop();
  }

  private consume(chunks: Chunk[]) {
    for (const c of chunks) {
      this.chain = this.chain.then(() => this.translateChunk(c)).catch((err) => this.d.onError?.(err));
    }
  }

  private async translateChunk(c: Chunk) {
    if (this.stopped) return;
    const metric: SegmentMetric = { chunkId: c.seq, translateMs: 0, usedFallback: false, dropped: 0 };
    this.metrics.set(c.seq, metric);
    let shown = '';
    let res: TranslateResult;
    try {
      res = await translatePhrase(
        this.speed === 'fast' ? { ...this.d.translator, skipLlm: true } : this.d.translator,
        c.text,
        this.speed === 'fast' ? [] : this.ctxPairs,
        (piece) => {
          shown += piece;
          this.d.onTranslation?.(shown, true, c.seq, c.sourceId);
          if (!this.muted) {
            const id = ++this.itemSeq;
            this.itemChunk.set(id, c.seq);
            this.pacer.push({ id, text: piece, sourceAt: c.emittedAt });
            this.pump();
          }
        },
        this.ac.signal,
      );
    } catch (err) {
      if (!this.stopped) this.d.onError?.(err);
      return;
    }
    metric.translateMs = res.firstPieceMs;
    metric.usedFallback = res.usedFallback;
    this.d.onTranslation?.(res.ja, false, c.seq, c.sourceId);
    this.ctxPairs.push({ en: c.text, ja: res.ja });
    if (this.ctxPairs.length > 2) this.ctxPairs.shift();
  }

  private pump() {
    const max = this.d.maxInFlight ?? 2;
    while (!this.stopped && !this.muted && this.d.player.inFlight < max) {
      const t = this.now();
      const next = this.pacer.next(t, this.d.player.queuedSeconds());
      if (!next) return;
      const cid = this.itemChunk.get(next.item.id);
      const m = cid !== undefined ? this.metrics.get(cid) : undefined;
      if (m) m.dropped += next.dropped.length;
      this.speak(next.item, next.rate, t, m);
    }
  }

  private speak(item: SpeechItem, rate: number, t: number, m?: SegmentMetric) {
    if (m) {
      m.speakRequestMs ??= t - item.sourceAt;
      m.lagMs = t - item.sourceAt + this.d.player.queuedSeconds() * 1000;
      m.rate = rate;
      this.d.onMetric?.(m);
    }
    const stream = this.d.synth(toSsml(item.text, rate), this.ac.signal);
    void this.d.player.enqueue(stream).catch((err) => this.d.onError?.(err));
    stream.catch((err) => this.d.onError?.(err));
  }
}
