/** A push-fed async iterable of audio chunks: the standby gate pushes, Transcribe pulls. No DOM. */
export class AudioFeed implements AsyncIterable<Uint8Array> {
  private queue: Uint8Array[] = [];
  private wake: (() => void) | null = null;
  private done = false;
  /** Chunks kept while the network is slow (about 20 s); older ones are dropped. */
  constructor(private max = 200) {}
  push(c: Uint8Array) {
    if (this.done) return;
    this.queue.push(c);
    if (this.queue.length > this.max) this.queue.splice(0, this.queue.length - this.max);
    this.wake?.();
    this.wake = null;
  }
  /** Ends the stream after the queued chunks. */
  close() {
    this.done = true;
    this.wake?.();
    this.wake = null;
  }
  async *[Symbol.asyncIterator]() {
    while (true) {
      const next = this.queue.shift();
      if (next) { yield next; continue; }
      if (this.done) return;
      await new Promise<void>((r) => (this.wake = r));
    }
  }
}
