// THROWAWAY prototype for Issue #34 (not referenced by the app build). Measures language switching against real
// Amazon Transcribe streaming (us-west-2) with the repo's fake-mic clips, fed in real time in 100 ms chunks
// exactly like web/public/pcm-worklet.js. Run: node proto-switch.mjs [runs]
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(new URL('../web/package.json', import.meta.url));
const { TranscribeStreamingClient, StartStreamTranscriptionCommand } = require('@aws-sdk/client-transcribe-streaming');

const client = new TranscribeStreamingClient({ region: 'us-west-2' });
const CH = 3200; // 100 ms of 16 kHz s16le
const pcm = (n) => {
  const b = readFileSync(new URL(`./media/${n}.wav`, import.meta.url));
  let i = 12;
  while (b.toString('ascii', i, i + 4) !== 'data') i += 8 + b.readUInt32LE(i + 4);
  return b.subarray(i + 8);
};
const CLIPS = { en: pcm('en'), ja: pcm('ja') };
const isJa = (r) => /[\u3040-\u30ff\u4e00-\u9fff]/.test(r.text);
const now = () => performance.now();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A fake mic: one 100 ms chunk per 100 ms of wall clock, fanned out to every subscriber's queue. */
class Mic {
  subs = new Set();
  playing = null;
  timer = setInterval(() => {
    let c = Buffer.alloc(CH);
    if (this.playing) {
      const { data, pos } = this.playing;
      data.copy(c, 0, pos, Math.min(pos + CH, data.length));
      this.playing.pos += CH;
      if (this.playing.pos >= data.length) this.playing = null;
    }
    for (const s of this.subs) s.push(c);
  }, 100);
  play(name) { this.playing = { data: CLIPS[name], pos: 0 }; }
  stop() { clearInterval(this.timer); }
}

/** One Transcribe stream fed from a queue the mic fills. Records timings relative to `t0` (the start call). */
class Stream {
  constructor(mic, lang, label) {
    this.mic = mic; this.lang = lang; this.label = label;
    this.q = []; this.wake = null; this.closed = false;
    this.results = []; // {t, text, partial}
    this.connectMs = null; this.endMs = null;
  }
  push(c) { if (this.closed) return; this.q.push(c); this.wake?.(); this.wake = null; }
  async *audio() {
    while (true) {
      const c = this.q.shift();
      if (c) { yield { AudioEvent: { AudioChunk: c } }; continue; }
      if (this.closed) return;
      await new Promise((r) => (this.wake = r));
    }
  }
  async start() {
    this.t0 = now();
    this.mic.subs.add(this); // audio is buffered from this instant, like a shared mic ring buffer
    const cmd = new StartStreamTranscriptionCommand({
      LanguageCode: this.lang, MediaEncoding: 'pcm', MediaSampleRateHertz: 16000, AudioStream: this.audio(),
      ...(this.lang === 'en-US' ? { EnablePartialResultsStabilization: true, PartialResultsStability: 'medium' } : {}),
    });
    const res = await client.send(cmd);
    this.connectMs = now() - this.t0;
    this.done = (async () => {
      try {
        for await (const ev of res.TranscriptResultStream) {
          for (const r of ev.TranscriptEvent?.Transcript?.Results ?? []) {
            const text = r.Alternatives?.[0]?.Transcript?.trim();
            if (text) this.results.push({ t: now() - this.t0, text, partial: !!r.IsPartial });
          }
        }
      } catch (e) { this.err = e; }
      this.endMs = now() - this.t0;
    })();
    return this;
  }
  async stop() {
    const t = now();
    this.mic.subs.delete(this);
    this.closed = true; this.wake?.();
    await this.done;
    this.stopMs = now() - t; // from stop() to the service closing the stream (final flush)
  }
  first(pred = () => true) { return this.results.find((r) => pred(r)); }
}

const stats = (a) => {
  const s = [...a].sort((x, y) => x - y);
  const m = s.reduce((x, y) => x + y, 0) / s.length;
  return { n: s.length, min: Math.round(s[0]), median: Math.round(s[Math.floor(s.length / 2)]), mean: Math.round(m), max: Math.round(s[s.length - 1]) };
};

