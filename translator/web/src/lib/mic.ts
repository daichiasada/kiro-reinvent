/** Microphone → 16 kHz PCM chunks as an async iterable. */
export interface Mic {
  chunks: AsyncIterable<Uint8Array>;
  /** While muted, silence is sent so the Transcribe stream stays open. */
  setMuted(muted: boolean): void;
  stop(): void;
}

/** `onEnded`: the OS took the microphone away (a track ended by itself); the capture is already closed then. */
export async function openMic(onLevel?: (level: number) => void, onEnded?: () => void): Promise<Mic> {
  const media = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
  });

  const ctx = new AudioContext({ sampleRate: 16000 });
  await ctx.audioWorklet.addModule('/pcm-worklet.js');
  const source = ctx.createMediaStreamSource(media);
  const node = new AudioWorkletNode(ctx, 'pcm-capture');
  // Route through a muted gain node so the graph keeps pulling audio
  // without playing the mic back through the speaker.
  const sink = ctx.createGain();
  sink.gain.value = 0;
  source.connect(node).connect(sink).connect(ctx.destination);

  const queue: Uint8Array[] = [];
  let wake: (() => void) | null = null;
  let closed = false;
  let muted = false;

  node.port.onmessage = (e: MessageEvent<{ pcm: ArrayBuffer; rms: number }>) => {
    if (closed) return;
    const bytes = new Uint8Array(e.data.pcm);
    if (muted) bytes.fill(0);
    queue.push(bytes);
    // Drop backlog if the network stalls, to keep latency low.
    if (queue.length > 50) queue.splice(0, queue.length - 50);
    onLevel?.(muted ? 0 : Math.min(1, e.data.rms * 5));
    wake?.();
    wake = null;
  };

  const stop = () => {
    if (closed) return;
    closed = true;
    node.port.onmessage = null;
    media.getTracks().forEach((t) => t.stop());
    void ctx.close();
    onLevel?.(0);
    wake?.();
    wake = null;
  };
  if (onEnded) media.getAudioTracks().forEach((t) => { t.onended = () => { if (!closed) { stop(); onEnded(); } }; });

  return {
    chunks: {
      async *[Symbol.asyncIterator]() {
        while (true) {
          const next = queue.shift();
          if (next) {
            yield next;
            continue;
          }
          if (closed) return;
          await new Promise<void>((r) => (wake = r));
        }
      },
    },
    setMuted: (m) => (muted = m),
    stop,
  };
}
