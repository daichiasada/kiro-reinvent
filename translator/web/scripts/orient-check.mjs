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

// contact sheet: tiles, parse, combine
const perm = (a) => same([...a].sort((x, y) => x - y), [0, 90, 180, 270]);
ok(O.PASS_ORDERS.length === 2 && perm(O.tilesFor(0).map((t) => t.turn)) && perm(O.tilesFor(1).map((t) => t.turn)), 'each pass shows all four turns once');
ok(same(O.tilesFor(0).map((t) => t.label), ['A', 'B', 'C', 'D']), 'labels A-D');
for (const t of [0, 90, 180, 270]) ok(O.tilesFor(0).findIndex((x) => x.turn === t) !== O.tilesFor(1).findIndex((x) => x.turn === t), `turn ${t} sits at a different position in the two passes`);
ok(O.parseSheetAnswer('{"upright":"B","reason":"x"}', 0).turn === 90 && O.parseSheetAnswer('{"upright":"b"}', 1).turn === 180, 'label maps to the tile turn per pass, lower case accepted');
ok(O.parseSheetAnswer('```json\n{"upright":"D","reason":" sky on top "}\n```', 0).turn === 270 && O.parseSheetAnswer('```json\n{"upright":"D","reason":" sky on top "}\n```', 0).reason === 'sky on top', 'fenced JSON, reason trimmed');
ok(O.parseSheetAnswer('Sure {"upright":"C"} ok', 0).turn === 180, 'prose around JSON');
ok(O.parseSheetAnswer('{"upright":"A","reason":"' + 'x'.repeat(300) + '"}', 0).reason.length === 120, 'reason cut to 120');
for (const bad of ['{"upright":null}', '{"upright":"E"}', '{"upright":"AB"}', '{"upright":1}', '{"upright":90}', 'no idea', '', '{bad json}', '{"upright":""}']) ok(O.parseSheetAnswer(bad, 0).turn === null, `garbage is null: ${bad}`);
ok(same(O.parseSheetAnswer('{"upright":"B","confidence":0.99}', 0), O.parseSheetAnswer('{"upright":"B"}', 0)), 'self-reported confidence field is ignored');
ok(same(O.combinePasses([90, 90]), { turn: 90, confidence: 0.9 }) && same(O.combinePasses([180, 180]), { turn: 180, confidence: 0.9 }) && same(O.combinePasses([0, 0]), { turn: 0, confidence: 0.9 }), 'agreement => turn with AGREE_CONFIDENCE');
for (const d of [[90, 180], [180, 90], [90, null], [null, 90], [null, null], [0, 270]]) ok(same(O.combinePasses(d), { turn: null, confidence: 0.3 }), `disagreement or null => unsure ${JSON.stringify(d)}`);
ok(O.AGREE_CONFIDENCE === 0.9 && O.DISAGREE_CONFIDENCE === 0.3 && O.MIN_CONFIDENCE === 0.6, 'confidence constants');
ok(O.defaultTurn({ turn: 90, confidence: 0.59 }) === 0 && O.defaultTurn({ turn: 90, confidence: 0.6 }) === 90, 'low confidence is not applied by default');
ok(O.isUnsure({ turn: 90, confidence: 0.5 }) && O.isUnsure({ turn: null, confidence: 1 }) && !O.isUnsure({ turn: 0, confidence: 0.9 }), 'isUnsure');
ok(O.defaultSelected({ turn: 90, confidence: 0.9 }) && O.defaultSelected({ turn: 180, confidence: 0.9 }) && !O.defaultSelected({ turn: 0, confidence: 0.99 }) && !O.defaultSelected({ turn: 90, confidence: 0.5 }) && !O.defaultSelected({ turn: null, confidence: 0.9 }), 'default selection');
{
  const dis = O.combinePasses([90, 180]);
  ok(!O.defaultSelected(dis) && O.isUnsure(dis), 'disagreement is not pre-selected and is unsure');
}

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

