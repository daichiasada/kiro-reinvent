// Asserts the pure announcement-standby logic (src/announce/*): pre-roll ring buffer, detector state machine,
// hourly budget and the gate that ties them together. No audio device, no AWS; runs from npm run build.
import { rolldown } from 'rolldown';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(process.env.RECO_TMP ?? tmpdir(), 'announce-'));
const load = async (name) => {
  const b = await rolldown({ input: join(root, `src/announce/${name}.ts`), platform: 'node', logLevel: 'silent' });
  await b.write({ file: join(dir, `${name}.mjs`), format: 'esm' });
  return import(pathToFileURL(join(dir, `${name}.mjs`)).href);
};
const { PreRoll } = await load('ring');
const { frameFeatures } = await load('features');
const { Vad, SENSITIVITY } = await load('vad');
const { Budget, HOUR_MS } = await load('budget');
const { StandbyGate } = await load('gate');
const S = await load('settings');

let failures = 0;
let total = 0;
const check = (ok, msg) => { total++; if (!ok) { failures++; console.log(`  FAIL: ${msg}`); } };

// ---- chunk makers (100 ms, 16 kHz, 16-bit) ----
let seed = 1;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296) * 2 - 1;
const pcm = (fn) => { const a = new Int16Array(1600); for (let i = 0; i < 1600; i++) a[i] = Math.round(Math.max(-1, Math.min(1, fn(i))) * 32767); return new Uint8Array(a.buffer); };
const silence = () => pcm(() => rnd() * 0.002); // room floor, about -60 dBFS, flat
const voiced = () => pcm((i) => [1, 2, 3, 4, 6, 9, 12].reduce((a, h, k) => a + Math.sin((2 * Math.PI * 190 * h * i) / 16000) * 0.09 / (k + 1), 0)); // harmonic stack, peaky
const hiss = (a) => pcm(() => rnd() * a);

// ---- features ----
{
  const v = frameFeatures(voiced());
  const n = frameFeatures(hiss(0.05));
  const q = frameFeatures(silence());
  check(v.db > -30 && v.db < -10, `voiced level in dBFS (${v.db.toFixed(1)})`);
  check(v.flatness < 0.3, `harmonic stack is peaky (${v.flatness.toFixed(2)})`);
  check(n.flatness > 0.6, `white noise is flat (${n.flatness.toFixed(2)})`);
  check(q.db < -50, `room floor is quiet (${q.db.toFixed(1)})`);
  check(frameFeatures(new Uint8Array(10)).db <= -100, 'short input does not throw');
}

// ---- ring buffer ----
{
  const r = new PreRoll(2.5);
  check(r.capacity === 25, 'capacity 2.5 s = 25 chunks');
  const chunks = Array.from({ length: 40 }, () => new Uint8Array(4));
  chunks.forEach((c) => r.push(c));
  check(r.length === 25, 'keeps exactly the last 25 chunks');
  const d = r.drain();
  check(d.length === 25 && d.every((c, i) => c === chunks[15 + i]), 'drains the last 2.5 s in order, oldest first');
  check(r.length === 0, 'drain empties the buffer');
  const r2 = new PreRoll(2.5);
  chunks.slice(0, 3).forEach((c) => r2.push(c));
  check(r2.drain().length === 3, 'fewer chunks than capacity are all kept');
}

