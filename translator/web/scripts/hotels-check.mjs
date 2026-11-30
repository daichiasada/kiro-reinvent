// Asserts the HOTELS data (src/lib/venues.ts) and place lookups. Usage: node scripts/hotels-check.mjs (runs from npm run build)
import { rolldown } from 'rolldown';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(process.env.RECO_TMP ?? tmpdir(), 'hotels-'));
const b = await rolldown({ input: join(root, 'src/lib/venues.ts'), platform: 'node', logLevel: 'silent' });
await b.write({ file: join(dir, 'venues.mjs'), format: 'esm' });
const V = await import(pathToFileURL(join(dir, 'venues.mjs')).href);

let failures = 0;
const ok = (c, m) => { if (!c) { failures++; console.error('FAIL', m); } };
const ids = [...V.VENUES, ...V.HOTELS].map((x) => x.id);
ok(new Set(ids).size === ids.length, 'ids are unique across venues and hotels');
ok(V.HOTELS.length >= 3, 'hotels present');
for (const h of V.HOTELS) {
  ok(h.lat > 36.05 && h.lat < 36.14 && h.lng > -115.2 && h.lng < -115.15, `${h.id} is on the Strip`);
  ok(h.r >= 100 && h.r <= 300, `${h.id} radius`);
  ok(h.full && h.address && h.short, `${h.id} has full name and address`);
  ok(V.venueAt(h.lat, h.lng)?.id !== h.id, `${h.id} never counts as a venue (stamps)`);
  ok(V.placeAt(h.lat, h.lng)?.id === h.id, `${h.id} center resolves to itself`);
  ok(V.placeById(h.id)?.id === h.id && !V.venueById(h.id), `${h.id} lookup`);
}
// Hotels may touch a venue (Harrah's sits next to Venetian) but must not swallow its center.
for (const h of V.HOTELS) for (const v of V.VENUES) ok(V.distanceM(h, v) > h.r, `${h.id} circle does not contain the ${v.id} center`);
ok(V.placeAt(36.12117, -115.16965)?.id === 'venetian', 'Venetian center stays Venetian');
ok(V.placeAt(36.0957, -115.176)?.id === 'luxor', 'Luxor point');
ok(V.venueAt(36.0987, -115.176) === undefined, 'Excalibur point is not a venue');
if (failures) process.exit(1);
console.log('hotels-check ok');
