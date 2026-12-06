/**
 * One microphone capture, several readers. Each tap() gets its own queue of every chunk that arrives after it was
 * created, so a Transcribe stream can be opened for a language while audio keeps being buffered for it (Issue #34:
 * en-US always, ja-JP only while the button is held). Pure: no DOM.
 */
export interface Tap {
  chunks: AsyncIterable<Uint8Array>;
  /** Ends the iterable (which closes the stream's WebSocket cleanly) and detaches from the capture. */
  close(): void;
}

export interface Fanout {
  tap(): Tap;
  /** Number of open taps. */
  readonly size: number;
  /** Closes every tap. The source is not stopped here. */
  close(): void;
}

/** A tap keeps at most this many chunks (5 s of 100 ms): the oldest are dropped when the network stalls. */
export const TAP_MAX_CHUNKS = 50;

export function createFanout(source: AsyncIterable<Uint8Array>, maxChunks = TAP_MAX_CHUNKS): Fanout {
  const taps = new Set<{ queue: Uint8Array[]; wake: (() => void) | null; closed: boolean }>();
  let ended = false;

  void (async () => {
    try {
      for await (const chunk of source) {
        for (const t of taps) {
          t.queue.push(chunk);
          if (t.queue.length > maxChunks) t.queue.splice(0, t.queue.length - maxChunks);
          t.wake?.();
          t.wake = null;
        }
      }
    } catch { /* the source failed: readers end */ }
    ended = true;
    for (const t of taps) {
      t.closed = true;
      t.wake?.();
      t.wake = null;
    }
  })();

  return {
    tap() {
      const t = { queue: [] as Uint8Array[], wake: null as (() => void) | null, closed: ended };
      taps.add(t);
      return {
        chunks: {
          async *[Symbol.asyncIterator]() {
            while (true) {
              const next = t.queue.shift();
              if (next) {
                yield next;
                continue;
              }
              if (t.closed) return;
              await new Promise<void>((r) => (t.wake = r));
            }
          },
        },
        close() {
          t.closed = true;
          taps.delete(t);
          t.wake?.();
          t.wake = null;
        },
      };
    },
    get size() {
      return taps.size;
    },
    close() {
      for (const t of [...taps]) {
        t.closed = true;
        t.wake?.();
        t.wake = null;
      }
      taps.clear();
    },
  };
}
