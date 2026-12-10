// Asserts the EXIF reader (src/lib/exif.ts) and the photo time/position precedence (Issue #39). Runs from npm run build.
import { rolldown } from 'rolldown';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(process.env.RECO_TMP ?? tmpdir(), 'exif-'));
const load = async (name, files) => {
  const entry = join(dir, name + '.ts');
  writeFileSync(entry, files.map((f) => `export * from '${join(root, f)}';`).join('\n'));
  const b = await rolldown({ input: entry, platform: 'node', logLevel: 'silent' });
  await b.write({ file: join(dir, name + '.mjs'), format: 'esm', codeSplitting: false });
  return import(pathToFileURL(join(dir, name + '.mjs')).href);
};
const X = await load('exif', ['src/lib/exif.ts']);
const L = await load('locate', ['src/lib/photomap/locate.ts']);

let failures = 0;
const ok = (c, m) => { if (!c) { failures++; console.error('FAIL', m); } };

// ---- fixture builder: JPEG with an APP1 Exif segment ----
function jpeg({ le = false, time, offset, sub, gps, extraApp0 = true, badGpsDen = false }) {
  const w16 = (n) => (le ? [n & 255, n >> 8] : [n >> 8, n & 255]);
  const w32 = (n) => (le ? [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255] : [(n >>> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255]);
  const asc = (s) => [...Buffer.from(s + '\0', 'latin1')];
  // layout: header(8) | IFD0 | ExifIFD | GPS IFD | data
  const data = []; // appended after IFDs; offsets patched later
  const ifds = [];
  const entries = (list) => list;
  const ex = []; // {tag,type,count,bytes}
  if (time) ex.push({ tag: 0x9003, type: 2, count: 20, bytes: asc(time) });
  if (offset) ex.push({ tag: 0x9011, type: 2, count: 7, bytes: asc(offset) });
  if (sub) ex.push({ tag: 0x9291, type: 2, count: sub.length + 1, bytes: asc(sub) });
  const gp = [];
  const rat = (d, m, s) => [...w32(d), ...w32(1), ...w32(m), ...w32(1), ...w32(badGpsDen ? s : s * 100), ...w32(badGpsDen ? 0 : 100)];
  if (gps?.utc) {
    gp.push({ tag: 0x07, type: 5, count: 3, bytes: [...w32(gps.utc[1]), ...w32(1), ...w32(gps.utc[2]), ...w32(1), ...w32(gps.utc[3]), ...w32(1)] });
    gp.push({ tag: 0x1d, type: 2, count: 11, bytes: asc(gps.utc[0]) });
  }
  if (gps && gps.lat) {
    gp.push({ tag: 1, type: 2, count: 2, bytes: asc(gps.latRef) });
    gp.push({ tag: 2, type: 5, count: 3, bytes: rat(...gps.lat) });
    gp.push({ tag: 3, type: 2, count: 2, bytes: asc(gps.lngRef) });
    gp.push({ tag: 4, type: 5, count: 3, bytes: rat(...gps.lng) });
  }
  const ifd0 = [];
  if (ex.length) ifd0.push({ tag: 0x8769, type: 4, count: 1, ptr: 'ex' });
  if (gp.length) ifd0.push({ tag: 0x8825, type: 4, count: 1, ptr: 'gps' });
  const size = (l) => 2 + l.length * 12 + 4;
  const off = { ifd0: 8 };
  off.ex = off.ifd0 + size(ifd0);
  off.gps = off.ex + (ex.length ? size(ex) : 0);
  let dataOff = off.gps + (gp.length ? size(gp) : 0);
  const buf = [];
  const ifdBytes = (list) => {
    const out = [...w16(list.length)];
    for (const e of list) {
      out.push(...w16(e.tag), ...w16(e.type), ...w32(e.count));
      if (e.ptr) out.push(...w32(off[e.ptr]));
      else if (e.bytes.length <= 4) out.push(...e.bytes, ...Array(4 - e.bytes.length).fill(0));
      else { out.push(...w32(dataOff)); data.push(...e.bytes); dataOff += e.bytes.length; }
    }
    out.push(0, 0, 0, 0);
    return out;
  };
  const b0 = ifdBytes(ifd0);
  const b1 = ex.length ? ifdBytes(ex) : [];
  const b2 = gp.length ? ifdBytes(gp) : [];
  const tiff = [...(le ? [0x49, 0x49] : [0x4d, 0x4d]), ...w16(42), ...w32(8), ...b0, ...b1, ...b2, ...data];
  const app1 = [...Buffer.from('Exif\0\0', 'latin1'), ...tiff];
  const len = app1.length + 2;
  const app0 = extraApp0 ? [0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0] : [];
  return Uint8Array.from([0xff, 0xd8, ...app0, 0xff, 0xe1, len >> 8, len & 255, ...app1, 0xff, 0xda, 0, 2, 0xff, 0xd9]);
}

const utc = (s) => Date.parse(s);
const near = (a, b, e = 1e-6) => Math.abs(a - b) < e;
// GPS UTC date/time: extend the fixture builder through a post-patch is awkward, so build a dedicated JPEG below.
const VEGAS_GPS = { latRef: 'N', lat: [36, 7, 12.6], lngRef: 'W', lng: [115, 10, 1.2] };

for (const le of [false, true]) {
  const tag = le ? 'LE' : 'BE';
  // with offset (-08:00 in winter): 2026-12-02 10:30:15 local = 18:30:15Z
  let r = X.parseExif(jpeg({ le, time: '2026:12:02 10:30:15', offset: '-08:00', gps: VEGAS_GPS }));
  ok(r && r.takenAt === utc('2026-12-02T18:30:15Z'), tag + ' offset time ' + r?.takenAt);
  ok(r && near(r.takenPos.lat, 36 + 7 / 60 + 12.6 / 3600) && near(r.takenPos.lng, -(115 + 10 / 60 + 1.2 / 3600)), tag + ' GPS N/W ' + JSON.stringify(r?.takenPos));
  // positive offset
  r = X.parseExif(jpeg({ le, time: '2026:12:02 10:30:15', offset: '+09:00' }));
  ok(r && r.takenAt === utc('2026-12-02T01:30:15Z') && !r.takenPos, tag + ' +09:00 time only');
  // without offset: Las Vegas local (PST in December, PDT in June)
  r = X.parseExif(jpeg({ le, time: '2026:12:02 10:30:15' }));
  ok(r && r.takenAt === utc('2026-12-02T18:30:15Z'), tag + ' no offset winter = LV local');
  r = X.parseExif(jpeg({ le, time: '2026:06:02 10:30:15', sub: '250' }));
  ok(r && r.takenAt === utc('2026-06-02T17:30:15.250Z'), tag + ' no offset summer + subsec ' + r?.takenAt);
  // south / east
  r = X.parseExif(jpeg({ le, gps: { latRef: 'S', lat: [33, 30, 0], lngRef: 'E', lng: [151, 0, 0] } }));
  ok(r && !r.takenAt && near(r.takenPos.lat, -33.5) && near(r.takenPos.lng, 151), tag + ' GPS S/E only');
  // south/west
  r = X.parseExif(jpeg({ le, gps: { latRef: 'S', lat: [10, 0, 0], lngRef: 'W', lng: [20, 30, 0] } }));
  ok(r && near(r.takenPos.lat, -10) && near(r.takenPos.lng, -20.5), tag + ' GPS S/W');
  // first segment is APP1 (no APP0)
  r = X.parseExif(jpeg({ le, time: '2026:12:02 10:30:15', extraApp0: false }));
  ok(r && r.takenAt === utc('2026-12-02T18:30:15Z'), tag + ' APP1 first');
  // bad data
  ok(X.parseExif(jpeg({ le, time: '0000:00:00 00:00:00' })) === null, tag + ' zero date -> null');
  ok(X.parseExif(jpeg({ le, time: '2026:13:40 10:30:15' })) === null, tag + ' bad month -> null');
  r = X.parseExif(jpeg({ le, time: '2026:12:02 10:30:15', gps: VEGAS_GPS, badGpsDen: true }));
  ok(r && r.takenAt && !r.takenPos, tag + ' zero denominator drops position only');
  r = X.parseExif(jpeg({ le, gps: { latRef: 'N', lat: [0, 0, 0], lngRef: 'E', lng: [0, 0, 0] } }));
  ok(r === null, tag + ' (0,0) position is ignored');
  r = X.parseExif(jpeg({ le, gps: { latRef: 'N', lat: [95, 0, 0], lngRef: 'E', lng: [10, 0, 0] } }));
  ok(r === null, tag + ' latitude out of range');
  // truncation at every length must never throw
  const full = jpeg({ le, time: '2026:12:02 10:30:15', offset: '-08:00', gps: VEGAS_GPS });
  let threw = false;
  for (let n = 0; n <= full.length; n++) {
    try { X.parseExif(full.subarray(0, n)); } catch { threw = true; }
  }
  ok(!threw, tag + ' truncation never throws');
  // corrupted bytes (deterministic pseudo-random) never throw
  let seed = 12345;
  for (let k = 0; k < 400; k++) {
    const c = Uint8Array.from(full);
    for (let j = 0; j < 4; j++) { seed = (seed * 1103515245 + 12345) & 0x7fffffff; c[seed % c.length] = (seed >> 8) & 255; }
    try { X.parseExif(c); } catch { threw = true; }
  }
  ok(!threw, tag + ' corruption never throws');
}
// Issue #39 review: GPS UTC beats the Las Vegas assumption; implausible and invalid dates are rejected
{
  const g = { utc: ['2026:12:02', 1, 30, 15] }; // 01:30:15Z is 10:30:15 in +09:00
  let r = X.parseExif(jpeg({ time: '2026:12:02 10:30:15', gps: g }));
  ok(r && r.takenAt === utc('2026-12-02T01:30:15Z'), 'GPS UTC used when there is no offset tag ' + r?.takenAt);
  r = X.parseExif(jpeg({ time: '2026:12:02 10:30:15', offset: '-08:00', gps: g }));
  ok(r && r.takenAt === utc('2026-12-02T18:30:15Z'), 'offset tag still wins over GPS UTC');
  r = X.parseExif(jpeg({ time: '2026:12:02 10:30:15', gps: { utc: ['2026:12:20', 1, 30, 15] } }));
  ok(r && r.takenAt === utc('2026-12-02T18:30:15Z'), 'GPS UTC far from the wall time is ignored (Las Vegas fallback)');
  ok(X.parseExif(jpeg({ time: '2026:02:31 10:30:15' })) === null, 'invalid day 02-31 -> null');
  ok(X.parseExif(jpeg({ time: '2025:02:29 10:30:15' })) === null, 'invalid day 2025-02-29 -> null');
  ok(X.parseExif(jpeg({ time: '2024:02:29 10:30:15' }))?.takenAt === utc('2024-02-29T18:30:15Z'), 'leap day 2024-02-29 is valid');
  ok(X.parseExif(jpeg({ time: '1999:12:31 10:30:15' })) === null, 'year before 2000 -> null');
  ok(X.parseExif(jpeg({ time: '2000:01:01 00:00:00' }))?.takenAt !== undefined, 'year 2000 is accepted');
}
// garbage / not a JPEG / empty
ok(X.parseExif(new Uint8Array(0)) === null, 'empty');
ok(X.parseExif(Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9])) === null, 'garbage');
ok(X.parseExif(Uint8Array.from([0xff, 0xd8, 0xff, 0xd9])) === null, 'JPEG without EXIF');
ok(X.parseExif(Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff, 0x45, 0x78])) === null, 'huge APP1 length');
ok(X.parseExif(Uint8Array.from(Buffer.from('....ftypheic....', 'latin1'))) === null, 'HEIC is not read (null)');
// readPhotoMeta: Blob wrapper
const m1 = await X.readPhotoMeta(new Blob([jpeg({ time: '2026:12:02 10:30:15', gps: VEGAS_GPS })]), utc('2026-12-09T00:00:00Z'));
ok(m1.takenAt === utc('2026-12-02T18:30:15Z') && m1.takenPos, 'readPhotoMeta reads a Blob');
const m2 = await X.readPhotoMeta(new Blob([jpeg({ time: '2030:01:01 00:00:00' })]), utc('2026-12-09T00:00:00Z'));
ok(m2.takenAt === undefined, 'a time far in the future is dropped');
ok(Object.keys(await X.readPhotoMeta(new Blob(['not an image']))).length === 0, 'readPhotoMeta garbage -> {}');
ok(Object.keys(await X.readPhotoMeta({ slice() { throw new Error('x'); } })).length === 0, 'readPhotoMeta never throws');
// laLocalToUtc around DST: 2026-03-08 02:00 PST -> 03:00 PDT
ok(X.laLocalToUtc(2026, 3, 8, 12, 0, 0) === utc('2026-03-08T19:00:00Z'), 'LA is PDT after the spring change');
ok(X.laLocalToUtc(2026, 11, 1, 12, 0, 0) === utc('2026-11-01T20:00:00Z'), 'LA is PST after the fall change');

