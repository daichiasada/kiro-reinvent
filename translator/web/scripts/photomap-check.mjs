// Asserts the pure photo-map placement logic (src/lib/photomap/locate.ts). Runs from npm run build.
import { rolldown } from 'rolldown';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(process.env.RECO_TMP ?? tmpdir(), 'photomap-'));
const entryFile = join(dir, 'entry.ts');
writeFileSync(entryFile, `export * from '${join(root, 'src/lib/photomap/locate.ts')}';`);
const b = await rolldown({ input: entryFile, platform: 'node', logLevel: 'silent' });
await b.write({ file: join(dir, 'pm.mjs'), format: 'esm', codeSplitting: false });
const P = await import(pathToFileURL(join(dir, 'pm.mjs')).href);

let failures = 0;
const ok = (c, m) => { if (!c) { failures++; console.error('FAIL', m); } };
const MIN = 60_000;
const T0 = 1_800_000_000_000;
const fix = (m, lat, lng) => ({ ts: T0 + m * MIN, lat, lng });
const ph = (m, id = 'p' + m, source = 'entry') => ({ source, id, at: T0 + m * MIN });

ok(P.NEAR_MS === 15 * MIN, 'NEAR_MS is 15 min');
ok(P.MAX_PINS === 500, 'MAX_PINS is 500');

// nearest fix
const fixes = [fix(0, 1, 1), fix(10, 2, 2), fix(40, 3, 3)];
let r = P.locatePhotos([ph(4), ph(7), ph(30), ph(41)], fixes);
const by = Object.fromEntries(r.points.map((p) => [p.id, p]));
ok(by.p4.lat === 1, 'nearest before (4 min is nearer 0)');
ok(by.p7.lat === 2, 'nearest after (7 min is nearer 10)');
ok(by.p41.lat === 3, 'nearest to the last fix');
ok(by.p30 && by.p30.lat === 3 && by.p30.gapMs === 10 * MIN, '30 min is 10 min from the fix at 40');
ok(r.located === 4 && r.total === 4 && !r.capped, 'counts');

// 15 min limit (inclusive at exactly 15, excluded beyond)
r = P.locatePhotos([ph(15), ph(15.1, 'far'), ph(-16, 'early')], [fix(0, 1, 1)]);
ok(r.points.length === 1 && r.points[0].id === 'p15', 'exactly 15 min kept, beyond dropped');
ok(r.total === 3 && r.located === 1, 'total counts unlocated photos');

// hidden excluded (also from total), edited time honoured
r = P.locatePhotos([ph(1, 'a'), ph(2, 'b', 'cam')], [fix(0, 1, 1)], [{ id: 'entry:a', hidden: true }]);
ok(r.points.length === 1 && r.points[0].id === 'b' && r.points[0].itemId === 'cam:b', 'hidden excluded, cam item id');
ok(r.total === 1, 'hidden not in total');
r = P.locatePhotos([ph(100, 'm')], [fix(0, 1, 1)], [{ id: 'entry:m', start: T0 + 5 * MIN }]);
ok(r.points.length === 1, 'edited time moves the photo next to a fix');

// cap: newest 500 kept
const many = Array.from({ length: 700 }, (_, i) => ph(i * 0.01, 'q' + i));
r = P.locatePhotos(many, [fix(0, 1, 1)]);
ok(r.points.length === 500 && r.located === 700 && r.capped && r.total === 700, 'cap 500, located 700');
ok(r.points[0].id === 'q699' && r.points[499].id === 'q200', 'newest first, oldest dropped');
r = P.locatePhotos(many, [fix(0, 1, 1)], [], { maxPins: 10 });
ok(r.points.length === 10, 'maxPins option');

// no fixes
r = P.locatePhotos([ph(1), ph(2)], []);
ok(r.points.length === 0 && r.located === 0 && r.total === 2 && !r.capped, 'no fixes yields 0');
r = P.locatePhotos([], fixes);
ok(r.points.length === 0 && r.total === 0, 'no photos');
ok(P.nearestFixIndex([], 5) === -1, 'empty nearestFixIndex');

// binary search equals brute force; unsorted input is tolerated
let seed = 7;
const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const fs = Array.from({ length: 300 }, (_, i) => ({ ts: T0 + Math.floor(rnd() * 5000) * MIN + i, lat: i, lng: i })).sort((a, b) => a.ts - b.ts);
let bad = 0;
for (let k = 0; k < 2000; k++) {
  const t = T0 + Math.floor(rnd() * 5200 * MIN) - 100 * MIN;
  let bi = 0;
  for (let i = 1; i < fs.length; i++) if (Math.abs(fs[i].ts - t) < Math.abs(fs[bi].ts - t)) bi = i;
  const gi = P.nearestFixIndex(fs, t);
  if (Math.abs(fs[gi].ts - t) !== Math.abs(fs[bi].ts - t)) bad++;
}
ok(bad === 0, `binary search matches brute force (${bad} mismatches)`);
const shuffled = [...fs].reverse();
const a = P.locatePhotos([ph(100, 'z')], fs, [], { nearMs: 1e12 });
const c = P.locatePhotos([ph(100, 'z')], shuffled, [], { nearMs: 1e12 });
ok(JSON.stringify(a) === JSON.stringify(c), 'unsorted fixes give the same result');

// effectiveAt: edited time drives ordering and the reported time
r = P.locatePhotos([ph(1, 'a'), ph(2, 'b')], [fix(0, 1, 1)], [{ id: 'entry:a', start: T0 + 9 * MIN }]);
ok(r.points[0].id === 'a' && r.points[0].effectiveAt === T0 + 9 * MIN && r.points[1].effectiveAt === T0 + 2 * MIN, 'effectiveAt uses override.start and orders by it');

if (failures) { console.error(`photomap-check: ${failures} failure(s)`); process.exit(1); }
console.log('photomap-check ok');
