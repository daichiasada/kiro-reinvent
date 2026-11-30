// Probe: does the public re:Invent catalog expose per-session URLs/IDs or code-search deep links?
// Headless Chromium, 1.5 s between requests, no login or bot-protection bypass, minimal access.
// Usage: node scripts/probe-catalog-links.mjs [CODE]   (writes ../.scratch-probe/ output under OUT_DIR, default /tmp)
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(here, '../../qa/package.json'));
const { chromium } = require('playwright');

const CATALOG = 'https://registration.awsevents.com/flow/awsevents/reinvent2026/eventcatalog/page/eventcatalog';
const OUT = process.env.OUT_DIR ?? '/projects/sandbox/.scratch/probe';
const CODE = process.argv[2] ?? 'AIM301';
const wait = (p) => p.waitForTimeout(1500);
fs.mkdirSync(OUT, { recursive: true });

const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1280, height: 900 } });
let hdr;
const apiUrls = [];
p.on('request', (r) => {
  if (r.url().includes('/api/')) apiUrls.push(`${r.method()} ${r.url()}`);
  if (r.url().includes('/api/sessions') && !hdr) hdr = r.headers();
});
const report = { retrievedAt: new Date().toISOString(), code: CODE };

await p.goto(CATALOG, { waitUntil: 'networkidle', timeout: 60000 });
await p.waitForTimeout(4000);
report.apiUrls = apiUrls;
report.finalUrl = p.url();
await p.screenshot({ path: path.join(OUT, 'catalog-top.png') });

// (a) JSON: one page only.
if (hdr) {
  const keep = { rfapiprofileid: hdr.rfapiprofileid, rfwidgetid: hdr.rfwidgetid, 'content-type': hdr['content-type'] };
  const r = await p.evaluate(async ({ keep, code }) => {
    const res = await fetch('https://catalog.awsevents.com/api/sessions', { method: 'POST', headers: keep, body: `type=session&browserTimezone=Africa%2FAbidjan&catalogDisplay=list&search=${encodeURIComponent(code)}&from=0` });
    return { s: res.status, j: await res.json() };
  }, { keep, code: CODE });
  const sec = r.j.sectionList?.[0] ?? r.j;
  const items = sec.items ?? [];
  report.json = { status: r.s, total: sec.total ?? r.j.totalSearchItems, topKeys: Object.keys(r.j), itemCount: items.length, itemKeys: items[0] ? Object.keys(items[0]) : [] };
  report.sampleItem = items[0] ?? null;
  const urlish = [];
  const walk = (o, pre) => {
    if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) walk(v, `${pre}.${k}`);
    else if (/url|link|href|slug|id$/i.test(pre) || (typeof o === 'string' && /^https?:/.test(o))) urlish.push(`${pre}=${String(o).slice(0, 120)}`);
  };
  if (items[0]) walk(items[0], 'item');
  report.urlishFields = urlish;
}
await wait(p);

// (b) deep links: open each candidate and check whether the code is shown in the result.
const candidates = [
  `${CATALOG}?search=${CODE}`,
  `${CATALOG}?search.sessiontype=&search=${CODE}`,
  `${CATALOG}#/search/${CODE}`,
  `${CATALOG}?q=${CODE}`,
];
report.deepLinks = [];
for (const url of candidates) {
  const q = await b.newPage({ viewport: { width: 1280, height: 900 } });
  await q.goto(url, { waitUntil: 'networkidle', timeout: 60000 }).catch(() => {});
  await q.waitForTimeout(4000);
  const text = await q.evaluate(() => document.body.innerText);
  const input = await q.evaluate(() => [...document.querySelectorAll('input')].map((i) => i.value).filter(Boolean));
  const count = (text.match(new RegExp(CODE, 'g')) ?? []).length;
  const other = (text.match(/\b[A-Z]{3}\d{3}\b/g) ?? []).filter((c) => c !== CODE).length;
  report.deepLinks.push({ url, finalUrl: q.url(), codeMentions: count, otherCodes: other, inputValues: input });
  await q.screenshot({ path: path.join(OUT, `deep-${candidates.indexOf(url)}.png`) });
  await q.close();
  await wait(p);
}
// Links inside the results: do cards link anywhere?
const hrefs = await p.evaluate(() => [...document.querySelectorAll('a[href]')].map((a) => a.href).filter((h) => /session|catalog/i.test(h)).slice(0, 10));
report.topPageSessionHrefs = hrefs;
fs.writeFileSync(path.join(OUT, 'probe.json'), JSON.stringify(report, null, 1));
console.log(JSON.stringify({ ...report, sampleItem: report.sampleItem ? '(see probe.json)' : null }, null, 1));
await b.close();
