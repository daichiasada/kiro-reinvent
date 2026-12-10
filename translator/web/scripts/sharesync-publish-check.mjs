// Asserts the publish order and failure behavior of the 同期するReadOnly共有 (src/lib/shareSync/publish.ts) with a fake
// S3/DynamoDB: photos, days, manifest, then the pointer last; the pointer does not move when an upload throws; unchanged
// photos are not uploaded again; only keys under sync/<identityId>/ are touched (never backup/...).
// Usage: node scripts/sharesync-publish-check.mjs (runs from npm run build).
import { rolldown } from 'rolldown';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(process.env.RECO_TMP ?? tmpdir(), 'syncpub-'));
const lib = join(root, 'src/lib');
const entry = join(dir, 'entry.ts');
writeFileSync(entry, [`export * from '${lib}/shareSync/publish.ts';`, `export * from '${lib}/shareSync/project.ts';`].join('\n'));
const b = await rolldown({ input: entry, platform: 'node', logLevel: 'silent' });
await b.write({ file: join(dir, 's.mjs'), format: 'esm', codeSplitting: false });
const S = await import(pathToFileURL(join(dir, 's.mjs')).href);

let failures = 0;
const ok = (c, m) => { if (!c) { failures++; console.error('FAIL', m); } };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m}: got ${JSON.stringify(a)} want ${JSON.stringify(b)}`);
const at = (iso) => +new Date(iso);
const ID = 'us-west-2:owner-1';

let putAt = 0; // last-modified time given to objects the fake stores
function fake({ failOn, pointer } = {}) {
  const store = new Map();
  const log = [];
  const mod = new Map();
  let ptr = pointer;
  const io = {
    async put(key, body, type) {
      if (failOn && failOn(key)) throw new Error('boom ' + key);
      log.push(['put', key]); mod.set(key, putAt); store.set(key, typeof body === 'string' ? body : Buffer.from(body).toString('latin1'));
    },
    async list(prefix) { log.push(['list', prefix]); return [...store.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key, modifiedAt: mod.get(key) ?? 0 })); },
    async del(keys) { log.push(['del', keys]); for (const k of keys) store.delete(k); },
    async getJson(key) { log.push(['get', key]); return store.has(key) ? JSON.parse(store.get(key)) : undefined; },
    async getPointer() { return ptr; },
    async switchPointer(n) {
      log.push(['switch', n.currentSyncId]);
      if (ptr && !(ptr.syncedAt < n.syncedAt)) return false;
      ptr = n; return true;
    },
  };
  return { io, store, log, mod, ptr: () => ptr };
}
const item = (id, h) => ({ id, kind: 'photo', start: at('2026-11-30T10:00:00-08:00'), end: at('2026-11-30T10:01:00-08:00'), status: 'confirmed', title: id, refs: [], attachments: [], evidence: [] });
const proj = (syncId, syncedAt, ids) => S.buildProjection({
  syncId, syncedAt, items: ids.map((i) => item('entry:' + i)), photos: new Map(ids.map((i) => ['entry:' + i, 'h' + i])),
});
const photos = (...hs) => new Map(hs.map((h) => [h, async () => new Uint8Array([1, 2, 3])]));

// ---- order: photos, days, manifest, pointer last ----
const A = fake();
const rA = await S.publishProjection(A.io, { identityId: ID, projection: proj('s1', '2026-12-01T00:00:00.000Z', ['a', 'b']), photos: photos('ha', 'hb') });
ok(rA.switched && rA.uploadedPhotos === 2, 'first publish switches and uploads 2 photos');
const writes = A.log.filter((l) => l[0] === 'put' || l[0] === 'switch').map((l) => l[1]);
eq(writes, [`sync/${ID}/photos/ha.jpg`, `sync/${ID}/photos/hb.jpg`, `sync/${ID}/s1/days/2026-11-30.json`, `sync/${ID}/s1/manifest.json`, 's1'], 'upload order, pointer last');
eq(A.ptr().currentSyncId, 's1', 'pointer points to the new sync');

// ---- unchanged photos are not uploaded again; previous sync kept, no BackupBucket-like key touched ----
const rB = await S.publishProjection(A.io, { identityId: ID, projection: proj('s2', '2026-12-02T00:00:00.000Z', ['a', 'b', 'c']), photos: photos('hc') });
ok(rB.switched && rB.uploadedPhotos === 1, 'only the new photo is uploaded');
ok(!rB.uploadedKeys.some((k) => k.endsWith('ha.jpg') || k.endsWith('hb.jpg')), 'unchanged photos are not re-uploaded');
eq(A.ptr().prevSyncId, 's1', 'pointer remembers the previous sync');
// photos map lacking a needed photo is an error before anything is switched
let threw = false;
try { await S.publishProjection(A.io, { identityId: ID, projection: proj('s3', '2026-12-03T00:00:00.000Z', ['a', 'z']), photos: photos() }); } catch { threw = true; }
ok(threw && A.ptr().currentSyncId === 's2', 'missing photo data throws and keeps the pointer');

// ---- failure mid-publish keeps the old pointer and the old files ----
for (const which of ['photo', 'day', 'manifest']) {
  const F = fake();
  await S.publishProjection(F.io, { identityId: ID, projection: proj('old', '2026-12-01T00:00:00.000Z', ['a']), photos: photos('ha') });
  const before = JSON.stringify([...F.store.entries()]);
  F.io.put = (orig => async (k, b, t) => { if ((which === 'photo' && k.endsWith('hn.jpg')) || (which === 'day' && k.includes('/new/days/')) || (which === 'manifest' && k.endsWith('/new/manifest.json'))) throw new Error('boom'); return orig(k, b, t); })(F.io.put);
  let err = false;
  try { await S.publishProjection(F.io, { identityId: ID, projection: proj('new', '2026-12-05T00:00:00.000Z', ['a', 'n']), photos: photos('hn') }); } catch { err = true; }
  ok(err, `${which}: publish throws`);
  eq(F.ptr().currentSyncId, 'old', `${which}: pointer not moved`);
  ok(F.store.has(`sync/${ID}/old/manifest.json`), `${which}: old manifest intact`);
  ok(![...F.log].some((l) => l[0] === 'switch' && l[1] === 'new'), `${which}: no switch attempted`);
  ok(![...F.log].some((l) => l[0] === 'del'), `${which}: nothing deleted after a failure`);
  eq(JSON.stringify([...F.store.entries()].filter(([k]) => k.includes('/old/') || k.includes('ha.jpg'))), JSON.stringify(JSON.parse(before).filter(([k]) => k.includes('/old/') || k.includes('ha.jpg'))), `${which}: old objects unchanged`);
}

// ---- a newer pointer wins: this run is rolled back, pointer unchanged ----
const N = fake({ pointer: { currentSyncId: 'newer', syncedAt: at('2027-01-01T00:00:00Z') } });
const rN = await S.publishProjection(N.io, { identityId: ID, projection: proj('mine', '2026-12-01T00:00:00.000Z', ['a']), photos: photos('ha') });
ok(!rN.switched && N.ptr().currentSyncId === 'newer', 'condition failure leaves the newer pointer');
ok(![...N.store.keys()].some((k) => k.includes('/mine/')), 'condition failure removes this run\'s sync objects');

// ---- GC: syncIds older than the previous one and unlisted photos go; current and previous stay ----
const G = fake();
for (const [i, ids] of [['g1', ['a']], ['g2', ['b']], ['g3', ['c']], ['g4', ['c', 'd']]]) {
  const p = proj(i, `2026-12-0${+i[1]}T00:00:00.000Z`, ids);
  await S.publishProjection(G.io, { identityId: ID, projection: p, photos: photos(...ids.map((x) => 'h' + x)) });
}
const keys = [...G.store.keys()];
ok(keys.some((k) => k.includes('/g4/')), 'GC keeps the current sync');
ok(!keys.some((k) => k.includes('/g3/')), 'GC removes the previous sync too (hidden items must not outlive the next sync)');
ok(!keys.some((k) => k.includes('/g1/') || k.includes('/g2/')), 'GC removes older syncs');
ok(!keys.some((k) => k.endsWith('/ha.jpg') || k.endsWith('/hb.jpg')) && keys.some((k) => k.endsWith('/hc.jpg') && k.includes('photos/')) && keys.some((k) => k.endsWith('/hd.jpg')), 'GC removes photos the current manifest does not list, keeps listed ones');
ok(G.log.filter((l) => l[0] === 'del').flatMap((l) => l[1]).every((k) => k.startsWith(`sync/${ID}/`)), 'GC only deletes under sync/<identityId>/');

// ---- a photo hidden by the owner is gone from the bucket after the next sync (not one sync later) ----
const Hd = fake();
await S.publishProjection(Hd.io, { identityId: ID, projection: proj('h1', '2026-12-01T00:00:00.000Z', ['a', 'b']), photos: photos('ha', 'hb') });
await S.publishProjection(Hd.io, { identityId: ID, projection: proj('h2', '2026-12-02T00:00:00.000Z', ['a']), photos: photos() });
ok(![...Hd.store.keys()].some((k) => k.endsWith('/hb.jpg')), 'a photo dropped from the projection is deleted at the next sync');
ok(![...Hd.store.keys()].some((k) => k.includes('/h1/')), 'the previous sync prefix is deleted');

// ---- GC spares objects another device uploaded recently (publish in flight, pointer not switched yet) ----
const R = fake();
const T = at('2026-12-10T12:00:00Z');
putAt = T - 2 * 3600_000; // old
await S.publishProjection(R.io, { identityId: ID, projection: proj('r1', '2026-12-01T00:00:00.000Z', ['a']), photos: photos('ha'), now: T });
R.store.set(`sync/${ID}/old-sync/manifest.json`, '{}'); R.mod.set(`sync/${ID}/old-sync/manifest.json`, T - 2 * 3600_000);
R.store.set(`sync/${ID}/photos/hold.jpg`, 'x'); R.mod.set(`sync/${ID}/photos/hold.jpg`, T - 2 * 3600_000);
// device B: uploaded a new syncId and a new photo a minute ago, has not switched
R.store.set(`sync/${ID}/b-new/manifest.json`, '{}'); R.mod.set(`sync/${ID}/b-new/manifest.json`, T - 60_000);
R.store.set(`sync/${ID}/photos/hbnew.jpg`, 'x'); R.mod.set(`sync/${ID}/photos/hbnew.jpg`, T - 60_000);
putAt = T;
await S.publishProjection(R.io, { identityId: ID, projection: proj('r2', '2026-12-02T00:00:00.000Z', ['a']), photos: photos(), now: T });
ok(R.store.has(`sync/${ID}/b-new/manifest.json`) && R.store.has(`sync/${ID}/photos/hbnew.jpg`), 'GC keeps a young in-flight syncId and photo of another device');
ok(!R.store.has(`sync/${ID}/old-sync/manifest.json`) && !R.store.has(`sync/${ID}/photos/hold.jpg`), 'GC still removes old unreferenced objects');
putAt = 0;

// ---- no key outside sync/<identityId>/ is ever read or written ----
const all = [...A.log, ...G.log, ...N.log].flatMap((l) => (l[0] === 'put' || l[0] === 'get' ? [l[1]] : l[0] === 'list' ? [l[1]] : l[0] === 'del' ? l[1] : []));
ok(all.length > 0 && all.every((k) => k.startsWith(`sync/${ID}/`)), 'every key is under sync/<identityId>/ (BackupBucket keys never used)');

if (failures) { console.error(`${failures} failure(s)`); process.exit(1); }
console.log('sharesync-publish-check ok');
