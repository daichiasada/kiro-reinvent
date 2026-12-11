// Asserts the pure logic of the temporary re:Orient tool (src/orient/orientLogic.ts) and the share-sync hash key (src/lib/shareSync/hashKey.ts).
// Usage: node scripts/orient-check.mjs (runs from npm run build)
import { rolldown } from 'rolldown';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(process.env.RECO_TMP ?? tmpdir(), 'orient-'));
const load = async (src, out) => {
  const b = await rolldown({ input: join(root, src), platform: 'node', logLevel: 'silent' });
  await b.write({ file: join(dir, out), format: 'esm' });
  return import(pathToFileURL(join(dir, out)).href);
};
const O = await load('src/orient/orientLogic.ts', 'orientLogic.mjs');
const H = await load('src/lib/shareSync/hashKey.ts', 'hashKey.mjs');
const M = await load('src/lib/rotateMath.ts', 'rotateMath.mjs');

let failures = 0;
const ok = (c, m) => { if (!c) { failures++; console.error('FAIL', m); } };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// parseVerdict
ok(same(O.parseVerdict('{"rotate_cw":90,"confidence":0.9}'), { turn: 90, confidence: 0.9 }), 'plain JSON');
ok(same(O.parseVerdict('```json\n{"rotate_cw":270,"confidence":0.8}\n```'), { turn: 270, confidence: 0.8 }), 'fenced JSON');
ok(same(O.parseVerdict('Sure! {"rotate_cw":180,"confidence":0.7} hope that helps'), { turn: 180, confidence: 0.7 }), 'prose around JSON');
ok(same(O.parseVerdict('{"rotate_cw":null,"confidence":0.3}'), { turn: null, confidence: 0.3 }), 'null is unsure, confidence kept');
ok(O.parseVerdict('{"rotate_cw":45,"confidence":0.9}').turn === null, '45 rejected');
ok(O.parseVerdict('{"rotate_cw":"90","confidence":0.9}').turn === null, 'string 90 rejected');
ok(O.parseVerdict('{"rotate_cw":-90,"confidence":0.9}').turn === null, 'negative rejected');
ok(O.parseVerdict('{"rotate_cw":360,"confidence":0.9}').turn === null, '360 rejected');
ok(same(O.parseVerdict('{"rotate_cw":90}'), { turn: 90, confidence: 0 }), 'missing confidence is 0');
ok(O.parseVerdict('no idea').turn === null && O.parseVerdict('').turn === null && O.parseVerdict('{bad json}').turn === null, 'garbage is unsure');
ok(O.parseVerdict('{"rotate_cw":90,"confidence":7}').confidence === 1 && O.parseVerdict('{"rotate_cw":90,"confidence":-2}').confidence === 0, 'confidence clamped 0..1');
ok(O.defaultTurn({ turn: 90, confidence: 0.59 }) === 0 && O.defaultTurn({ turn: 90, confidence: 0.6 }) === 90, 'low confidence is not applied by default');
ok(O.isUnsure({ turn: 90, confidence: 0.5 }) && O.isUnsure({ turn: null, confidence: 1 }) && !O.isUnsure({ turn: 0, confidence: 0.9 }), 'isUnsure');
ok(O.defaultSelected({ turn: 90, confidence: 0.9 }) && !O.defaultSelected({ turn: 0, confidence: 0.99 }) && !O.defaultSelected({ turn: 90, confidence: 0.5 }) && !O.defaultSelected({ turn: null, confidence: 0.9 }), 'default selection: AI turn != 0 and confidence >= 0.6');

// stepFor and manual cycling
ok(O.stepFor(90) === 90 && O.stepFor(270) === -90 && O.stepFor(180) === 180 && O.stepFor(0) === null, 'stepFor mapping');
ok(O.turnLeft(0) === 270 && O.turnRight(0) === 90 && O.turnRight(270) === 0 && O.turnLeft(90) === 0 && O.turnRight(180) === 270, 'manual left/right cycling');

