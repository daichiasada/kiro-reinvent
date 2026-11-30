import { chromium } from '/projects/sandbox/reinvent-translator/qa/node_modules/playwright/index.mjs';
import fs from 'node:fs';
const b = await chromium.launch(); const p = await b.newPage();
let hdr;
p.on('request', r => { if(r.url().includes('/api/sessions') && !hdr) hdr = r.headers(); });
await p.goto('https://registration.awsevents.com/flow/awsevents/reinvent2026/eventcatalog/page/eventcatalog',{waitUntil:'networkidle',timeout:60000});
await p.waitForTimeout(4000);
const keep = { rfapiprofileid: hdr.rfapiprofileid, rfwidgetid: hdr.rfwidgetid, 'content-type': hdr['content-type'] };
const all = []; let total = Infinity;
for (let from = 0; from < total; from += 50) {
  const r = await p.evaluate(async ({ from, keep }) => {
    const res = await fetch('https://catalog.awsevents.com/api/sessions', { method: 'POST', headers: keep, body: `type=session&browserTimezone=Africa%2FAbidjan&catalogDisplay=list&from=${from}` });
    return { s: res.status, j: await res.json() };
  }, { from, keep });
  if (r.s !== 200) { console.log('status', r.s, 'at', from); break; }
   const sec = r.j.sectionList?.[0] ?? r.j; total = sec.total ?? r.j.totalSearchItems; all.push(...sec.items);
  process.stdout.write(`${from} `);
  await p.waitForTimeout(1500);
}
fs.writeFileSync('catalog-raw.json', JSON.stringify({ retrievedAt: new Date().toISOString(), total, items: all }));
console.log('\ncollected', all.length, 'of', total);
await b.close();
