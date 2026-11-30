/**
 * Per-chunk audio features for the detector, from one 100 ms chunk of 16 kHz 16-bit PCM. Pure.
 * The AudioWorklet already delivers 100 ms chunks, so this runs on the main thread (two 1024-point FFTs per
 * chunk, well under 1 ms) and the shared pcm-worklet.js stays unchanged.
 */
export interface Features {
  /** Level in dBFS (about -100 for digital silence, 0 for full scale). */
  db: number;
  /** Share of the energy (100 Hz and up) that lies in the speech band 300-3400 Hz (0..1). */
  speechRatio: number;
  /** Spectral flatness over 16 log-spaced bands (0 = peaky, 1 = flat like white noise). */
  flatness: number;
}

const N = 1024;
const RATE = 16000;
const BIN_HZ = RATE / N;
const LOW_HZ = 100;
const SPEECH_LO = 300;
const SPEECH_HI = 3400;
const BANDS = 16;

let tab: { win: Float64Array; cos: Float64Array; sin: Float64Array; band: Int16Array; width: Float64Array } | undefined;
function tables() {
  if (tab) return tab;
  const win = new Float64Array(N);
  const cos = new Float64Array(N / 2);
  const sin = new Float64Array(N / 2);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1));
  for (let i = 0; i < N / 2; i++) { cos[i] = Math.cos((2 * Math.PI * i) / N); sin[i] = -Math.sin((2 * Math.PI * i) / N); }
  // 16 log-spaced bands between 100 Hz and 8 kHz: band index per bin (-1 = unused).
  const band = new Int16Array(N / 2).fill(-1);
  const lo = Math.log(LOW_HZ);
  const hi = Math.log(RATE / 2);
  for (let k = 0; k < N / 2; k++) {
    const f = k * BIN_HZ;
    if (f >= LOW_HZ) band[k] = Math.min(BANDS - 1, Math.floor(((Math.log(f) - lo) / (hi - lo)) * BANDS));
  }
  const width = new Float64Array(BANDS);
  for (const b of band) if (b >= 0) width[b]++;
  return (tab = { win, cos, sin, band, width });
}

/** In-place radix-2 FFT. */
function fft(re: Float64Array, im: Float64Array, cos: Float64Array, sin: Float64Array) {
  for (let i = 1, j = 0; i < N; i++) {
    let bit = N >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= N; len <<= 1) {
    const half = len >> 1;
    const step = N / len;
    for (let i = 0; i < N; i += len) {
      for (let j = 0; j < half; j++) {
        const wr = cos[j * step];
        const wi = sin[j * step];
        const a = i + j;
        const b = a + half;
        const tr = re[b] * wr - im[b] * wi;
        const ti = re[b] * wi + im[b] * wr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
      }
    }
  }
}

/** Features of little-endian 16-bit mono PCM bytes. */
export function frameFeatures(pcm: Uint8Array): Features {
  const n = pcm.byteLength >> 1;
  if (n < N) return { db: -100, speechRatio: 0, flatness: 1 };
  const view = new DataView(pcm.buffer, pcm.byteOffset, n * 2);
  const { win, cos, sin, band, width } = tables();
  let sum = 0;
  for (let i = 0; i < n; i++) { const x = view.getInt16(i * 2, true) / 32768; sum += x * x; }
  const power = new Float64Array(N / 2);
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  for (const off of [0, n - N]) {
    for (let i = 0; i < N; i++) { re[i] = (view.getInt16((off + i) * 2, true) / 32768) * win[i]; im[i] = 0; }
    fft(re, im, cos, sin);
    for (let k = 0; k < N / 2; k++) power[k] += re[k] * re[k] + im[k] * im[k];
  }
  let total = 0;
  let speech = 0;
  const bandPow = new Float64Array(BANDS);
  for (let k = 0; k < N / 2; k++) {
    if (band[k] < 0) continue;
    const f = k * BIN_HZ;
    total += power[k];
    if (f >= SPEECH_LO && f <= SPEECH_HI) speech += power[k];
    bandPow[band[k]] += power[k];
  }
  let logSum = 0;
  let arith = 0;
  // Per-bin density, so wide high bands do not look louder than narrow low ones.
  bandPow.forEach((p, b) => { const d = p / Math.max(1, width[b]); logSum += Math.log(d + 1e-12); arith += d; });
  arith /= BANDS;
  return {
    db: 20 * Math.log10(Math.sqrt(sum / n) + 1e-5),
    speechRatio: total > 0 ? speech / total : 0,
    flatness: arith > 0 ? Math.exp(logSum / BANDS) / arith : 1,
  };
}