// Fake model over the contact sheet: for every true turn k and both passes the upright tile is found, agreed, and applying it restores the grid.
const G2 = [[1, 1, 0], [0, 1, 0], [0, 1, 1], [1, 0, 0]];
for (const grid of [F, G2]) {
  for (const k of [0, 90, 180, 270]) {
    const shownGrid = rotBy(grid, k);
    const answers = [0, 1].map((p) => {
      const tiles = O.tilesFor(p);
      const up = tiles.find((t) => same(viaMatrix(shownGrid, t.turn), grid));
      return O.parseSheetAnswer(JSON.stringify({ upright: up.label }), p).turn;
    });
    const v = O.combinePasses(answers);
    ok(v.turn === (360 - k) % 360 && v.confidence === 0.9, `fake model: true turn ${k} gives ${(360 - k) % 360} at 0.9`);
    ok(same(viaMatrix(shownGrid, v.turn), grid), `applying the verdict restores the grid (true turn ${k})`);
    const step = O.stepFor(v.turn);
    ok(M.addTurn(0, step ?? 0) === v.turn, 'step through addTurn');
  }
}
// A model that always answers "A" (position bias) is never trusted.
for (const k of [0, 90, 180, 270]) {
  const v = O.combinePasses([0, 1].map((p) => O.parseSheetAnswer('{"upright":"A"}', p).turn));
  ok(v.turn === null && v.confidence === 0.3 && O.isUnsure(v) && !O.defaultSelected(v), `always-A model is unsure (true turn ${k})`);
}

// preview == apply
for (const t of [0, 90, 180, 270]) {
  ok(O.previewStep(t) === (O.stepFor(t) ?? 0), `previewStep(${t}) equals stepFor`);
  ok(same(M.turnTransform(200, 100, O.previewStep(t)), M.turnTransform(200, 100, t)), `preview transform equals apply transform (${t})`);
  ok(O.previewStep(t) === 0 ? t === 0 : M.addTurn(0, O.previewStep(t)) === t, `addTurn(0, previewStep(${t})) is ${t}`);
}

// routes, neighbours, self-check
for (const id of ['entry:abc-123', 'cam:x1/y', 'a b#c?d%']) {
  ok(same(O.parseRoute(O.photoHref(id)), { name: 'photo', id }), `route round-trips ${id}`);
}
ok(O.parseRoute('').name === 'list' && O.parseRoute('#/').name === 'list' && O.parseRoute('#/photo/').name === 'list' && O.parseRoute('#/photo/%E0%A4%A').name === 'list', 'other hashes are the list');
ok(same(O.neighbors(['a', 'b', 'c'], 'a'), { prev: undefined, next: 'b', index: 0, total: 3 }) && same(O.neighbors(['a', 'b', 'c'], 'c'), { prev: 'b', next: undefined, index: 2, total: 3 }) && same(O.neighbors(['a', 'b', 'c'], 'b'), { prev: 'a', next: 'c', index: 1, total: 3 }), 'neighbors first/middle/last without wrap');
ok(O.neighbors(['a'], 'zz').index === -1 && O.neighbors(['a'], 'zz').prev === undefined && O.neighbors(['a'], 'zz').next === undefined, 'neighbors of a missing id');
ok(O.expectedFor(180) === 180 && O.expectedFor(90) === 270 && O.expectedFor(270) === 90 && O.expectedFor(0) === 0, 'expectedFor');
ok(same(O.summarizeSelfCheck([{ applied: 180, got: 180 }, { applied: 90, got: 270 }, { applied: 90, got: 90 }, { applied: 270, got: null }]), { total: 4, right: 2, wrong: 1, unsure: 1 }), 'summarizeSelfCheck');
ok(O.SELF_CHECK_MAX === 6 && O.SELF_CHECK_TURNS.length === 6 && O.SELF_CHECK_TURNS.filter((t) => t === 180).length >= 2, 'self-check includes upside-down cases');

