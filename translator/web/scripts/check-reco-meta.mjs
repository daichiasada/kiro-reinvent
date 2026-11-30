// Prints how many events have an unknown track. Reads TRACKS from recoMeta.ts.
import { readFileSync } from 'node:fs';
const src = readFileSync(new URL('../src/lib/recoMeta.ts', import.meta.url), 'utf8');
const known = new Set([...src.matchAll(/^\s{2}([A-Z]{3}): \{ id:/gm)].map((m) => m[1]));
const { events } = JSON.parse(readFileSync(new URL('../src/data/events.json', import.meta.url), 'utf8'));
let unknown = 0, other = 0;
const missing = new Set();
for (const e of events) {
  const m = /^([A-Z]+)\d+/.exec(e.code || '');
  if (!m) { other++; continue; }
  if (!known.has(m[1])) { unknown++; missing.add(m[1]); }
}
console.log(`events=${events.length} tracks=${known.size} noCode(その他)=${other} unknownPrefix=${unknown}`, [...missing]);
process.exit(unknown ? 1 : 0);
