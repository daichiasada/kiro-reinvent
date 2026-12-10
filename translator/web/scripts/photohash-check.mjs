// Asserts the pure parts of src/lib/photoHash.ts (Issue #39): sha256, dHash stability, selector, backup stamps.
// A real JPEG re-encode at several qualities is checked in the browser by qa/tests/ja.dedupe39.spec.ts (US320).
// Usage: node scripts/photohash-check.mjs (runs from npm run build)
import { rolldown } from 'rolldown';
import { mkdtempSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(process.env.RECO_TMP ?? tmpdir(), 'photohash-'));
const load = async (src, out) => {
  const b = await rolldown({ input: join(root, src), platform: 'node', logLevel: 'silent' });
  await b.write({ file: join(dir, out), format: 'esm' });
  return import(pathToFileURL(join(dir, out)).href);
};
const H = await load('src/lib/photoHash.ts', 'photoHash.mjs');
const B = await load('src/lib/backupDiff.ts', 'backupDiff.mjs');

let failures = 0;
const ok = (c, m) => { if (!c) { failures++; console.error('FAIL', m); } };

// sha256 matches node's, for bytes and for an empty blob
const bytes = new Uint8Array(5000).map((_, i) => (i * 31 + 7) & 255);
ok((await H.sha256Hex(new Blob([bytes]))) === createHash('sha256').update(bytes).digest('hex'), 'sha256 of a blob');
ok((await H.sha256Hex(new Blob([]))) === 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', 'sha256 of empty');

// synthetic pictures (RGBA 160x120): smooth gradients plus a few shapes, seeded
const W = 160, Hh = 120;
let seed = 1; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
const picture = (s) => {
  seed = s * 7919 + 13;
  const blobs = Array.from({ length: 6 }, () => ({ x: rnd() * W, y: rnd() * Hh, r: 15 + rnd() * 35, c: [rnd() * 255, rnd() * 255, rnd() * 255] }));
  const gx = rnd() * 2 - 1, gy = rnd() * 2 - 1;
  const px = new Uint8ClampedArray(W * Hh * 4);
  for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    const base = 128 + 90 * (gx * (x / W - 0.5) + gy * (y / Hh - 0.5));
    let c = [base, base * 0.9, base * 1.1];
    for (const b of blobs) if ((x - b.x) ** 2 + (y - b.y) ** 2 < b.r ** 2) c = b.c;
    px[i] = c[0]; px[i + 1] = c[1]; px[i + 2] = c[2]; px[i + 3] = 255;
  }
  return px;
};
// JPEG-like damage: 8x8 block quantisation of every channel (coarser = lower quality) plus noise
const damage = (px, q, noise) => {
  const out = new Uint8ClampedArray(px);
  seed = q * 31 + 5;
  for (let by = 0; by < Hh; by += 8) for (let bx = 0; bx < W; bx += 8) for (let ch = 0; ch < 3; ch++) {
    let sum = 0, n = 0;
    for (let y = by; y < by + 8 && y < Hh; y++) for (let x = bx; x < bx + 8 && x < W; x++) { sum += px[(y * W + x) * 4 + ch]; n++; }
    const mean = sum / n;
    for (let y = by; y < by + 8 && y < Hh; y++) for (let x = bx; x < bx + 8 && x < W; x++) {
      const i = (y * W + x) * 4 + ch;
      const v = mean + (px[i] - mean) * (1 - q / 200) + (rnd() - 0.5) * noise;
      out[i] = Math.round(v / (1 + q / 40)) * (1 + q / 40);
    }
  }
  return out;
};
const dh = (px) => H.dhashFromGray(H.grayGrid(px, W, Hh));

ok(/^[0-9a-f]{16}$/.test(dh(picture(1))), 'dhash is 16 hex digits');
ok(H.hamming('0000000000000000', 'ffffffffffffffff') === 64 && H.hamming('00ff00ff00ff00ff', '00ff00ff00ff00ff') === 0 && H.hamming('0000000000000001', '0000000000000000') === 1, 'hamming');

let worstSame = 0;
for (let s = 1; s <= 20; s++) {
  const base = picture(s), h0 = dh(base);
  for (const [q, n] of [[10, 1], [30, 2], [60, 3]]) worstSame = Math.max(worstSame, H.hamming(h0, dh(damage(base, q, n))));
}
ok(worstSame <= H.DHASH_SAME_MAX, `re-encode distance stays small (worst ${worstSame})`);

let nearestDiff = 64, pairs = 0;
const hs = Array.from({ length: 30 }, (_, i) => dh(picture(100 + i)));
for (let i = 0; i < hs.length; i++) for (let j = i + 1; j < hs.length; j++) { nearestDiff = Math.min(nearestDiff, H.hamming(hs[i], hs[j])); pairs++; }
ok(nearestDiff > H.DHASH_SAME_MAX * 2, `different pictures are far apart (closest ${nearestDiff} over ${pairs} pairs)`);

// a rotated picture is a different picture: the hash must be recomputed after a rotation
const rot = new Uint8ClampedArray(W * Hh * 4); // 90 degrees would swap size; flip is enough to prove the hash is not rotation-proof
const p0 = picture(3);
for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) for (let c = 0; c < 4; c++) rot[(y * W + x) * 4 + c] = p0[(y * W + (W - 1 - x)) * 4 + c];
ok(H.hamming(dh(p0), dh(rot)) > H.DHASH_SAME_MAX, 'a mirrored picture does not match');

// selector: skips hashed rows, text rows and rows without a photo; picks old rows and rows with a broken/old-version hash
const good = { sha256: 'a'.repeat(64), dhash: 'b'.repeat(16), v: 1 };
const rows = [
  { id: 'old', kind: 'photo', photo: {} },
  { id: 'done', kind: 'photo', photo: {}, hash: good },
  { id: 'txt', kind: 'text' },
  { id: 'nophoto', kind: 'photo' },
  { id: 'v2', kind: 'photo', photo: {}, hash: { ...good, v: 2 } },
  { id: 'short', kind: 'photo', photo: {}, hash: { ...good, dhash: 'bb' } },
];
ok(JSON.stringify(H.needsHash(rows)) === '["old","v2","short"]', 'backfill selector skips hashed rows, text rows and photoless rows');
ok(H.hasHash(good) && !H.hasHash(undefined) && !H.hasHash({}), 'hasHash');

// the hash must not cause a photo re-upload: the stamp depends on size and rev only
const stamp = B.blobStamp(1234, 3);
ok(!B.needsUpload('k', stamp, { blobs: { k: 1234 }, blobStamps: { k: stamp } }), 'adding a hash (rev unchanged) uploads no photo');
ok(B.needsUpload('k', B.blobStamp(1234, 4), { blobs: { k: 1234 }, blobStamps: { k: stamp } }), 'a changed rev still uploads');

if (failures) { console.error(`${failures} photohash check(s) failed`); process.exit(1); }
console.log('photohash-check ok');