// cache
const rec = { rev: 2, turn: 90, confidence: 0.9, passes: [90, 90], reasons: ['a', 'b'] };
ok(O.isFresh(rec, 2) && !O.isFresh(rec, 3) && !O.isFresh(undefined, 0), 'isFresh: same rev reuses, rev change invalidates');
ok(same(Object.keys(O.pruneCache({ a: rec, b: rec }, ['b', 'c'])), ['b']), 'pruneCache drops missing ids');
ok(O.CACHE_KEY === 'orientScanV2', 'cache key is V2');
ok(same(O.readCache('{"a":{"rev":1,"turn":90,"confidence":0.9,"passes":[90,null],"reasons":["x",""]},"b":{"rev":"x"}}'), { a: { rev: 1, turn: 90, confidence: 0.9, passes: [90, null], reasons: ['x', ''] } }) && same(O.readCache('oops'), {}), 'readCache accepts V2 and is defensive');
ok(same(O.readCache('{"a":{"rev":1,"turn":90,"confidence":0.9}}'), {}), 'old V1 shaped record rejected');
ok(same(O.readCache('{"a":{"rev":1,"turn":90,"confidence":0.9,"passes":[45],"reasons":[]},"b":{"rev":1,"turn":90,"confidence":0.9,"passes":[],"reasons":[3]}}'), {}), 'bad passes or reasons rejected');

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
  const cache = { p0: { rev: 1, turn: 0, confidence: 1, passes: [], reasons: [] }, p1: { rev: 0, turn: 0, confidence: 1, passes: [], reasons: [] } };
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
ok(/JSON/.test(O.SHEET_PROMPT) && /A, B, C, D/.test(O.SHEET_PROMPT) && /null/.test(O.SHEET_PROMPT) && /unsure/i.test(O.SHEET_PROMPT) && /upright/.test(O.SHEET_PROMPT), 'sheet prompt: JSON only, labels, null/unsure');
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
ok(/previewStep\(t\)/.test(app) && /rotateJpeg\([^\n]*previewStep/.test(app) && /applyRotations[<(]/.test(app) && /rotateCaptionPhoto/.test(app), 'OrientApp previews with previewStep and applies through applyRotations/rotateCaptionPhoto');
ok(/PASSES/.test(ai) && /turnTransform/.test(ai) && /makeSheet/.test(ai), 'orientAi builds contact sheets with the rotateMath transform');
ok(/toJpeg[^]*from '\.\.\/lib\/image'/.test(ai), 'orientAi uses toJpeg from lib/image');
const css = readFileSync(join(root, 'src/orient/orient.css'), 'utf8');
const docText = readFileSync(join(root, '../PHOTO_ORIENT_TOOL.md'), 'utf8');
ok(/parseRoute\(window\.location\.hash\)/.test(app) && /photoHref\(/.test(app) && /neighbors\(/.test(app), 'OrientApp routes with parseRoute/photoHref/neighbors');
ok(/addEventListener\('hashchange'/.test(app) && /removeEventListener\('hashchange'/.test(app), 'OrientApp listens to hashchange');
ok(/<a [^>]*href=\{photoHref\(i\.id\)\}/.test(app) && /window\.scrollTo/.test(app) && /scrollY\.current = window\.scrollY/.test(app), 'list cards link to the detail page and keep the scroll position');
ok(!/preventDefault/.test(app), 'links are not intercepted, so Back works');
ok(/previewStep\(chosen\)/.test(app), 'detail preview uses previewStep');
for (const id of ['ori-180', 'ori-d-180', 'ori-d-left', 'ori-d-none', 'ori-d-right', 'ori-d-check', 'ori-selfcheck', 'ori-open']) ok(app.includes(`data-testid="${id}"`), `OrientApp keeps ${id}`);
ok(!/Math\.round\(r\.confidence/.test(app) && !/\d+%`/.test(app), 'cards show no percentage');
ok(/askOrientation/.test(app) && /expectedFor/.test(app) && /summarizeSelfCheck/.test(app) && /SELF_CHECK_TURNS/.test(app), 'self-check uses the tested helpers');
ok(/\.ori-detail-grid/.test(css) && /\.ori-big/.test(css) && /\.ori-table/.test(css), 'detail and self-check styles exist');
ok(/orientScanV2/.test(docText) && /#\/photo\//.test(docText) && /精度を試す/.test(docText) && /180/.test(docText) && !/—/.test(docText), 'orient doc covers V2 cache, detail page, self-check, 180 and has no em dash');
for (const [n, t] of [['OrientApp', app], ['orientAi', ai], ['main', main]]) ok(!/console\./.test(t), `${n} has no console output`);
ok(!/<Authenticator/.test(main + app) && /fetchAuthSession/.test(main), 'no Authenticator, session checked first');

if (failures) { console.error(`${failures} orient check(s) failed`); process.exit(1); }
console.log('orient-check OK');