// Convention check on a synthetic asymmetric image: rotate_cw = (360 - k) % 360 restores an image that was turned clockwise by k.
const F = [[1, 1, 1], [1, 0, 0], [1, 1, 0], [1, 0, 0], [1, 0, 0]];
const rotCw = (g) => g[0].map((_, x) => g.map((row) => row[x]).reverse()); // plain array rotation by 90 clockwise
const rotBy = (g, deg) => { let r = g; for (let i = 0; i < deg / 90; i++) r = rotCw(r); return r; };
// Same technique as rotate-check.mjs: place each source pixel with turnTransform (corners of its cell mapped, take the min corner).
const viaMatrix = (g, turn) => {
  const h = g.length, w = g[0].length;
  const sz = M.turnedSize(w, h, turn);
  const { tx, ty, angle } = M.turnTransform(w, h, turn);
  const c = Math.round(Math.cos(angle)), s = Math.round(Math.sin(angle));
  const out = Array.from({ length: sz.h }, () => Array(sz.w).fill(-1));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const xs = [x, x + 1], ys = [y, y + 1];
    const px = xs.flatMap((a) => ys.map((b) => tx + a * c - b * s)), py = xs.flatMap((a) => ys.map((b) => ty + a * s + b * c));
    out[Math.min(...py)][Math.min(...px)] = g[y][x];
  }
  return out;
};
ok(same(viaMatrix(F, 90), rotCw(F)), 'rotateMath matrix turns clockwise like the plain rotation');
for (const k of [0, 90, 180, 270]) {
  const shown = rotBy(F, k); // what the photo looks like, turned clockwise by k
  const verdict = (360 - k) % 360; // the answer the prompt asks for
  ok(same(viaMatrix(shown, verdict), F), `verdict ${verdict} restores an image turned by ${k}`);
  const step = O.stepFor(verdict);
  const via = step === null ? 0 : M.addTurn(0, step);
  ok(via === verdict, `stepFor(${verdict}) through addTurn gives ${verdict}`);
}

// cache
const rec = { rev: 2, turn: 90, confidence: 0.9 };
ok(O.isFresh(rec, 2) && !O.isFresh(rec, 3) && !O.isFresh(undefined, 0), 'isFresh: same rev reuses, rev change invalidates');
ok(same(Object.keys(O.pruneCache({ a: rec, b: rec }, ['b', 'c'])), ['b']), 'pruneCache drops missing ids');
ok(same(O.readCache('{"a":{"rev":1,"turn":90,"confidence":0.5},"b":{"rev":"x"}}'), { a: { rev: 1, turn: 90, confidence: 0.5 } }) && same(O.readCache('oops'), {}), 'readCache is defensive');

// runLimited
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mk = (n, rev = 1) => Array.from({ length: n }, (_, i) => ({ id: `p${i}`, rev }));
{
  let cur = 0, peak = 0;
  const seen = [];
  const started = await O.runLimited(mk(12), {}, async (it) => { cur++; peak = Math.max(peak, cur); await sleep(5); seen.push(it.id); cur--; });
  ok(peak <= O.MAX_PARALLEL && peak > 1, `parallel capped at MAX_PARALLEL (peak ${peak})`);
  ok(started === 12 && seen.length === 12, 'all items run');
  ok(O.MAX_PARALLEL === 3 && O.MAX_PER_RUN === 200, 'limits constants');
}
{
  let n = 0;
  await O.runLimited(mk(20), {}, async () => { n++; await sleep(2); }, 3, () => n >= 4);
  ok(n >= 4 && n <= 4 + O.MAX_PARALLEL, `shouldStop stops starting (ran ${n})`);
}
{
  const cache = { p0: { rev: 1, turn: 0, confidence: 1 }, p1: { rev: 0, turn: 0, confidence: 1 } };
  const ran = [];
  await O.runLimited(mk(3), cache, async (it) => { ran.push(it.id); });
  ok(same(ran.sort(), ['p1', 'p2']), 'fresh items skipped, stale rev rerun');
  const ran2 = [];
  const st = await O.runLimited(mk(500), {}, async (it) => { ran2.push(it.id); });
  ok(st === O.MAX_PER_RUN && ran2.length === O.MAX_PER_RUN, 'MAX_PER_RUN respected');
}

