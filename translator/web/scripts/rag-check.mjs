// Checks that the UI allow-list for venue sources (src/data/venueSources.json) is exactly the set of URLs in the
// venue index bundled into the ask Lambda (infra/scripts/venue-pack/build.mjs writes both). Run in `npm run build`.
import fs from 'node:fs';
import assert from 'node:assert/strict';

const ui = JSON.parse(fs.readFileSync(new URL('../src/data/venueSources.json', import.meta.url), 'utf8'));
const idxPath = new URL('../../infra/lambda/ask/venue-index.json', import.meta.url);
if (!fs.existsSync(idxPath)) {
  console.log('rag check skipped (infra not present)');
} else {
  const index = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
  const urls = [...new Set(index.docs.map((d) => d.url))].sort();
  assert.deepEqual([...ui].sort(), urls, 'venueSources.json is out of date: run node infra/scripts/venue-pack/build.mjs');
  for (const u of ui) assert.ok(new URL(u).protocol === 'https:' && !new URL(u).search, `bad venue url ${u}`);
  assert.ok(index.docs.every((d) => d.url && d.title && d.text), 'venue docs need url, title, text');
  assert.match(index.retrieved, /^\d{4}-\d{2}-\d{2}$/);
  console.log(`rag check OK (${index.docs.length} venue docs, ${ui.length} urls)`);
}