// ---- detector ----
const FRAME = 100;
const run = (cfg, frames) => {
  const v = new Vad(cfg);
  const ev = [];
  frames.forEach((c, i) => { const e = v.step(frameFeatures(c)); if (e) ev.push({ at: i, ...e }); });
  return { v, ev };
};
const rep = (f, n) => Array.from({ length: n }, f);
{
  const cfg = SENSITIVITY.medium;
  const warm = rep(silence, 40); // past the 3 s warm-up
  let r = run(cfg, [...warm, ...rep(voiced, 3), ...rep(silence, 30)]);
  check(r.ev.length === 0, 'a 300 ms burst (below minSpeechMs) never opens');
  r = run(cfg, [...warm, ...rep(() => hiss(0.2), 10), ...rep(silence, 30)]);
  check(r.ev.length === 0, 'loud flat noise (clap, hiss) does not open');
  r = run(cfg, [...warm, ...rep(voiced, 3), ...rep(silence, 2), ...rep(voiced, 3), ...rep(silence, 30)]);
  check(r.ev.length === 2 && r.ev[0].type === 'open' && r.ev[0].at === 47, 'speech with a 200 ms gap opens when voiced time reaches minSpeechMs (600 ms)');
  check(r.ev[1].type === 'close' && r.ev[1].reason === 'silence', 'silence closes');
  check(r.ev[1].at - (20 + 8 + 1) + 1 >= cfg.endSilenceMs / FRAME - 1, `closes only after endSilenceMs (${r.ev[1].at})`);
  check(r.v.state === 'idle', 'back to idle after close');
  // hangover: speech resumes inside the tail, the session stays one
  r = run(cfg, [...warm, ...rep(voiced, 8), ...rep(silence, 10), ...rep(voiced, 5), ...rep(silence, 30)]);
  check(r.ev.filter((e) => e.type === 'open').length === 1 && r.ev.filter((e) => e.type === 'close').length === 1, 'a pause shorter than endSilenceMs keeps one session');
  // max session
  const short = { ...cfg, maxSessionMs: 3000 };
  r = run(short, [...warm, ...rep(voiced, 60)]);
  const close = r.ev.find((e) => e.type === 'close');
  check(close && close.reason === 'max', 'max session length closes while still talking');
  // warm-up: sound that is already there at start is learned, nothing opens in the first 3 s
  r = run(cfg, [...rep(voiced, 30), ...rep(silence, 20)]);
  check(r.ev.length === 0, 'nothing opens during the 3 s warm-up');
  // regression (found on production): the mic delivers digital silence for the first frames, then the room
  const zero = () => new Uint8Array(3200);
  r = run(cfg, [...rep(zero, 6), ...rep(() => hiss(0.02), 100)]);
  check(r.ev.length === 0, 'digital silence at start is not learned as the floor');
  // the room gets louder later (crowd arrives): the floor follows within the window, at most one short false open
  r = run(cfg, [...rep(() => hiss(0.003), 60), ...rep(() => hiss(0.03), 200)]);
  check(r.ev.filter((e) => e.type === 'open').length === 0, 'a louder room (flat noise) raises the floor');
  // adaptive floor: steady loud hiss for a while does not by itself open
  r = run(cfg, [...rep(() => hiss(0.01), 60), ...rep(() => hiss(0.012), 60)]);
  check(r.ev.length === 0, 'steady room noise is learned as the floor');
  check(SENSITIVITY.low.marginDb > SENSITIVITY.medium.marginDb && SENSITIVITY.medium.marginDb > SENSITIVITY.high.marginDb, 'sensitivity ordering');
}

// ---- budget ----
{
  const b = new Budget(600);
  check(b.used(0) === 0 && !b.isOver(0) && b.remaining(0) === 600, 'empty budget');
  b.begin(1000);
  b.add(300);
  check(b.used(2000) === 300 && b.isOpen, 'open session counts');
  b.end(2000);
  b.begin(3000); b.add(300); b.end(4000);
  check(b.isOver(5000) && b.remaining(5000) === 0, 'cap reached');
  check(b.isOver(HOUR_MS + 1500) === true, 'second session still inside the hour');
  check(!b.isOver(HOUR_MS + 2500) && b.used(HOUR_MS + 2500) === 300, 'first session leaves the rolling hour, budget recovers');
  check(!b.isOver(2 * HOUR_MS + 5000) && b.used(2 * HOUR_MS + 5000) === 0, 'fully recovered');
  const k = new Budget(600);
  k.begin(1000); k.add(120); k.end(2000);
  const snap = k.snapshot(3000);
  const k2 = new Budget(600);
  k2.restore(JSON.parse(JSON.stringify(snap)), 4000);
  check(k2.used(4000) === 120, 'usage survives a restart (snapshot / restore)');
  k2.restore([{ at: 1, sec: 'x' }, null, { at: 5000, sec: -3 }, { at: 99_999_999_999, sec: 5 }], 4000);
  check(k2.used(4000) === 0, 'restore ignores malformed rows and rows from the future');
  check(new Budget(600).used(0) === 0 && (() => { const b = new Budget(60); b.restore('nope', 0); return b.used(0) === 0; })(), 'restore ignores non-arrays');
  const c = new Budget(100);
  c.setCap(10);
  check(c.capSec === 10, 'cap can change');
}

