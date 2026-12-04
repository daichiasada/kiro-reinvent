// Photo layer cost on the real map tab (Issue #26), 412x915, signed in, WebGL via SwiftShader.
// Usage: APP_URL=http://localhost:4173 QA_EMAIL=.. QA_PASSWORD=.. node photomap-map-perf.mjs [photos=2000] [runs=3] [out.json]
// Compares: no photos / layer off, 2000 photos / layer off, 2000 photos / layer on. Reports map-ready time, long tasks and JS heap.
import { chromium } from '@playwright/test';
import { writeFileSync } from 'node:fs';

const N = Number(process.argv[2] ?? 2000);
const RUNS = Number(process.argv[3] ?? 3);
const OUT = process.argv[4];
const URL_ = process.env.APP_URL ?? 'https://d2bf5zclm989ck.cloudfront.net';
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-precise-memory-info', '--js-flags=--expose-gc'] });
const ctx = await browser.newContext({ viewport: { width: 412, height: 915 }, locale: 'ja-JP' });
await ctx.addInitScript(() => {
  window.__long = [];
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__long.push({ at: Math.round(e.startTime), ms: Math.round(e.duration) }); }).observe({ type: 'longtask', buffered: true }); } catch {}
});
const page = await ctx.newPage();
await page.goto(URL_);
await page.getByLabel('メールアドレス').fill(process.env.QA_EMAIL);
await page.getByLabel('パスワード', { exact: true }).fill(process.env.QA_PASSWORD);
await page.getByRole('button', { name: 'サインイン' }).click();
await page.getByTestId('nav-conv').waitFor();
// The timeline database is created when the tab first opens.
await page.getByTestId('nav-more').click();
await page.getByTestId('nav-timeline').click();
await page.getByTestId('timeline').waitFor();

async function seed(n) {
  await page.evaluate(async (N) => {
    const c = document.createElement('canvas'); c.width = 96; c.height = 96;
    const g = c.getContext('2d'); const im = g.createImageData(96, 96);
    for (let i = 0; i < im.data.length; i++) im.data[i] = i % 4 === 3 ? 255 : (Math.random() * 255) | 0;
    g.putImageData(im, 0, 0);
    const jpg = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.5));
    const open = (name) => new Promise((res, rej) => { const q = indexedDB.open(name); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    const put = (db, store, rows) => new Promise((res, rej) => { const tx = db.transaction(store, 'readwrite'); rows.forEach((r) => tx.objectStore(store).put(r)); tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); });
    const main = await open('retranslate'); const tl = await open('retranslate-timeline');
    const STEP = 60_000; const t0 = Math.floor((Date.now() - N * STEP) / STEP) * STEP; // spread over the last N minutes
    const fixes = []; for (let i = 0; i < N; i++) fixes.push({ ts: t0 + i * STEP, lat: 36.1 + (i % 50) * 0.001, lng: -115.17 + ((i / 50) | 0) * 0.001 });
    await put(tl, 'fixes', fixes);
    await put(main, 'reports', [{ id: 'pm-r', title: 'pm', createdAt: t0, updatedAt: t0 }]);
    const nCam = Math.round(N / 4);
    const entries = []; for (let i = 0; i < N - nCam; i++) entries.push({ id: 'pm-e' + i, reportId: 'pm-r', at: t0 + i * STEP + 5000, kind: 'photo', photo: jpg, caption: 'p' + i });
    await put(main, 'entries', entries);
    const cams = []; for (let i = 0; i < nCam; i++) cams.push({ id: 'pm-c' + i, at: t0 + (N - nCam + i) * STEP + 5000, image: jpg, thumb: jpg, width: 96, height: 96, boxes: [] });
    await put(main, 'camShots', cams);
  }, n);
}
async function unseed() {
  await page.evaluate(async () => {
    const open = (name) => new Promise((res, rej) => { const q = indexedDB.open(name); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    const clear = (db, store, pred) => new Promise((res) => { const tx = db.transaction(store, 'readwrite'); const s = tx.objectStore(store); const q = s.openCursor(); q.onsuccess = () => { const c = q.result; if (c) { if (pred(c.value)) c.delete(); c.continue(); } }; tx.oncomplete = () => res(); });
    const main = await open('retranslate'); const tl = await open('retranslate-timeline');
    await clear(main, 'entries', (v) => String(v.id).startsWith('pm-e'));
    await clear(main, 'camShots', (v) => String(v.id).startsWith('pm-c'));
    await clear(main, 'reports', (v) => v.id === 'pm-r');
    await clear(tl, 'fixes', () => true);
  });
}

async function measure(label, on) {
  const p = await ctx.newPage();
  await p.addInitScript((on) => { localStorage.setItem('photoMapOn', on ? '1' : '0'); localStorage.setItem('photoMapDay', 'all'); }, on);
  await p.goto(URL_);
  await p.getByTestId('nav-conv').waitFor();
  await p.waitForTimeout(1500);
  await p.evaluate(() => { window.__long.length = 0; window.gc?.(); });
  const h0 = await p.evaluate(() => performance.memory.usedJSHeapSize);
  const t0 = Date.now();
  await p.getByTestId('nav-more').click();
  await p.getByTestId('nav-map').click();
  await p.waitForFunction(() => !!window.__photoMapView, undefined, { timeout: 60_000 });
  const mapMs = Date.now() - t0;
  let pinsMs = null;
  if (on) {
    await p.waitForFunction(() => (window.__photoMapView.rendered().count ?? 0) > 0, undefined, { timeout: 60_000 });
    pinsMs = Date.now() - t0;
  }
  await p.waitForTimeout(1500);
  const r = await p.evaluate(() => { window.gc?.(); return { heap: performance.memory.usedJSHeapSize, long: window.__long.slice(), view: window.__photoMapView.rendered(), blobs: window.__photoMapStats?.fullBlobReads ?? 0 }; });
  await p.close();
  return { label, mapReadyMs: mapMs, pinsVisibleMs: pinsMs, longTasks: r.long.map((x) => x.ms), maxLongMs: Math.max(0, ...r.long.map((x) => x.ms)), heapDeltaMB: Math.round((r.heap - h0) / 1048576 * 10) / 10, features: r.view.count, fullBlobReads: r.blobs };
}

const out = [];
await unseed();
for (let i = 0; i < RUNS; i++) out.push(await measure('no photos, layer off', false));
await seed(N);
for (let i = 0; i < RUNS; i++) { out.push(await measure(`${N} photos, layer off`, false)); out.push(await measure(`${N} photos, layer on`, true)); }
await unseed();
const med = (a) => a.toSorted((x, y) => x - y)[Math.floor(a.length / 2)];
const summary = [...new Set(out.map((o) => o.label))].map((l) => {
  const g = out.filter((o) => o.label === l);
  return { label: l, runs: g.length, mapReadyMsMedian: med(g.map((o) => o.mapReadyMs)), pinsVisibleMsMedian: g[0].pinsVisibleMs === null ? null : med(g.map((o) => o.pinsVisibleMs)), maxLongTaskMs: Math.max(...g.map((o) => o.maxLongMs)), heapDeltaMBMedian: med(g.map((o) => o.heapDeltaMB)), fullBlobReads: Math.max(...g.map((o) => o.fullBlobReads)) };
});
const res = { viewport: '412x915', photos: N, summary, runs: out };
console.log(JSON.stringify(res, null, 2));
if (OUT) writeFileSync(OUT, JSON.stringify(res, null, 2));
await browser.close();
