// Asserts the backup change detection (src/lib/backupDiff.ts): a crop that keeps the same byte size is still uploaded again.
// Usage: node scripts/backup-check.mjs (runs from npm run build)
import { rolldown } from 'rolldown';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(process.env.RECO_TMP ?? tmpdir(), 'backup-'));
const b = await rolldown({ input: join(root, 'src/lib/backupDiff.ts'), platform: 'node', logLevel: 'silent' });
await b.write({ file: join(dir, 'backupDiff.mjs'), format: 'esm' });
const D = await import(pathToFileURL(join(dir, 'backupDiff.mjs')).href);

let failures = 0;
const ok = (c, m) => { if (!c) { failures++; console.error('FAIL', m); } };
const k = 'backup/id/blobs/entries/e1/photo';

// First backup: rev 0, nothing known.
ok(D.needsUpload(k, D.blobStamp(1000, undefined), undefined), 'no previous backup: upload');
ok(D.needsUpload(k, D.blobStamp(1000, 0), { blobs: {}, blobStamps: {} }), 'key not in previous backup: upload');
// Unchanged photo is not uploaded again.
const prev = { blobs: { [k]: 1000 }, blobStamps: { [k]: D.blobStamp(1000, 0) } };
ok(!D.needsUpload(k, D.blobStamp(1000, 0), prev), 'same size, same rev: no upload');
ok(!D.needsUpload(k, D.blobStamp(1000, undefined), prev), 'rev undefined equals rev 0');
// Crop: different size.
ok(D.needsUpload(k, D.blobStamp(900, 1), prev), 'different size: upload');
// The review finding: a crop with the SAME byte size must still be uploaded.
ok(D.needsUpload(k, D.blobStamp(1000, 1), prev), 'same size after a crop (rev 1): upload');
// 元に戻す is another replacement (rev 2), same size as the stamp before it.
const prev1 = { blobs: { [k]: 1000 }, blobStamps: { [k]: D.blobStamp(1000, 1) } };
ok(D.needsUpload(k, D.blobStamp(1000, 2), prev1), 'same size after restore (rev 2): upload');
ok(!D.needsUpload(k, D.blobStamp(1000, 1), prev1), 'unchanged after the crop was backed up: no upload');
// A backup made before stamps existed (sizes only): unchanged rows are not re-uploaded, a cropped one (rev>=1) is.
const old = { blobs: { [k]: 1000 } };
ok(!D.needsUpload(k, D.blobStamp(1000, undefined), old), 'old backup, unchanged row: no upload');
ok(D.needsUpload(k, D.blobStamp(1000, 1), old), 'old backup, cropped same-size row: upload');
ok(D.needsUpload(k, D.blobStamp(900, 0), old), 'old backup, different size: upload');
// The kept original is its own key and is uploaded once, then left alone.
const ko = 'backup/id/blobs/entries/e1/photoOriginal';
ok(D.needsUpload(ko, D.blobStamp(5000, 1), prev1), 'new photoOriginal key: upload');
ok(!D.needsUpload(ko, D.blobStamp(5000, 1), { blobs: { [ko]: 5000 }, blobStamps: { [ko]: D.blobStamp(5000, 1) } }), 'photoOriginal unchanged: no upload');

// photoOriginal (the kept pre-crop picture) must stay out of every export, share snapshot, report and the timeline photo
// loader: only these files may mention it. Add a file here only after deciding how the original is treated there.
{
  const { readdirSync, readFileSync, statSync } = await import('node:fs');
  const allowed = new Set(['lib/db.ts', 'lib/captionPhoto.ts', 'lib/backup.ts', 'lib/trash.ts', 'views/PhotoCropper.tsx']);
  const walk = (d) => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]));
  const src = join(root, 'src');
  for (const f of walk(src).filter((x) => /\.(ts|tsx)$/.test(x))) {
    const rel = f.slice(src.length + 1);
    if (/photoOriginal/.test(readFileSync(f, 'utf8'))) ok(allowed.has(rel), `photoOriginal is used in ${rel}, which is not an allowed file`);
  }
}