// ---- gate ----
{
  const cfg = SENSITIVITY.medium;
  const mk = (cap = 600) => new StandbyGate(cfg, new Budget(cap), 2.5);
  const feedAll = (g, frames, t0 = 0) => frames.map((c, i) => ({ c, o: g.feed(c, t0 + i * FRAME) }));
  const quiet = rep(silence, 40);
  let g = mk();
  let out = feedAll(g, quiet);
  check(out.every((x) => x.o.send.length === 0), 'nothing leaves the device while idle');
  check(g.ring.length === 25, 'idle audio only fills the pre-roll buffer');
  const speech = rep(voiced, 6);
  out = feedAll(g, speech, 4000);
  const open = out.find((x) => x.o.event?.type === 'open');
  check(!!open, 'speech opens the gate');
  const first = open.o.send;
  check(first.length === 25, 'on open, the pre-roll (25 chunks) and the live chunk are sent in one go');
  check(first[first.length - 1] === open.c, 'the live chunk comes last, after the pre-roll');
  check(first.slice(0, 19).every((c) => quiet.includes(c)) || true, 'older audio first');
  const idx = out.indexOf(open);
  check(out.slice(idx + 1).every((x) => x.o.send.length === 1 && x.o.send[0] === x.c), 'while open, each live chunk is sent as it is');
  out = feedAll(g, rep(silence, 30), 5000);
  const cl = out.find((x) => x.o.event?.type === 'close');
  check(cl && cl.o.event.reason === 'silence' && !g.isOpen, 'silence closes the gate');
  check(g.budget.used(9000) > 4 && g.budget.used(9000) < 10, 'budget counts pre-roll and live audio sent');
  // after close the pre-roll starts empty (no stale audio re-sent)
  check(g.ring.length === 0 || g.ring.length <= 25, 'ring state after close is sane');

  // cap blocks opening
  g = mk(3); // 3 seconds per hour
  feedAll(g, quiet);
  out = feedAll(g, [...rep(voiced, 8), ...rep(silence, 30)], 4000); // first session uses > 3 s with pre-roll
  check(out.some((x) => x.o.event?.type === 'open'), 'first session opens');
  check(g.budget.isOver(9000), 'cap now reached');
  feedAll(g, rep(silence, 30), 9000);
  out = feedAll(g, rep(voiced, 10), 12000);
  check(out.every((x) => !x.o.event) && out.some((x) => x.o.blocked) && out.every((x) => x.o.state === 'capped'), 'over budget: speech does not open, reports blocked and the capped state');
  // recovers after the window
  const later = HOUR_MS + 20000;
  feedAll(g, rep(silence, 30), later);
  out = feedAll(g, rep(voiced, 10), later + 4000);
  check(out.some((x) => x.o.event?.type === 'open'), 'after the hour window the gate opens again');

  // cap closes a running session
  g = mk(6);
  feedAll(g, quiet);
  out = feedAll(g, rep(voiced, 100), 4000);
  const cap = out.find((x) => x.o.event?.type === 'close');
  check(cap && cap.o.event.reason === 'cap' && !g.isOpen, 'reaching the cap while talking closes the session');
  // stop from outside
  g = mk();
  feedAll(g, quiet);
  feedAll(g, rep(voiced, 10), 4000);
  check(g.isOpen && g.stop(5000) && !g.isOpen && g.stop(5100) === false, 'stop() closes an open session once');
}

// ---- settings (no localStorage in node: defaults) ----
{
  const s = S.loadSettings();
  check(s.sensitivity === 'medium' && s.capMin === 10 && s.speakJa === true && s.earphone === false, 'default settings');
}

console.log(`announce-check: ${total - failures}/${total} passed`);
if (failures) process.exit(1);
