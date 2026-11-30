// Side-by-side before/after images with Playwright (no extra deps). Usage: node compare.mjs
import { chromium } from '@playwright/test';
import fs from 'node:fs'; import path from 'node:path';
const names = fs.readdirSync('before/shots').filter((f) => f.endsWith('.png'));
fs.mkdirSync('compare', { recursive: true });
const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1100, height: 900 } });
const uri = (f) => 'data:image/png;base64,' + fs.readFileSync(f).toString('base64');
for (const n of names) {
  await p.setContent(`<body style="margin:0;background:#fff;display:flex;gap:16px;padding:16px;font:20px sans-serif;align-items:flex-start">
  <figure style="margin:0"><figcaption>Before</figcaption><img src="${uri('before/shots/' + n)}" style="height:880px;border:1px solid #888"></figure>
  <figure style="margin:0"><figcaption>After</figcaption><img src="${uri('after/shots/' + n)}" style="height:880px;border:1px solid #888"></figure></body>`);
  await p.waitForTimeout(100);
  await p.screenshot({ path: `compare/${n}`, fullPage: true });
}
await b.close(); console.log(names.length, 'comparisons');
