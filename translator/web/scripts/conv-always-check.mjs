// Asserts the pure logic of the always-on English listening (src/lib/alwaysOn.ts, micFanout.ts, micLease.ts). No AWS calls; runs from npm run build.
import { rolldown } from 'rolldown';
import { mkdtempSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(process.env.RECO_TMP ?? tmpdir(), 'convalways-'));
const load = async (name, file) => {
  const b = await rolldown({ input: join(root, 'src/lib', file), platform: 'node', logLevel: 'silent' });
  await b.write({ file: join(dir, `${name}.mjs`), format: 'esm' });
  return import(pathToFileURL(join(dir, `${name}.mjs`)).href);
};
const A = await load('alwaysOn', 'alwaysOn.ts');
const F = await load('micFanout', 'micFanout.ts');
const L = await load('micLease', 'micLease.ts');

let failures = 0;
let total = 0;
const check = (ok, msg) => { total++; if (!ok) { failures++; console.log(`  FAIL: ${msg}`); } };
const mem = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) }; };
const P = A.PROD_LIMITS;

// ---- production limits are the ones of the design note ----
check(P.idleMs === 30 * 60_000 && P.dailyMs === 10 * 3_600_000 && P.holdMs === 60_000 && P.refreshMs === (3 * 60 + 50) * 60_000, 'production limits: 30 min idle, 10 h a day, 60 s hold, refresh at 3 h 50 min');

// ---- QA hooks only shorten, only with qa=1 ----
{
  const same = (r) => r.idleMs === P.idleMs && r.dailyMs === P.dailyMs && r.holdMs === P.holdMs && r.refreshMs === P.refreshMs;
  check(same(A.resolveLimits('')) && !A.resolveLimits('').qa, 'no query: production limits');
  check(same(A.resolveLimits('?qa_idle=1&qa_cap=1&qa_hold=1')), 'qa_* without qa=1 is ignored');
  check(same(A.resolveLimits('?qa=0&qa_idle=1')), 'qa=0 is ignored');
  const s = A.resolveLimits('?qa=1&qa_idle=5&qa_cap=7&qa_hold=2');
  check(s.qa && s.idleMs === 5000 && s.dailyMs === 7000 && s.holdMs === 2000 && s.refreshMs === P.refreshMs, 'qa=1 shortens idle, cap and hold (seconds)');
  const l = A.resolveLimits('?qa=1&qa_idle=99999999&qa_cap=99999999&qa_hold=99999999');
  check(same(l), 'qa=1 can never lengthen a limit');
  const w = A.resolveLimits('?qa=1&qa_idle=0&qa_cap=-4&qa_hold=abc&qa_hold2=1');
  check(w.idleMs === 1000 && w.dailyMs === 1000 && w.holdMs === P.holdMs, 'values round up to 1 s; non-numbers are ignored');
  check(A.resolveLimits('?qa=1&qa_idle=2.9').idleMs === 2000, 'whole seconds');
}
// static: the hooks are read only in alwaysOn.ts, through Math.min
{
  const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
  const users = walk(join(root, 'src')).filter((f) => /qa_(idle|cap|hold)/.test(readFileSync(f, 'utf8')));
  check(users.length === 1 && users[0].endsWith('alwaysOn.ts'), `qa_* hooks are read in alwaysOn.ts only (found: ${users.map((u) => u.replace(root, '')).join(', ')})`);
  const src = readFileSync(join(root, 'src/lib/alwaysOn.ts'), 'utf8');
  check(/idleMs: idle === null \? prod\.idleMs : Math\.min\(prod\.idleMs, idle\)/.test(src), 'idle goes through Math.min');
  check(/dailyMs: cap === null \? prod\.dailyMs : Math\.min\(prod\.dailyMs, cap\)/.test(src), 'cap goes through Math.min');
  check(/holdMs: hold === null \? prod\.holdMs : Math\.min\(prod\.holdMs, hold\)/.test(src), 'hold goes through Math.min');
}

