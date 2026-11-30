// Offline VAD measurement for ANNOUNCE_DESIGN.md. Runs the production gate (web/src/announce) over the
// synthetic clips from make-media.mjs. No network. Usage: node announce-measure.mjs [--json]
import { rolldown } from '../web/node_modules/rolldown/dist/index.mjs';
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'ann-'));
const load = async (n) => {
  const b = await rolldown({ input: join(here, `../web/src/announce/${n}.ts`), platform: 'node', logLevel: 'silent' });
  await b.write({ file: join(dir, `${n}.mjs`), format: 'esm' });
  return import(pathToFileURL(join(dir, `${n}.mjs`)).href);
};
const { StandbyGate } = await load('gate');
const { SENSITIVITY } = await load('vad');
const { Budget } = await load('budget');

const readWav = (n) => { const b = readFileSync(join(here, 'media', n)); return new Int16Array(b.buffer.slice(b.byteOffset + 44, b.byteOffset + b.length)); };
const meta = JSON.parse(readFileSync(join(here, 'media/announce-clip.json'), 'utf8'));
const mixI = (a, ga, b, gb, len) => Int16Array.from({ length: len }, (_, i) => Math.max(-32768, Math.min(32767, Math.round((a[i % a.length] ?? 0) * ga + (b ? (b[i % b.length] ?? 0) * gb : 0)))));

/** Runs the gate over samples; returns opened sessions as [startSec, endSec] and total open seconds. */
function run(samples, sens, capSec = 1e9) {
  const g = new StandbyGate(SENSITIVITY[sens], new Budget(capSec), 3);
  const sessions = [];
  let cur;
  let sent = 0;
  for (let i = 0; i + 1600 <= samples.length; i += 1600) {
    const t = (i / 16000) * 1000;
    const out = g.feed(new Uint8Array(samples.slice(i, i + 1600).buffer), t);
    sent += out.send.length * 0.1;
    if (out.event?.type === 'open') cur = [t / 1000 - out.send.length * 0.1 + 0.1, 0];
    if (out.event?.type === 'close') { cur[1] = t / 1000; sessions.push(cur); cur = undefined; }
  }
  if (cur) { cur[1] = samples.length / 16000; sessions.push(cur); }
  return { sessions, sentSec: sent, totalSec: samples.length / 16000 };
}

const clip = readWav('announce-clip.wav');
const floorOnly = readWav('announce-quiet.wav');
const voice = readWav('announce-voice.wav');
const noise = readWav('announce-noise-long.wav');
const voiceShift = new Int16Array(voice.length + 4 * 16000); voiceShift.set(voice, 4 * 16000); // 4 s of chatter alone first (6 s before the words)
const result = { clip: {}, noise: {}, sweep: [] };
const f = (n) => Math.round(n * 10) / 10;

for (const s of ['low', 'medium', 'high']) {
  const r = run(clip, s);
  result.clip[s] = { sessions: r.sessions.map((x) => x.map(f)), sentSec: f(r.sentSec), annStart: meta.annStartSec, annEnd: f(meta.annStartSec + meta.annSec) };
  // the noise-only clips: 40 s of chatter looped 9x (6 min) so slow drifts show
  const long = new Int16Array(noise.length * 9);
  for (let k = 0; k < 9; k++) long.set(noise, k * noise.length);
  const n = run(long, s);
  result.noise[s] = { minutes: f(n.totalSec / 60), opened: n.sessions.length, sentSec: f(n.sentSec), perHourSec: f((n.sentSec / n.totalSec) * 3600) };
}

// Sweep: chatter level relative to the reference (dB) with the announcement fixed. Shows where it breaks.
for (const gainDb of [-12, -6, 0, 3, 6, 9]) {
  const g = 10 ** (gainDb / 20);
  const row = { chatterDb: gainDb, snrDb: f(20 * Math.log10(meta.annRms / (meta.babbleRms * g))) };
  for (const s of ['low', 'medium', 'high']) {
    const len = 26 * 16000;
    const sig = mixI(voiceShift, 1, noise, g, len);
    const noiseOnly = mixI(noise, g, null, 0, len * 6);
    const a = run(sig, s);
    const hit = a.sessions.some(([st, en]) => st < 6 + meta.annSec + 1 && en > 6 + 1);
    const fp = run(noiseOnly, s);
    row[s] = { detected: hit, noiseOpenSecPerHour: f((fp.sentSec / fp.totalSec) * 3600) };
  }
  result.sweep.push(row);
}

// Harder cases, 6 minutes each, per hour extrapolated: speech near the phone is by nature indistinguishable from an announcement.
const SIX = 360 * 16000;
const bed = (len) => Int16Array.from({ length: len }, (_, i) => noise[i % noise.length]);
const scen = {};
const addLoop = (base, clipI, gain, periodSec, offSec = 3) => {
  const out = Int16Array.from(base);
  for (let at = offSec * 16000; at < out.length; at += periodSec * 16000) for (let i = 0; i < clipI.length && at + i < out.length; i++) out[at + i] = Math.max(-32768, Math.min(32767, out[at + i] + clipI[i] * gain));
  return out;
};
const burst = (base, everySec) => {
  const out = Int16Array.from(base);
  let seed = 7;
  for (let at = 5 * 16000; at < out.length; at += everySec * 16000) for (let i = 0; i < 3200; i++) { seed = (seed * 1664525 + 1013904223) >>> 0; out[at + i] = Math.max(-32768, Math.min(32767, out[at + i] + ((seed / 4294967296) * 2 - 1) * 9000 * (1 - i / 3200))); }
  return out;
};
const annOnly = voice.subarray(2 * 16000, (2 + meta.annSec) * 16000);
scen['neighbour speech at -12 dB re announcement, every 12 s'] = addLoop(bed(SIX), annOnly, 10 ** (-12 / 20), 12);
scen['neighbour speech at -6 dB re announcement, every 12 s'] = addLoop(bed(SIX), annOnly, 10 ** (-6 / 20), 12);
scen['0.2 s loud noise bursts (clap, door), every 7 s'] = burst(bed(SIX), 7);
// sudden onset: 20 s quiet, 20 s chatter, repeated (a door opens onto the hall, a crowd arrives)
scen['sudden chatter onset every 40 s (quiet 20 s / chatter 20 s)'] = Int16Array.from({ length: SIX }, (_, i) => ((i / 16000) % 40 < 20 ? floorOnly[i % floorOnly.length] : noise[i % noise.length]));
scen['quiet room (pink floor only), 6 min'] = Int16Array.from({ length: SIX }, (_, i) => floorOnly[i % floorOnly.length]);
result.harder = {};
for (const [name, sig] of Object.entries(scen)) {
  result.harder[name] = {};
  for (const sn of ['low', 'medium', 'high']) {
    const r = run(sig, sn);
    result.harder[name][sn] = { opened: r.sessions.length, openSecPerHour: f((r.sentSec / r.totalSec) * 3600) };
  }
}
if (process.argv.includes('--json')) writeFileSync(join(here, 'announce-measure.json'), JSON.stringify(result, null, 1));
console.log(JSON.stringify(result, null, 1));
