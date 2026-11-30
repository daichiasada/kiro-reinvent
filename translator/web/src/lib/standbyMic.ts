/**
 * Microphone that stays open and hands every 100 ms chunk (16 kHz, 16-bit PCM, little endian) to a callback.
 * Nothing is queued and nothing leaves the device from here. mic.ts (openMic) is not touched.
 * Auto gain is off on purpose: it would lift the room noise of a quiet moment up to speech level and
 * defeat the detector's level threshold. Noise suppression and echo cancellation stay on.
 */
export interface StandbyMic {
  stop(): void;
}

export async function openStandbyMic(onChunk: (pcm: Uint8Array, rms: number) => void, onEnded?: () => void): Promise<StandbyMic> {
  const media = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: false },
  });
  const ctx = new AudioContext({ sampleRate: 16000 });
  try {
    await ctx.audioWorklet.addModule('/pcm-worklet.js');
  } catch (e) {
    media.getTracks().forEach((t) => t.stop());
    void ctx.close();
    throw e;
  }
  const source = ctx.createMediaStreamSource(media);
  const node = new AudioWorkletNode(ctx, 'pcm-capture');
  const sink = ctx.createGain();
  sink.gain.value = 0;
  source.connect(node).connect(sink).connect(ctx.destination);
  let closed = false;
  node.port.onmessage = (e: MessageEvent<{ pcm: ArrayBuffer; rms: number }>) => {
    if (!closed) onChunk(new Uint8Array(e.data.pcm), e.data.rms);
  };
  const stop = () => {
    if (closed) return;
    closed = true;
    node.port.onmessage = null;
    media.getTracks().forEach((t) => t.stop());
    void ctx.close();
  };
  // The browser or OS took the microphone away (another app, permission change, background restriction).
  media.getAudioTracks().forEach((t) => t.addEventListener('ended', () => { if (!closed) { stop(); onEnded?.(); } }));
  return { stop };
}
