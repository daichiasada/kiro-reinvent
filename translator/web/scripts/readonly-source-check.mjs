// Asserts the read-only data source (src/lib/shareSync/readonlySource.ts): header use (passcode first, then the session token), error
// mapping, no passcode in any URL, hash parsing, loading all days (stale restart), the photo resolver.
// Usage: node scripts/readonly-source-check.mjs (runs from npm run build).
import { rolldown } from 'rolldown';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(process.env.RECO_TMP ?? tmpdir(), 'rosource-'));
const entry = join(dir, 'entry.ts');
writeFileSync(entry, `export * from '${join(root, 'src/lib/shareSync/readonlySource.ts')}';`);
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

// ---- hash parsing ----
const U = '0123abcd-1111-4111-8111-111111111111';
ok(S.parseSharedHash(`#/shared/${U}`) === U, 'shared hash');
ok(S.parseSharedHash(`#/shared/${U.toUpperCase()}`) === U, 'uppercase uuid is lowered');
ok(S.parseSharedHash('') === null && S.parseSharedHash('#/shared/') === null && S.parseSharedHash('#/shared/abc') === null, 'missing or short id');
ok(S.parseSharedHash(`#/shared/${U}/x`) === null && S.parseSharedHash(`#/other/${U}`) === null && S.parseSharedHash(`#${U}`) === null, 'extra path or other route');
ok(S.parseSharedHash('#/shared/../../etc/passwd') === null && S.parseSharedHash(`#/shared/${U}?a=1`) === null, 'garbage');
ok(S.legacyRefHash('/ref/', `#${U}`) === U && S.legacyRefHash('/ref', `#${U.toUpperCase()}`) === U && S.legacyRefHash('/ref/index.html', `#${U}`) === U, 'legacy ref link');
ok(S.legacyRefHash('/', `#${U}`) === null && S.legacyRefHash('/ref/x', `#${U}`) === null && S.legacyRefHash('/ref/', '') === null && S.legacyRefHash('/ref/', '#zzz') === null && S.legacyRefHash('/reference/', `#${U}`) === null, 'legacy ref rejects others');

// ---- toTimelineItem ----
const pi = { id: 'entry:m', kind: 'memo', start: 1, end: 2, status: 'confirmed', title: 't', attachments: [], evidence: [] };
const ti = S.toTimelineItem(pi);
ok(ti.refs.length === 0 && ti.id === 'entry:m' && ti.title === 't', 'toTimelineItem maps and carries no refs');

// ---- loadShared over a fake API ----
const dayOf = (date, n, extra = {}) => ({ date, items: Array.from({ length: n }, (_, i) => ({ ...pi, id: `${date}:${i}`, photo: i === 0 ? 'h' + date.slice(-2) : undefined })), summaries: { [`${date}:0`]: { overview: 'ov', points: [], notes: [] } }, conversations: {}, captionText: {}, ...extra });
let inflight = 0, peak = 0, staleOnce = true;
const dates = ['2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06'];
const fake = {
  async manifest() { return { syncId: staleOnce ? 's1' : 's2', syncedAt: 5, manifest: { syncId: 's', days: dates.map((date) => ({ date })), dropped: { days: 0, items: 0 } } }; },
  async day(sid, date) {
    inflight++; peak = Math.max(peak, inflight);
    await new Promise((r) => setTimeout(r, 5));
    inflight--;
    if (staleOnce && date === '2026-11-03') { staleOnce = false; throw new S.ApiError('stale', 'stale'); }
    return dayOf(date, 2);
  },
};
const sd = await S.loadShared(fake);
ok(sd.syncId === 's2', 'stale restarts from a new manifest');
ok(sd.items.length === 12 && sd.items[0].id === '2026-11-01:0' && sd.items[11].id === '2026-11-06:1', 'items keep day order');
ok(peak <= 4, `day concurrency is at most 4 (was ${peak})`);
ok(sd.summaries.size === 6 && sd.photoHashOf.get('2026-11-02:0') === 'h02' && !sd.photoHashOf.has('2026-11-02:1'), 'summaries and photo hashes collected');
ok(sd.truncated === false, 'not truncated');
const hidden = sd.items.filter((i) => i.hidden || i.trashed);
ok(hidden.length === 0, 'projection items carry no hidden/trash entries');
const fakeT = { ...fake, async manifest() { return { syncId: 's', syncedAt: 1, manifest: { days: [], dropped: { days: 1, items: 0 } } }; } };
ok((await S.loadShared(fakeT)).truncated === true, 'dropped marks truncated');
staleOnce = true;
const alwaysStale = { ...fake, async day() { throw new S.ApiError('stale', 'stale'); } };
try { await S.loadShared(alwaysStale); ok(false, 'endless stale throws'); } catch (e) { ok(e.code === 'stale', 'stale restarts are bounded'); }

// ---- photo resolver ----
let urlCalls = 0, fetched = 0, nextObj = 0; const revoked = [];
const rApi = { async photoUrl(sid, h) { urlCalls++; return `https://signed.example/${sid}/${h}`; } };
const env = { fetchFn: async (u, init) => { fetched++; ok(init.credentials === 'omit' && init.cache === 'no-store', 'photo fetch is credential-free'); return { ok: true, blob: async () => ({}) }; }, createUrl: () => `blob:${++nextObj}`, revokeUrl: (u) => revoked.push(u) };
const res = S.makePhotoResolver(rApi, () => 's2', env);
const [u1, u2] = await Promise.all([res.resolve('ha'), res.resolve('ha')]);
ok(u1 === u2 && urlCalls === 1 && fetched === 1, 'same hash is fetched once');
await res.resolve('hb');
res.dispose();
ok(revoked.length === 2, 'dispose revokes every object URL');

if (failures) { console.error(`${failures} failure(s)`); process.exit(1); }
console.log('readonly-source-check ok');