// ---- backoff ----
{
  const mid = [0, 1, 2, 3, 4, 5, 9].map((n) => A.backoffMs(n, 0.5));
  check(JSON.stringify(mid) === JSON.stringify([1000, 2000, 4000, 8000, 15000, 15000, 15000]), `backoff 1,2,4,8 then 15 s: ${mid}`);
  check(A.backoffMs(2, 0) === 3200 && A.backoffMs(2, 0.999) <= 4800, 'jitter is within +-20%');
  check(A.MAX_RECONNECTS === 5, 'five failures in a row stop the listener');
}

// ---- filler / short finals ----
{
  check(A.isTrivialText('a') && A.isTrivialText(' . ') && A.isTrivialText(''), 'under 2 characters is trivial');
  check(A.isTrivialText('Um.') && A.isTrivialText('Uh') && A.isTrivialText('Hmm...') && A.isTrivialText('mm'), 'um / uh / hmm / mm are trivial');
  check(!A.isTrivialText('Hi') && !A.isTrivialText('OK') && !A.isTrivialText('Where is the keynote?'), 'real sentences are kept');
  check(A.isTrivialText('あ') && !A.isTrivialText('はい'), 'one Japanese character is trivial, two are not');
}

// ---- dedupe ----
{
  const d = new A.FinalDeduper(8000);
  check(d.accept('r1', 'Hello there', 0) === 'ok', 'first final accepted');
  check(d.accept('r1', 'Hello there', 100) === 'dup-id', 'same id is a duplicate (re-sent after a reconnect)');
  check(d.accept('r2', 'hello there!', 1000) === 'ok', 'without a reconnect, the same short sentence twice is kept (a partner says "Yes." twice)');
  d.markOverlap(1500);
  check(d.accept('r2b', 'hello there!', 2000) === 'dup-text', 'right after a reconnect the same sentence under a new id is a replay');
  check(d.accept('r3', 'Hello there', 11000) === 'ok', 'the same sentence later is new');
  check(d.accept('r3b', 'Hello there', 11100) === 'ok', 'overlap window over (8 s after the reconnect): repeats are kept');
  check(d.accept('r4', 'Something else', 11200) === 'ok', 'different text accepted');
  check(d.isFinal('r1') && !d.isFinal('r2b'), 'isFinal knows accepted ids only');
}

// ---- when English is dropped ----
{
  const g = new A.EnglishGate(600, 800);
  check(!g.shouldDrop(0), 'idle: English is kept');
  g.holdStart();
  check(!g.shouldDrop(100), 'holding, no Japanese result yet: English is kept (the partner may speak)');
  g.jaEvent(1000);
  check(g.shouldDrop(1200), 'holding after the first Japanese result: English is dropped');
  g.holdEnd(3000);
  check(g.shouldDrop(3500), 'within 600 ms after the release: dropped');
  check(!g.shouldDrop(3700), 'after the grace: English is kept again');
  g.holdStart();
  check(!g.shouldDrop(4000), 'a new hold starts with English kept');
  g.holdEnd(4500);
  check(!g.shouldDrop(4600), 'a hold without any Japanese result drops nothing');
  g.setSpeaking(true, 5000);
  check(g.shouldDrop(5100), 'own TTS playing: dropped');
  g.setSpeaking(false, 6000);
  check(g.shouldDrop(6700), 'within 800 ms after the TTS: dropped');
  check(!g.shouldDrop(6900), 'after the tail: kept');
  check(g.isHeld() === false, 'not held after holdEnd');
}

// ---- daily usage ----
{
  const st = mem();
  const t0 = new Date(2026, 11, 7, 10, 0, 0).getTime();
  const m = new A.UsageMeter(st, t0);
  m.add(9 * 3_600_000, t0);
  check(!m.overLimit(P.dailyMs, t0), '9 h is under the 10 h cap');
  m.add(3_600_000, t0);
  check(m.overLimit(P.dailyMs, t0), '10 h reaches the cap');
  m.acknowledge(t0);
  check(!m.overLimit(P.dailyMs, t0), 'after the confirmation listening goes on');
  m.add(10 * 3_600_000, t0);
  check(m.overLimit(P.dailyMs, t0), 'another full cap later it asks again');
  check(new A.UsageMeter(st, t0).total(t0) === 20 * 3_600_000, 'persisted in storage');
  check(new A.UsageMeter(st, t0 + 24 * 3_600_000).total(t0 + 24 * 3_600_000) === 0, 'a new day starts at zero');
  st.setItem(A.USAGE_KEY, '{broken');
  check(new A.UsageMeter(st, t0).total(t0) === 0, 'broken storage: zero');
  check(new A.UsageMeter(null, t0).total(t0) === 0, 'no storage: zero');
  const q = new A.UsageMeter(mem(), t0);
  q.add(2000, t0);
  check(q.overLimit(1000, t0), 'a QA cap of 1 s is reached after 2 s');
}