// (a) Sequential: stop en, start ja on press; stop ja, start en on release.
async function approachA() {
  const mic = new Mic();
  const out = {};
  const en1 = await new Stream(mic, 'en-US').start();
  await sleep(1500);
  // press: stop en, start ja, the user speaks Japanese right at the press
  const tPress = now();
  await en1.stop();
  mic.play('ja');
  const ja = new Stream(mic, 'ja-JP');
  await ja.start();
  out.press_connect_ms = now() - tPress; // press -> ja stream accepted
  out.ja_first_partial_from_press_ms = null;
  while (!ja.first(isJa) && now() - tPress < 15000) await sleep(50);
  const f = ja.first(isJa);
  if (f) out.ja_first_partial_from_press_ms = ja.t0 - tPress + f.t;
  await sleep(6500 - (now() - tPress)); // finish the 5.6 s clip
  // release: stop ja, start en, an English speaker starts right away
  const tRel = now();
  await ja.stop();
  const en2 = new Stream(mic, 'en-US');
  mic.play('en');
  await en2.start();
  out.release_connect_ms = now() - tRel; // release -> en stream accepted (English listening gap, audio buffered meanwhile)
  while (!en2.first() && now() - tRel < 15000) await sleep(50);
  const g = en2.first();
  out.release_to_first_en_partial_ms = g ? en2.t0 - tRel + g.t : null;
  out.en_gap_ms = out.release_connect_ms; // time with no English stream open (press stop to ja connected = same for ja)
  out.ja_text = ja.results.filter((r) => !r.partial).map((r) => r.text).join(' ');
  await sleep(2000);
  await en2.stop();
  mic.stop();
  return out;
}

// (b) Shared mic, fan-out: en-US stream always open; ja-JP opened on press, closed on release.
async function approachB() {
  const mic = new Mic();
  const out = {};
  const en = await new Stream(mic, 'en-US').start();
  await sleep(2500); // silence: nobody speaks until the press
  const tPress = now();
  mic.play('ja'); // the user speaks Japanese from the press (English spoken during a hold is case C)
  const ja = new Stream(mic, 'ja-JP');
  await ja.start();
  out.press_connect_ms = now() - tPress;
  const tJa = now();
  while (!ja.first(isJa) && now() - tPress < 15000) await sleep(50);
  const f = ja.first(isJa);
  out.ja_first_partial_from_press_ms = f ? ja.t0 - tPress + f.t : null;
  await sleep(6500 - (now() - tPress));
  const tRel = now();
  await ja.stop();
  out.ja_stop_flush_ms = ja.stopMs;
  out.ja_text = ja.results.filter((r) => !r.partial).map((r) => r.text).join(' ');
  // zero English gap: the English stream never closed. Speak English right after release and time it.
  mic.play('en');
  const tEn = now();
  while (!en.results.some((r) => r.t > tEn - en.t0) && now() - tEn < 15000) await sleep(50);
  const g = en.results.find((r) => r.t > tEn - en.t0);
  out.release_to_first_en_partial_ms = g ? g.t - (tRel - en.t0) : null;
  // English results while Japanese was spoken during the hold (these are the ones the app drops)
  out.en_results_during_hold = en.results.filter((r) => r.t > tPress - en.t0 && r.t < tRel - en.t0).length;
  out.en_stream_errors = en.err ? String(en.err) : null;
  await sleep(1500);
  await en.stop();
  mic.stop();
  return out;
}

// (c) Same fan-out, but English is spoken DURING the hold: confirms the English stream keeps hearing it.
async function approachBenDuringHold() {
  const mic = new Mic();
  const en = await new Stream(mic, 'en-US').start();
  await sleep(1000);
  const ja = new Stream(mic, 'ja-JP');
  await ja.start();
  const tSpeak = now();
  mic.play('en');
  while (!en.first((r) => r.t > tSpeak - en.t0) && now() - tSpeak < 15000) await sleep(50);
  const g = en.first((r) => r.t > tSpeak - en.t0);
  const out = { en_first_partial_while_ja_open_ms: g ? g.t - (tSpeak - en.t0) : null, concurrent_streams: 2 };
  await ja.stop(); await en.stop(); mic.stop();
  return out;
}

const runs = Number(process.argv[2] ?? 4);
const A = [], B = [], C = [];
for (let i = 0; i < runs; i++) {
  console.error(`run ${i + 1}/${runs}`);
  A.push(await approachA());
  B.push(await approachB());
  C.push(await approachBenDuringHold());
}
console.log(JSON.stringify({ A, B, C }, null, 1));
const col = (arr, k) => arr.map((x) => x[k]).filter((v) => typeof v === 'number');
const sum = {};
for (const k of ['press_connect_ms', 'ja_first_partial_from_press_ms', 'release_connect_ms', 'release_to_first_en_partial_ms']) sum[`A.${k}`] = stats(col(A, k));
for (const k of ['press_connect_ms', 'ja_first_partial_from_press_ms', 'release_to_first_en_partial_ms', 'ja_stop_flush_ms']) sum[`B.${k}`] = stats(col(B, k));
sum['C.en_first_partial_while_ja_open_ms'] = stats(col(C, 'en_first_partial_while_ja_open_ms'));
console.log(JSON.stringify(sum, null, 1));
