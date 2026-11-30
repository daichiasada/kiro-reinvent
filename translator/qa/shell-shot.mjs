// Screenshot the 412x915 shell (and the tab bar area) using the saved sign-in state. Usage: node shell-shot.mjs <out.png>
import { chromium, devices } from '@playwright/test';
const b = await chromium.launch();
const c = await b.newContext({ ...devices['Pixel 7'], viewport: { width: 412, height: 915 }, locale: 'ja-JP', storageState: '.auth/state.json' });
const p = await c.newPage();
await p.goto(process.env.APP_URL ?? 'https://d2bf5zclm989ck.cloudfront.net');
await p.waitForTimeout(3500);
await p.screenshot({ path: process.argv[2] });
const r = await p.evaluate(() => {
  const nav = document.querySelector('nav'); const bs = [...nav.querySelectorAll('button')].map((x) => { const r = x.getBoundingClientRect(); return { t: (x.getAttribute('aria-label') || x.textContent || '').trim().slice(0, 8), l: Math.round(r.left), r: Math.round(r.right), w: Math.round(r.width), h: Math.round(r.height) }; });
  return { navScrollW: nav.scrollWidth, navClientW: nav.clientWidth, bs };
});
console.log(JSON.stringify(r)); await b.close();