// ---- start policy ----
{
  check(A.canAutoStart(true, 'granted'), 'on + granted: automatic start');
  check(!A.canAutoStart(true, 'prompt') && !A.canAutoStart(true, 'denied') && !A.canAutoStart(true, 'unsupported'), 'prompt / denied / unsupported: never automatic');
  check(!A.canAutoStart(false, 'granted'), 'preference off: never automatic');
}

// ---- fan-out ----
{
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let push, endSrc;
  const queue = [];
  let wake;
  const source = { async *[Symbol.asyncIterator]() { while (true) { const n = queue.shift(); if (n) { yield n; continue; } if (endSrc) return; await new Promise((r) => (wake = r)); } } };
  push = (b) => { queue.push(Uint8Array.of(b)); wake?.(); };
  const stop = () => { endSrc = true; wake?.(); };
  const f = F.createFanout(source, 3);
  const a = f.tap();
  push(1); push(2);
  await sleep(10);
  const b = f.tap(); // joins later: sees only newer chunks
  push(3);
  await sleep(10);
  const read = async (tap, n) => { const out = []; for await (const c of tap.chunks) { out.push(c[0]); if (out.length >= n) break; } return out; };
  check(f.size === 2, 'two taps');
  check(JSON.stringify(await read(a, 3)) === '[1,2,3]', 'first tap gets every chunk');
  check(JSON.stringify(await read(b, 1)) === '[3]', 'a tap created later gets chunks from then on only');
  push(4); push(5); push(6); push(7); // a is not read: the queue keeps the newest 3
  await sleep(10);
  check(JSON.stringify(await read(a, 3)) === '[5,6,7]', 'a stalled tap drops its oldest chunks');
  b.close();
  check(f.size === 1, 'closing a tap detaches it');
  let ended = false;
  const reading = (async () => { for await (const _ of a.chunks) { /* drain */ } ended = true; })();
  a.close();
  await Promise.race([reading, sleep(200)]);
  check(ended, 'closing a tap ends its iterable');
  const c = f.tap();
  stop();
  await sleep(10);
  let cEnded = false;
  await Promise.race([(async () => { for await (const _ of c.chunks) { /* drain */ } cEnded = true; })(), sleep(200)]);
  check(cEnded, 'when the microphone ends, every tap ends');
  check(f.tap() && true, 'tap after the end does not throw');
}

