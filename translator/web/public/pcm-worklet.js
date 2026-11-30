// AudioWorklet: converts mic input to 16 kHz, 16-bit little-endian PCM in
// 100 ms chunks (the format Amazon Transcribe streaming expects) and reports
// the RMS level of each chunk for the UI meter.
const TARGET_RATE = 16000;
const CHUNK_SAMPLES = TARGET_RATE / 10; // 100 ms

class PcmCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.out = new Int16Array(CHUNK_SAMPLES);
    this.n = 0;
    this.energy = 0;
    // Box-filter downsampler, so this also works if the browser ignored the
    // requested 16 kHz AudioContext sample rate.
    this.acc = 0;
    this.accCount = 0;
    this.phase = 0;
  }

  emit(sample) {
    const s = Math.max(-1, Math.min(1, sample));
    this.energy += s * s;
    this.out[this.n++] = s < 0 ? s * 0x8000 : s * 0x7fff;
    if (this.n === CHUNK_SAMPLES) {
      const rms = Math.sqrt(this.energy / CHUNK_SAMPLES);
      this.port.postMessage({ pcm: this.out.buffer, rms }, [this.out.buffer]);
      this.out = new Int16Array(CHUNK_SAMPLES);
      this.n = 0;
      this.energy = 0;
    }
  }

  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (!channel) return true;
    for (let i = 0; i < channel.length; i++) {
      this.acc += channel[i];
      this.accCount++;
      this.phase += TARGET_RATE;
      if (this.phase >= sampleRate) {
        this.phase -= sampleRate;
        this.emit(this.acc / this.accCount);
        this.acc = 0;
        this.accCount = 0;
      }
    }
    return true;
  }
}

registerProcessor('pcm-capture', PcmCapture);