// ---- photo map precedence ----
const MIN = 60_000;
const T0 = utc('2026-12-09T20:00:00Z');
const fixes = [{ ts: T0, lat: 1, lng: 1 }];
const photo = (id, extra = {}) => ({ source: 'entry', id, at: T0, ...extra });
let res = L.locatePhotos([photo('a'), photo('b', { takenPos: { lat: 36.1, lng: -115.17 } }), photo('c', { takenAt: T0 - 2 * 86_400_000 }), photo('d', { takenPos: { lat: 0, lng: 0 } })], fixes);
const by = Object.fromEntries(res.points.map((p) => [p.id, p]));
ok(by.a && by.a.from === 'fix' && by.a.lat === 1, 'no EXIF: nearest fix as before');
ok(by.b && by.b.from === 'exif' && by.b.lat === 36.1 && by.b.gapMs === 0 && by.b.effectiveAt === T0, 'takenPos beats the fix');
ok(!by.c, 'takenAt two days earlier: no fix near that time -> no pin');
ok(by.d && by.d.from === 'fix', '(0,0) takenPos is ignored');
res = L.locatePhotos([photo('e', { takenPos: { lat: 36.1, lng: -115.17 } })], []);
ok(res.points.length === 1 && res.located === 1, 'takenPos pin without any fix');
res = L.locatePhotos([photo('f', { takenAt: T0 - 5 * MIN })], [{ ts: T0 - 5 * MIN, lat: 7, lng: 7 }]);
ok(res.points[0]?.effectiveAt === T0 - 5 * MIN && res.points[0].lat === 7, 'takenAt is the effective time for the fix lookup');
res = L.locatePhotos([photo('g', { takenAt: T0 - 5 * MIN, takenPos: { lat: 5, lng: 5 } })], [], [{ id: 'entry:g', start: T0 + MIN }]);
ok(res.points[0]?.effectiveAt === T0 + MIN && res.points[0].lat === 5, 'manual start beats takenAt');
res = L.locatePhotos([photo('h', { takenPos: { lat: 5, lng: 5 } })], [], [{ id: 'entry:h', hidden: true }]);
ok(res.points.length === 0, 'hidden photo stays hidden');
res = L.locatePhotos(Array.from({ length: 600 }, (_, i) => photo('x' + i, { takenAt: T0 + i, takenPos: { lat: 5, lng: 5 } })), []);
ok(res.points.length === 500 && res.capped && res.points[0].id === 'x599', 'cap of 500 uses the effective time (newest first)');

// ---- coordinates never reach share / AI Markdown / MCP code ----
for (const f of ['src/lib/shareRef.ts', 'src/lib/share.ts', 'src/lib/shareMarkdown.ts', 'src/lib/timeline/types.ts', '../infra/lambda/mcp/tools.ts', '../infra/lambda/mcp/data.ts']) {
  ok(!/takenPos/.test(readFileSync(join(root, f), 'utf8')), f + ' does not mention takenPos');
}

if (failures) { console.error(failures + ' exif check(s) failed'); process.exit(1); }
console.log('exif-check ok');