// apply loop: rev pin, skip, failure isolation, undo order
{
  const calls = [];
  const revs = { a: 1, b: 2, c: 0, d: 5 };
  const deps = {
    currentRev: async (id) => (id === 'gone' ? undefined : id === 'boom' ? Promise.reject(new Error('x')) : revs[id]),
    rotate: async (id, step) => { calls.push([id, step]); if (id === 'c') throw new Error('rotate failed'); return { id, step }; },
  };
  const r = await O.applyRotations([
    { id: 'a', rev: 1, turn: 90 }, { id: 'b', rev: 1, turn: 180 }, { id: 'c', rev: 0, turn: 270 }, { id: 'd', rev: 5, turn: 0 },
    { id: 'gone', rev: 0, turn: 90 }, { id: 'boom', rev: 0, turn: 90 }, { id: 'a', rev: 1, turn: 270 },
  ], deps);
  ok(same(calls, [['a', 90], ['c', -90], ['a', -90]]), 'rotates only when rev matches the judged rev; turn 0 not rotated');
  ok(same(r.failed, ['b', 'c', 'gone', 'boom']), 'rev mismatch, rotate error, missing and lookup error are failed and do not stop the rest');
  ok(r.done.length === 2, 'done holds the undo of each rotated photo');
  const order = [];
  const kept = await O.undoBatch([1, 2, 3, 4], async (u) => { order.push(u); if (u === 3) return false; if (u === 2) throw new Error('x'); return true; });
  ok(same(order, [4, 3, 2, 1]) && kept === 2, 'undo runs in reverse and counts refused or failed undos');
}

// prompt and retry rules
ok(/JSON/.test(O.ORIENT_PROMPT) && /CLOCKWISE/i.test(O.ORIENT_PROMPT) && /null/.test(O.ORIENT_PROMPT) && /unsure/i.test(O.ORIENT_PROMPT), 'prompt: JSON only, clockwise, null/unsure');
ok(O.isThrottle({ name: 'ThrottlingException' }) && !O.isThrottle({ name: 'ValidationException' }) && !O.isThrottle(null), 'only throttling is retried');
ok(O.MAX_RETRIES === 2 && O.backoffMs(1) > O.backoffMs(0), 'retry limit and growing backoff');

// share-sync hash key
ok(H.photoHashKey('entry:a', 1, 100) !== H.photoHashKey('entry:a', 2, 100), 'key differs when rev differs with same id and size');
ok(H.photoHashKey('entry:a', 1, 100) !== H.photoHashKey('entry:a', 1, 101), 'key differs when size differs');
for (const id of ['entry:abc-123', 'cam:x1', 'plain']) ok(H.keyItemId(H.photoHashKey(id, 12, 3456)) === id, `keyItemId round-trips ${id}`);
ok(H.keyItemId('entry:abc:3456') === 'entry:abc', 'old-format key maps to its id (pruned with the rest)');

// static guards
const app = readFileSync(join(root, 'src/orient/OrientApp.tsx'), 'utf8');
const ai = readFileSync(join(root, 'src/orient/orientAi.ts'), 'utf8');
const main = readFileSync(join(root, 'src/orient/main.tsx'), 'utf8');
ok(/applyRotations/.test(app) && /undoBatch/.test(app), 'OrientApp applies and undoes through the tested helpers');
ok(/rotateCaptionPhoto[^]*from '\.\.\/lib\/captionPhoto'/.test(app) && /undoRotation/.test(app), 'OrientApp uses rotateCaptionPhoto/undoRotation from lib/captionPhoto');
ok(/toJpeg[^]*from '\.\.\/lib\/image'/.test(ai), 'orientAi uses toJpeg from lib/image');
for (const [n, t] of [['OrientApp', app], ['orientAi', ai], ['main', main]]) ok(!/console\./.test(t), `${n} has no console output`);
ok(!/<Authenticator/.test(main + app) && /fetchAuthSession/.test(main), 'no Authenticator, session checked first');

if (failures) { console.error(`${failures} orient check(s) failed`); process.exit(1); }
console.log('orient-check OK');
