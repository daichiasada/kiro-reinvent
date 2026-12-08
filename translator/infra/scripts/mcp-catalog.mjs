// Builds infra/lambda/mcp/catalog.json: a trimmed session catalog (id, title en/ja, start, end, venue, room) from
// web/src/data so the MCP Lambda can name sessions. Run: node scripts/mcp-catalog.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const dir = fileURLToPath(new URL('../../web/src/data/', import.meta.url));
const ev = JSON.parse(readFileSync(dir + 'events.json', 'utf8')).events;
const ja = JSON.parse(readFileSync(dir + 'titlesJa.json', 'utf8'));
const out = {};
for (const e of ev) {
  const row = [e.title, ja[e.id] ?? '', Date.parse(e.start), Date.parse(e.end), e.venueId ?? '', e.room ?? ''];
  out[e.id] = row;
}
const dest = fileURLToPath(new URL('../lambda/mcp/catalog.json', import.meta.url));
writeFileSync(dest, JSON.stringify(out));
console.log(Object.keys(out).length, 'sessions,', JSON.stringify(out).length, 'bytes');
