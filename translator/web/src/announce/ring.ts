/**
 * Pre-roll: keeps the last `seconds` of 16 kHz PCM, in 100 ms chunks, so the first words of an announcement
 * (spoken before the detector was sure) can be sent to Transcribe ahead of the live audio. No DOM.
 */
export const CHUNK_MS = 100;

export class PreRoll {
  private chunks: Uint8Array[] = [];
  readonly capacity: number;
  constructor(seconds: number) {
    this.capacity = Math.max(1, Math.round((seconds * 1000) / CHUNK_MS));
  }
  push(c: Uint8Array) {
    this.chunks.push(c);
    if (this.chunks.length > this.capacity) this.chunks.splice(0, this.chunks.length - this.capacity);
  }
  /** The kept chunks, oldest first, and empties the buffer. */
  drain(): Uint8Array[] {
    const out = this.chunks;
    this.chunks = [];
    return out;
  }
  get length() {
    return this.chunks.length;
  }
  clear() {
    this.chunks = [];
  }
}
