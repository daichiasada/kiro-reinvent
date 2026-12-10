// Asserts the data layer of the ReadOnly viewer (src/ref/data.ts): header use (passcode first, then the session token), error
// mapping, no passcode in any URL, nesting, search and filters. Usage: node scripts/ref-viewer-check.mjs (runs from npm run build).
import { rolldown } from 'rolldown';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(process.env.RECO_TMP ?? tmpdir(), 'refview-'));
const entry = join(dir, 'entry.ts');
writeFileSync(entry, `export * from '${join(root, 'src/ref/data.ts')}';`);
const b = await rolldown({ input: entry, platform: 'node', logLevel: 'silent' });
await b.write({ file: join(dir, 's.mjs'), format: 'esm', codeSplitting: false });
const S = await import(pathToFileURL(join(dir, 's.mjs')).href);

let failures = 0;
const ok = (c, m) => { if (!c) { failures++; console.error('FAIL', m); } };
const SID = '11111111-1111-4111-8111-111111111111';
let clock = 1_000_000;
const calls = [];
let mode = 'ok';
const fakeFetch = async (url, init) => {
  calls.push({ url, headers: init?.headers ?? {} });
  const h = init?.headers ?? {};
  const out = (o) => ({ ok: true, json: async () => o });
  if (mode === 'locked') return out({ ok: false, error: 'locked', message: 'locked', retryAfterSec: 30 });
  if (!h['x-share-session'] && !h['x-share-code']) return out({ ok: false, error: 'passcode', message: 'パスコードを入力してください' });
  if (h['x-share-code'] && decodeURIComponent(h['x-share-code']) !== 'good pass') return out({ ok: false, error: 'passcode', message: 'パスコードが違います', wrong: true });
  const sess = { session: 'tok', sessionExp: clock + 600_000 };
  if (url.endsWith('/manifest')) return out({ ok: true, syncId: 's1', syncedAt: 42, manifest: { syncId: 's1', days: [] }, ...sess });
  if (url.includes('/day/')) return mode === 'stale' ? out({ ok: false, error: 'stale', message: 'stale' }) : out({ ok: true, day: { date: '2026-11-30', items: [] } });
  return out({ ok: true, url: 'https://signed.example/p.jpg' });
};
const api = S.makeApi(SID, fakeFetch, () => clock);

try { await api.manifest(); ok(false, 'no code throws'); } catch (e) { ok(e instanceof S.ApiError && e.code === 'passcode', 'no code -> passcode gate'); }
try { await api.manifest('bad'); ok(false, 'wrong code throws'); } catch (e) { ok(e.code === 'passcode' && e.info.wrong === true, 'wrong code is flagged'); }
const m = await api.manifest('good pass');
ok(m.syncId === 's1' && m.syncedAt === 42, 'manifest loaded');
ok(calls.at(-1).headers['x-share-code'] === encodeURIComponent('good pass'), 'passcode sent as a header');
await api.day('s1', '2026-11-30');
ok(calls.at(-1).headers['x-share-session'] === 'tok' && !calls.at(-1).headers['x-share-code'], 'later calls use the session token only');
ok(calls.every((c) => c.url.startsWith('/share-sync-api/') && !c.url.includes('good') && !c.url.includes('?')), 'passcode is never in a URL; only same-origin API paths');
ok((await api.photoUrl('s1', 'a'.repeat(40))).startsWith('https://signed.example/'), 'photo url');
clock += 700_000;
await api.day('s1', '2026-11-30');
ok(calls.at(-1).headers['x-share-code'] === encodeURIComponent('good pass'), 'after the session ends the passcode kept in memory is used again');
mode = 'stale';
try { await api.day('s0', '2026-11-30'); ok(false, 'stale throws'); } catch (e) { ok(e.code === 'stale', 'stale is surfaced so the viewer reloads'); }
mode = 'locked';
try { await api.manifest('x'); } catch (e) { ok(e.code === 'locked' && e.info.retryAfterSec === 30, 'locked carries retryAfterSec'); }

// ---- nesting, search, filters ----
const it = (id, kind, extra = {}) => ({ id, kind, start: 1, end: 1, status: 'confirmed', title: id, attachments: [], evidence: [], ...extra });
const day = {
  items: [it('session:a', 'session', { title: 'Keynote', attachments: ['entry:p'] }), it('entry:p', 'photo', { sessionId: 'session:a', photo: 'h' }), it('entry:m', 'memo', { text: 'Bedrock メモ' }), it('op:c', 'captions'), it('conv:1', 'conv'), it('stay:1', 'stay')],
  summaries: { 'op:c': { overview: 'SUMMARY_WORD', points: ['pt'], notes: [] } },
  conversations: { 'conv:1': { id: '1', title: 'x', startedAt: 1, endedAt: 2, items: [{ at: 1, lang: 'en', original: 'CONV_WORD', translated: 'x' }] } },
  captionText: { 'op:c': [{ at: 1, en: 'CAPTION_WORD', ja: 'y' }] },
};
const ids = (f, q) => S.visibleItems(day, f, q).map((p) => p.id);
ok(ids('all', '').length === 6, 'no filter keeps all');
ok(ids('all', 'summary_word').join() === 'op:c', 'search finds summary text');
ok(ids('all', 'conv_word').join() === 'conv:1', 'search finds conversation text');
ok(ids('all', 'caption_word').join() === 'op:c', 'search finds caption text');
ok(ids('all', 'bedrock').join() === 'entry:m', 'search finds memo text');
ok(ids('photo', '').join() === 'entry:p', 'photo filter');
ok(ids('session', '').join() === 'session:a' && ids('memo', '').join() === 'entry:m' && ids('place', '').join() === 'stay:1' && ids('summary', '').join() === 'op:c', 'kind filters');
const nodes = S.nest(day.items.map(S.toTimelineItem));
ok(nodes.length === 5 && nodes[0].children.length === 1 && nodes[0].children[0].id === 'entry:p', 'photo nests under its session');
ok(!('refs' in S.toTimelineItem(day.items[0])) || S.toTimelineItem(day.items[0]).refs.length === 0, 'no refs carried');

if (failures) { console.error(`${failures} failure(s)`); process.exit(1); }
console.log('ref-viewer-check ok');
