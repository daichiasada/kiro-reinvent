// Gapless playback of 16 kHz 16-bit mono PCM streams with Web Audio. The only browser
// dependency in the engine is the AudioContext (injectable for tests).

export const PCM_RATE = 16000;
const FADE_S = 0.006;

export interface PcmPlayerOptions {
  createContext?: () => AudioContext;
  onSpeakingChange?: (speaking: boolean) => void;
  /** Called with the AudioContext time (seconds) when the first sample of a phrase is scheduled to start. */
  onPhraseStart?: (phraseId: number, delayMs: number) => void;
}

export class PcmPlayer {
  private ctx?: AudioContext;
  private nextTime = 0;
  private active = new Set<AudioBufferSourceNode>();
  private chain: Promise<void> = Promise.resolve();
  private generation = 0;
  private pendingPhrases = 0;
  private speaking = false;
  private phraseSeq = 0;
  private readers = new Set<ReadableStreamDefaultReader<Uint8Array>>();

  constructor(private o: PcmPlayerOptions = {}) {}

  private context(): AudioContext {
    return (this.ctx ??= this.o.createContext ? this.o.createContext() : new AudioContext({ latencyHint: 'interactive' }));
  }

  /** Must be called from a user gesture at least once (autoplay policy), and again after interruptions. */
  async resume() {
    const c = this.context();
    if (c.state !== 'running') await c.resume();
  }

  /** Seconds of audio scheduled but not yet played, plus phrases waiting to be scheduled. */
  queuedSeconds(): number {
    if (!this.ctx) return 0;
    return Math.max(0, this.nextTime - this.ctx.currentTime);
  }

  /** Number of phrases not fully scheduled yet (fetching or reading). */
  get inFlight() {
    return this.pendingPhrases;
  }

  get isSpeaking() {
    return this.speaking;
  }

  /**
   * Queues one phrase. The stream is requested immediately by the caller (so the network
   * round trip overlaps with the previous phrase) but samples are scheduled strictly in order.
   */
  enqueue(stream: Promise<ReadableStream<Uint8Array>>): Promise<void> {
    const gen = this.generation;
    this.pendingPhrases++;
    const id = ++this.phraseSeq;
    const run = this.chain.then(() => this.play(stream, gen, id)).catch(() => undefined);
    this.chain = run.then(() => { this.pendingPhrases--; });
    return run;
  }

  private setSpeaking(s: boolean) {
    if (s !== this.speaking) {
      this.speaking = s;
      this.o.onSpeakingChange?.(s);
    }
  }

  private async play(streamP: Promise<ReadableStream<Uint8Array>>, gen: number, id: number) {
    const stream = await streamP;
    if (gen !== this.generation) { void stream.cancel().catch(() => undefined); return; }
    const ctx = this.context();
    const reader = stream.getReader();
    this.readers.add(reader);
    const gain = ctx.createGain();
    gain.connect(ctx.destination);
    let carry: Uint8Array | null = null;
    let start = -1;
    let end = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (gen !== this.generation) return;
        if (done) break;
        if (!value?.length) continue;
        let bytes = value;
        if (carry) {
          const m = new Uint8Array(carry.length + bytes.length);
          m.set(carry);
          m.set(bytes, carry.length);
          bytes = m;
          carry = null;
        }
        if (bytes.length % 2) {
          carry = bytes.slice(bytes.length - 1);
          bytes = bytes.subarray(0, bytes.length - 1);
        }
        if (!bytes.length) continue;
        const n = bytes.length / 2;
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
        const buf = ctx.createBuffer(1, n, PCM_RATE);
        const ch = buf.getChannelData(0);
        for (let i = 0; i < n; i++) ch[i] = view.getInt16(i * 2, true) / 32768;
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.connect(gain);
        const at = Math.max(this.nextTime, ctx.currentTime + 0.03);
        if (start < 0) {
          start = at;
          gain.gain.setValueAtTime(0, at);
          gain.gain.linearRampToValueAtTime(1, at + FADE_S);
          this.o.onPhraseStart?.(id, Math.max(0, (at - ctx.currentTime) * 1000));
        }
        src.start(at);
        this.active.add(src);
        this.setSpeaking(true);
        src.onended = () => {
          this.active.delete(src);
          if (!this.active.size) this.setSpeaking(false);
        };
        end = at + n / PCM_RATE;
        this.nextTime = end;
      }
      if (start >= 0) {
        gain.gain.setValueAtTime(1, Math.max(start + FADE_S, end - FADE_S));
        gain.gain.linearRampToValueAtTime(0, end);
      }
    } finally {
      this.readers.delete(reader);
    }
  }

  /** Stops everything now and discards phrases that are still being fetched. */
  stop() {
    this.generation++;
    for (const r of this.readers) void r.cancel().catch(() => undefined);
    this.readers.clear();
    for (const s of this.active) {
      try { s.stop(); } catch { /* already ended */ }
    }
    this.active.clear();
    this.nextTime = 0;
    this.setSpeaking(false);
  }

  async close() {
    this.stop();
    await this.ctx?.close().catch(() => undefined);
    this.ctx = undefined;
  }
}