// Hands-on blobs (Issue #16 phase 3): blobs/handson/<shotId>/{image,thumb} use the same stamp scheme; the cleanup of deleted
// blobs (staleKeys) may only ever return keys under <prefix>blobs/, never data.json or the phone-to-PC handson/inbox/ objects.
{
  const P = 'backup/id/';
  const ki = `${P}blobs/handson/s1/image`, kt = `${P}blobs/handson/s1/thumb`;
  ok(D.needsUpload(ki, D.blobStamp(500, undefined), { blobs: {}, blobStamps: {} }), 'new handson image: upload');
  const prevH = { blobs: { [ki]: 500, [kt]: 50 }, blobStamps: { [ki]: D.blobStamp(500), [kt]: D.blobStamp(50) } };
  ok(!D.needsUpload(ki, D.blobStamp(500, undefined), prevH), 'unchanged handson image: no upload');
  ok(D.needsUpload(ki, D.blobStamp(501, undefined), prevH), 'changed handson image: upload');
  const inbox = [`${P}handson/inbox/a.jpg`, `${P}handson/inbox/a.json`];
  const had = [ki, kt, `${P}blobs/entries/e1/photo`, `${P}data.json`, ...inbox, 'backup/other/blobs/x'];
  // handson shot s1 deleted on the phone, entry photo kept
  const del = D.staleKeys(had, { [`${P}blobs/entries/e1/photo`]: 1 }, P);
  ok(JSON.stringify(del.sort()) === JSON.stringify([kt, ki].sort()), `stale = deleted handson blobs only, got ${JSON.stringify(del)}`);
  ok(!del.some((k) => k.includes('handson/inbox/')), 'inbox objects are never deleted');
  ok(D.staleKeys(had, { [ki]: 1, [kt]: 1, [`${P}blobs/entries/e1/photo`]: 1 }, P).length === 0, 'nothing deleted when all blobs are still referenced');
  ok(D.staleKeys(inbox, {}, P).length === 0, 'inbox keys in a (corrupt) previous data.json are still not deleted');
  // Issue #39: the duplicate report written by the DedupeFn is never cleaned up, even if a (corrupt) data.json lists it.
  ok(D.staleKeys([`${P}dedupe/report.json`, `${P}dedupe/`], {}, P).length === 0, 'dedupe/report.json is never deleted by the orphan cleanup');
}
// Old data.json without `handson`, and old apps reading a new one: source-level guards.
{
  const { readFileSync } = await import('node:fs');
  const bk = readFileSync(join(root, 'src/lib/backup.ts'), 'utf8');
  ok(!/inbox/.test(bk.replace(/\/\*[\s\S]*?\*\//g, '')), 'backup.ts code never touches the hand-off inbox prefix');
  ok(/if \(!h \|\| !Array\.isArray\(h\.labs\)/.test(bk), 'restore ignores a data.json without handson');
  ok(/handson\?: \{/.test(bk), 'handson is an optional key of the backup file');
  const share = readFileSync(join(root, 'src/lib/shareSync/project.ts'), 'utf8');
  ok(!/handson/i.test(share), 'the share projection does not read hands-on data');
  const mcp = readFileSync(join(root, '../infra/lambda/mcp/data.ts'), 'utf8');
  ok(!/handson\.(labs|shots)/i.test(mcp), 'the MCP reader exposes no hands-on rows (only the hasHandson flag)');
}

// Issue #38: Override.linkEvent (an id, or null = "no session") must survive the backup file (JSON) and the restore path of the
// overrides store (restoreTimelineDb -> putMissingIn, whole rows, never overwriting). A mock object store stands in for IndexedDB.
{
  const bi = await rolldown({ input: join(root, 'src/lib/idbUtil.ts'), platform: 'node', logLevel: 'silent' });
  await bi.write({ file: join(dir, 'idbUtil.mjs'), format: 'esm' });
  const { putMissingIn } = await import(pathToFileURL(join(dir, 'idbUtil.mjs')).href);
  const rows = new Map([['op:keep', { id: 'op:keep', linkEvent: 'device-value' }]]);
  const store = {
    getAllKeys() { const r = { result: [...rows.keys()] }; queueMicrotask(() => r.onsuccess()); return r; },
    put(v) { rows.set(v.id, structuredClone(v)); },
  };
  const dump = [
    { id: 'op:a', linkEvent: 'sess-1' },
    { id: 'op:b', linkEvent: null },
    { id: 'op:c', hidden: true },
    { id: 'op:keep', linkEvent: 'backup-value' },
  ];
  const fromFile = JSON.parse(JSON.stringify(dump)); // the backup file is JSON
  const c = putMissingIn(store, fromFile, 'id');
  await new Promise((r) => setTimeout(r, 0));
  ok(c.added === 3, `overrides restore adds the 3 missing rows, got ${c.added}`);
  ok(rows.get('op:a').linkEvent === 'sess-1', 'linkEvent id round-trips');
  ok(rows.get('op:b') && 'linkEvent' in rows.get('op:b') && rows.get('op:b').linkEvent === null, 'linkEvent null ("no session") round-trips as null, not undefined');
  ok(!('linkEvent' in rows.get('op:c')), 'a row without linkEvent (automatic) stays without it');
  ok(rows.get('op:keep').linkEvent === 'device-value', 'restore never overwrites the device row');
}

if (failures) { console.error(`${failures} backup check(s) failed`); process.exit(1); }
console.log('backup-check: ok');
