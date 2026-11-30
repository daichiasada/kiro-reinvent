// Cold-cache initial paint measurement (Pixel 7, signed-out sign-in screen and signed-in shell).
// Usage: node measure-paint.mjs <out.json> [signedIn]
import { chromium, devices } from '@playwright/test';
import fs from 'node:fs';
const url = process.env.APP_URL ?? 'https://d2bf5zclm989ck.cloudfront.net';
const out = process.argv[2];
const signedIn = process.argv[3] === 'signedIn';
const browser = await chromium.launch();
async function run(storageState) {
  const ctx = await browser.newContext({ ...devices['Pixel 7'], locale: 'ja-JP', storageState });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  let bytes = 0, reqs = 0;
  cdp.on('Network.loadingFinished', (e) => { bytes += e.encodedDataLength; reqs++; });
  await page.addInitScript(() => {
    window.__m = { lcp: 0 };
    new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__m.lcp = e.startTime; }).observe({ type: 'largest-contentful-paint', buffered: true });
  });
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForTimeout(4000);
  const m = await page.evaluate(() => {
    const fcp = performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? 0;
    const nav = performance.getEntriesByType('navigation')[0];
    return { fcpMs: Math.round(fcp), lcpMs: Math.round(window.__m.lcp), loadMs: Math.round(nav.loadEventEnd) };
  });
  await ctx.close();
  return { ...m, transferBytes: bytes, requests: reqs };
}
const runs = [];
for (let i = 0; i < 3; i++) runs.push(await run(signedIn ? '.auth/state.json' : undefined));
const med = (k) => runs.map((r) => r[k]).sort((a, b) => a - b)[1];
const res = { url, device: 'Pixel 7', cache: 'disabled (cold)', screen: signedIn ? 'signed-in shell' : 'sign-in', runs, median: { fcpMs: med('fcpMs'), lcpMs: med('lcpMs'), loadMs: med('loadMs'), transferBytes: med('transferBytes'), requests: med('requests') } };
fs.writeFileSync(out, JSON.stringify(res, null, 1));
console.log(JSON.stringify(res.median));
await browser.close();
