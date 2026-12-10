// Asserts the summary batch selector, caps and runner (src/lib/timeline/summaryBatch.ts). Usage: node scripts/summarybatch-check.mjs (runs from npm run build).
import { rolldown } from 'rolldown';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(process.env.RECO_TMP ?? tmpdir(), 'sumbatch-'));
const b = await rolldown({ input: join(root, 'src/lib/timeline/summaryBatch.ts'), platform: 'node', logLevel: 'silent' });
await b.write({ file: join(dir, 't.mjs'), format: 'esm', codeSplitting: false });
const S = await import(pathToFileURL(join(dir, 't.mjs')).href);

let failures = 0;
const eq = (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) { failures++; console.error('FAIL', m, 'got', JSON.stringify(a), 'want', JSON.stringify(b)); } };

const convItem = (id, at, o = {}) => ({ id: `conv:${id}`, kind: 'conv', start: at, refs: [{ type: 'conv', id }], ...o });
const convs = new Map([
  ['a', { id: 'a', items: [{ original: 'こんにちは、会場はどこですか' }] }],
  ['ai', { id: 'ai', title: 'AI のタイトル', items: [{ original: 'hello there' }] }],
  ['user', { id: 'user', title: '手で付けた', items: [{ original: 'hello there' }] }],
  ['blank', { id: 'blank', title: '   ', items: [{ original: 'hello there' }] }],
  ['empty', { id: 'empty', items: [] }],
  ['short', { id: 'short', items: [{ original: 'ok' }] }],
]);
const items = ['a', 'ai', 'user', 'blank', 'empty', 'short', 'gone'].map((id, i) => convItem(id, i));
eq(S.missingConvs(items, convs).map((t) => t.id), ['a', 'blank'], 'convs: only untitled ones with text (a title of any source is never counted)');
eq(S.missingConvs([convItem('a', 1, { hidden: true })], convs), [], 'hidden not counted');
eq(S.missingConvs([convItem('a', 1), convItem('a', 2)], convs).length, 1, 'same conv once');

const capItem = (id, o = {}, data = {}) => ({ id: `op:${id}`, kind: 'captions', start: 1, refs: [], ops: [{ id, kind: 'captions', at: 5, updatedAt: 6, done: true, v: 1, data: { lines: 20, textSaved: true, ...data }, ...o }] });
const caps = [capItem('x'), capItem('has'), capItem('few', {}, { lines: 4 }), capItem('nosave', {}, { textSaved: false }), capItem('open', { done: false })];
const sums = new Map([['op:has', 'overview']]);
eq(S.missingCaps(caps, sums, true).map((t) => t.id), ['x'], 'caps: no summary, 5+ lines, text saved, finished');
eq(S.missingCaps(caps, sums, false), [], 'caps: nothing when saving caption text is off');
eq(S.missingCaps([capItem('five', {}, { lines: 5 })], new Map(), true).length, 1, '5 lines counts');

const many = (kind, n) => Array.from({ length: n }, (_, i) => ({ kind, id: `${kind}${i}`, at: i }));
const p = S.planBatch(many('conv', 25), many('caps', 12));
eq([p.convs.length, p.caps.length, p.convTotal, p.capsTotal], [20, 10, 25, 12], 'caps per tap');
eq(p.convs[0].id, 'conv24', 'newest first');
eq(p.usd, 20 * S.USD_PER_CONV + 10 * S.USD_PER_CAPS, 'cost');
eq(S.planBatch([], []).yen, 0, 'zero cost');

// runner: sequential, failures skipped, cancel keeps completed ones
const order = [];
const ts = many('conv', 5);
let r = await S.runBatch(ts, async (t) => {
  order.push(t.id);
  if (t.id === 'conv1') throw new Error('boom');
  if (t.id === 'conv2') return { status: 'skipped', reason: '短い' };
  return { status: 'made' };
}, { signal: new AbortController().signal, reasonOf: (e) => e.message });
eq([r.made, r.skipped, r.failed, r.done, r.cancelled], [3, 1, 1, 5, false], 'counts');
eq(order, ['conv0', 'conv1', 'conv2', 'conv3', 'conv4'], 'in order');
eq(r.reasons, { boom: 1, 短い: 1 }, 'reasons');
eq(S.resultLine(r), '作成 3 件、スキップ 1 件、失敗 1 件 (boom 1 件、短い 1 件)', 'result line');

const ac = new AbortController();
let calls = 0;
r = await S.runBatch(many('conv', 6), async () => { calls++; if (calls === 3) ac.abort(); return { status: 'made' }; }, { signal: ac.signal, reasonOf: String });
eq([r.made, calls, r.cancelled], [3, 3, true], 'cancel keeps completed, starts no new call');
eq(S.resultLine(r).startsWith('中止しました。'), true, 'cancel line');

// an in-flight call that fails because of the abort is not a failure
const ac2 = new AbortController();
r = await S.runBatch(many('conv', 3), async (t) => { if (t.id === 'conv1') { ac2.abort(); throw new Error('Abort'); } return { status: 'made' }; }, { signal: ac2.signal, reasonOf: String });
eq([r.made, r.failed, r.cancelled], [1, 0, true], 'abort during a call is not a failure');

if (failures) { console.error(`${failures} failure(s)`); process.exit(1); }
console.log('summarybatch-check ok');
