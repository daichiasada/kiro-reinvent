// Photo map data-layer cost (Issue #26). No sign-in and no deployed app needed: bundles
// web/src/lib/photomap/{load,thumbs}.ts, serves it from localhost, seeds IndexedDB and measures at 412x915.
// Usage: node photomap-perf.mjs [photos=2000] [out.json]
import { chromium } from '@playwright/test';
import { rolldown } from '../web/node_modules/rolldown/dist/index.mjs';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';

const N = Number(process.argv[2] ?? 2000);
const OUT = process.argv[3];
const web = join(dirname(fileURLToPath(import.meta.url)), '../web/src/lib');
const dir = mkdtempSync(join(tmpdir(), 'pmperf-'));
writeFileSync(join(dir, 'entry.ts'), [
  `export * from '${web}/photomap/load.ts';`,
  `export * from '${web}/photomap/thumbs.ts';`,
  `export { saveEntry } from '${web}/db.ts';`,
].join('\n'));
const b = await rolldown({ input: join(dir, 'entry.ts'), platform: 'browser', logLevel: 'silent' });
await b.write({ file: join(dir, 'pm.js'), format: 'iife', name: 'PM', codeSplitting: false });
const js = readFileSync(join(dir, 'pm.js'));
const server = http.createServer((req, res) => {
  if (req.url === '/pm.js') { res.setHeader('content-type', 'text/javascript'); res.end(js); return; }
  res.setHeader('content-type', 'text/html'); res.end('<!doctype html><title>pm</title><body>pm</body>');
}).listen(0);
const url = `http://localhost:${server.address().port}/`;

const browser = await chromium.launch({ args: ['--enable-precise-memory-info', '--js-flags=--expose-gc'] });
const ctx = await browser.newContext({ viewport: { width: 412, height: 915 } });
const page = await ctx.newPage();
await page.goto(url);
await page.addScriptTag({ url: '/pm.js' });
await page.evaluate(() => {
  window.__long = [];
  new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__long.push(Math.round(e.duration)); }).observe({ type: 'longtask', buffered: true });
});

const measure = (label) => page.evaluate(async (label) => {
  const heap = () => { window.gc?.(); return Math.round(performance.memory.usedJSHeapSize / 1024 / 1024 * 10) / 10; };
  window.__long.length = 0;
  const h0 = heap();
  const t0 = performance.now();
  const r = await PM.loadPhotoPoints();
  const ms = Math.round(performance.now() - t0);
  const out = { label, loadMs: ms, total: r.total, located: r.located, pins: r.points.length, capped: r.capped, longTasks: [...window.__long], heapBeforeMB: h0, heapAfterMB: heap(), fullBlobReads: window.__photoMapStats.fullBlobReads };
  return out;
}, label);

const results = [];
await page.evaluate(() => PM.loadPhotoPoints()); // opens (and creates) both databases
results.push(await measure('baseline (no photos)'));

await page.evaluate(async (N) => {
  const c = document.createElement('canvas'); c.width = 96; c.height = 96;
  const g = c.getContext('2d'); const im = g.createImageData(96, 96);
  for (let i = 0; i < im.data.length; i++) im.data[i] = i % 4 === 3 ? 255 : (Math.random() * 255) | 0;
  g.putImageData(im, 0, 0);
  const jpg = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.5));
  window.__jpgBytes = jpg.size;
  const open = (name) => new Promise((res, rej) => { const q = indexedDB.open(name); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
  const put = (db, store, rows) => new Promise((res, rej) => {
    const tx = db.transaction(store, 'readwrite'); rows.forEach((r) => tx.objectStore(store).put(r));
    tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error);
  });
  const main = await open('retranslate'); const tl = await open('retranslate-timeline');
  const t0 = Date.UTC(2026, 10, 30, 17, 0, 0);
  const STEP = 60_000;
  const fixes = []; for (let i = 0; i < N; i++) fixes.push({ ts: t0 + i * STEP, lat: 36.1 + (i % 50) * 0.001, lng: -115.17 + ((i / 50) | 0) * 0.001 });
  await put(tl, 'fixes', fixes);
  await put(main, 'reports', [{ id: 'pm-r', title: 'pm', createdAt: t0, updatedAt: t0 }]);
  const nCam = Math.round(N / 4);
  const entries = []; for (let i = 0; i < N - nCam; i++) entries.push({ id: 'pm-e' + i, reportId: 'pm-r', at: t0 + i * STEP + 5000, kind: 'photo', photo: jpg, caption: 'p' + i });
  await put(main, 'entries', entries);
  const cams = []; for (let i = 0; i < nCam; i++) cams.push({ id: 'pm-c' + i, at: t0 + (N - nCam + i) * STEP + 5000, image: jpg, thumb: jpg, width: 96, height: 96, boxes: [] });
  await put(main, 'camShots', cams);
}, N);
const seedBytes = await page.evaluate(() => window.__jpgBytes);
results.push(await measure(`seeded ${N} located photos (~${(seedBytes / 1024).toFixed(1)} KB each)`));
results.push(await measure(`seeded ${N} again (warm)`));

// thumbnails: 80 distinct refs, then re-request the 20 newest; counts blob reads and revoked URLs.
const thumbs = await page.evaluate(async () => {
  const r = await PM.loadPhotoPoints();
  const refs = r.metas.filter((p) => p.source === 'entry').slice(0, 80);
  const t0 = performance.now();
  for (const p of refs) await PM.getThumb({ source: p.source, id: p.id });
  const ms = Math.round(performance.now() - t0);
  const afterFirst = { ...window.__photoMapStats };
  for (const p of refs.slice(-20)) await PM.getThumb({ source: p.source, id: p.id });
  return { requested: refs.length, ms, afterFirst, afterRepeat: { ...window.__photoMapStats } };
});
console.log(JSON.stringify({ viewport: '412x915', photos: N, results, thumbs }, null, 2));
if (OUT) writeFileSync(OUT, JSON.stringify({ viewport: '412x915', photos: N, results, thumbs }, null, 2));
// Map tab measurement (layer off vs on, signed in) lives in photomap-map-perf.mjs.
await browser.close(); server.close();
