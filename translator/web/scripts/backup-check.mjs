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
  const allowed = new Set(['lib/db.ts', 'lib/captionPhoto.ts', 'lib/backup.ts', 'views/PhotoCropper.tsx']);
  const walk = (d) => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]));
  const src = join(root, 'src');
  for (const f of walk(src).filter((x) => /\.(ts|tsx)$/.test(x))) {
    const rel = f.slice(src.length + 1);
    if (/photoOriginal/.test(readFileSync(f, 'utf8'))) ok(allowed.has(rel), `photoOriginal is used in ${rel}, which is not an allowed file`);
  }
}

if (failures) { console.error(`${failures} backup check(s) failed`); process.exit(1); }
console.log('backup-check: ok');