// ---- mic lease ----
{
  const mk = () => {
    const peers = new Set();
    return () => { const ch = { onmessage: null, postMessage(m) { for (const p of peers) if (p !== ch) p.onmessage?.({ data: m }); } }; peers.add(ch); return ch; };
  };
  const make = mk();
  const conv = L.createMicLease(make());
  const voice = L.createMicLease(make());
  const log = [];
  conv.subscribe('conv', { onBusy: () => log.push('busy'), onFree: () => log.push('free') });
  const release = voice.acquire('voice');
  check(log.join() === 'busy', 'another page takes the mic: the listener is told');
  check(conv.isBusy('conv') && !voice.isBusy('voice'), 'busy for the listener, not for the holder');
  release(); release();
  check(log.join() === 'busy,free', 'released: the listener is told once');
  const r1 = voice.acquire('voice');
  const r2 = voice.acquire('voice');
  r1();
  check(log.join() === 'busy,free,busy', 'two leases: still busy after one release');
  r2();
  check(log.join() === 'busy,free,busy,free', 'free after the last lease');
  // stale claims: a page killed without a release stops pinning the listener after the TTL
  {
    let t = 0;
    const peers = new Set();
    const mkc = () => { const ch = { onmessage: null, postMessage(m) { for (const p of peers) if (p !== ch) p.onmessage?.({ data: m }); } }; peers.add(ch); return ch; };
    const conv2 = L.createMicLease(mkc(), { now: () => t });
    const voice2 = L.createMicLease(mkc(), { now: () => t });
    const ev = [];
    conv2.subscribe('conv', { onBusy: () => ev.push('busy'), onFree: () => ev.push('free') });
    voice2.acquire('voice'); // never released: the page died
    check(ev.join() === 'busy' && conv2.isBusy('conv'), 'claim: busy');
    t = L.LEASE_TTL_MS - 1;
    conv2.sweep();
    check(conv2.isBusy('conv') && ev.join() === 'busy', 'inside the TTL the claim still counts');
    voice2.beat(); // heartbeat of a live holder
    t = L.LEASE_TTL_MS + 100;
    conv2.sweep();
    check(conv2.isBusy('conv') && ev.join() === 'busy', 'a heartbeat renews the claim');
    t = 2 * L.LEASE_TTL_MS + 200;
    check(!conv2.isBusy('conv'), 'isBusy ignores an expired claim');
    conv2.sweep();
    check(ev.join() === 'busy,free', 'sweep tells the listener the stale lease is gone');
    check(L.HEARTBEAT_MS * 2 < L.LEASE_TTL_MS, 'the TTL covers at least two missed heartbeats');
    // a hidden holder declares a long TTL: its throttled heartbeat (once a minute or less) must not expire the claim
    {
      let t3 = 0; let hidden = true;
      const peers3 = new Set();
      const mk3 = () => { const ch = { onmessage: null, postMessage(m) { for (const p of peers3) if (p !== ch) p.onmessage?.({ data: m }); } }; peers3.add(ch); return ch; };
      const c3 = L.createMicLease(mk3(), { now: () => t3 });
      const v3 = L.createMicLease(mk3(), { now: () => t3, claimTtl: () => (hidden ? L.HIDDEN_TTL_MS : undefined) });
      const ev3 = [];
      c3.subscribe('conv', { onBusy: () => ev3.push('busy'), onFree: () => ev3.push('free') });
      const rel = v3.acquire('voice');
      t3 = 60000 + 5000; // one throttled beat per minute, a little late
      check(c3.isBusy('conv'), 'a hidden holder keeps its claim past the visible TTL');
      v3.beat();
      t3 += 60000;
      c3.sweep();
      check(c3.isBusy('conv') && ev3.join() === 'busy', 'throttled beats once a minute never flip the listener to free');
      check(L.HIDDEN_TTL_MS > 2 * 60000, 'hidden TTL covers two throttled minutes');
      rel();
      check(!c3.isBusy('conv') && ev3.join() === 'busy,free', 'an explicit release frees at once, whatever the TTL');
      // a visible holder is back to the short TTL
      hidden = false;
      const rel2 = v3.acquire('voice');
      t3 += L.LEASE_TTL_MS + 100;
      check(!c3.isBusy('conv'), 'a visible holder uses the short TTL');
      rel2();
    }
    // timers start with the first lease and stop with the last
    const started = []; const stopped = [];
    const tm = { every(fn, ms) { const id = started.length; started.push(ms); return () => stopped.push(id); } };
    const lt = L.createMicLease(null, { timers: tm });
    const r1 = lt.acquire('voice');
    const r2 = lt.acquire('voice');
    check(started.length === 1, 'one heartbeat timer for several leases');
    r1();
    check(stopped.length === 0, 'timer stays while a lease is held');
    r2();
    check(stopped.length === 1, 'timer stops with the last lease');
  }
  const same = L.createMicLease(null);
  const got = [];
  same.subscribe('conv', { onBusy: () => got.push('busy'), onFree: () => got.push('free') });
  const rl = same.acquire('conv');
  rl();
  check(got.length === 0, 'a listener does not yield to its own lease');
  const solo = L.createMicLease(null);
  const g2 = [];
  solo.subscribe('conv', { onBusy: () => g2.push('busy'), onFree: () => g2.push('free') });
  solo.acquire('voice')();
  check(g2.join() === 'busy,free', 'works within one page without a channel');
}

console.log(`conv-always-check: ${total - failures}/${total} passed`);
process.exit(failures ? 1 : 0); // open fan-out readers of the test would keep the process alive
