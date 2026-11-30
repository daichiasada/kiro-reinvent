// Resolves theme tokens in the real page (dark mode) and prints WCAG contrast ratios. Usage: node contrast.mjs
import { chromium } from '@playwright/test';
const b = await chromium.launch(); const p = await (await b.newContext()).newPage();
await p.goto(process.env.APP_URL ?? 'http://localhost:4173'); await p.waitForTimeout(1200);
const pairs = [
 ['text-primary','background-body','text'],['text-primary','background-surface','text'],['text-secondary','background-body','text'],['text-secondary','background-surface','text'],
 ['text-accent','background-body','text'],['text-accent','accent-muted','text (active tab)'],['text-accent','background-surface','text'],['on-accent','accent','text (primary button)'],
 ['text-error','background-surface','text'],['text-primary','accent-muted','text'],['text-disabled','background-surface','disabled (exempt)'],
 ['accent','background-body','UI 3:1'],['accent','background-surface','UI 3:1'],['border-emphasized','background-surface','UI 3:1 (input border)'],['icon-secondary','background-surface','UI 3:1'],['error','background-surface','UI 3:1'],['info','background-surface','UI 3:1'],['success','background-surface','UI 3:1'],['warning','background-surface','UI 3:1'],
];
const res = await p.evaluate((pairs) => {
  const probe = document.createElement('i'); document.body.appendChild(probe);
  const get = (n) => { probe.style.color = `var(--color-${n})`; const c = getComputedStyle(probe).color; const m = c.match(/[\d.]+/g).map(Number); return m.slice(0,3); };
  const L = ([r,g,b]) => { const f = (v) => { v/=255; return v<=0.03928? v/12.92 : ((v+0.055)/1.055)**2.4; }; return 0.2126*f(r)+0.7152*f(g)+0.0722*f(b); };
  const hex = (a) => '#' + a.map((v) => Math.round(v).toString(16).padStart(2,'0')).join('');
  return pairs.map(([fg,bg,use]) => { const a=get(fg), c=get(bg); const l1=L(a), l2=L(c); const r=(Math.max(l1,l2)+0.05)/(Math.min(l1,l2)+0.05); return {fg,bg,use,fgHex:hex(a),bgHex:hex(c),ratio:+r.toFixed(2)}; });
}, pairs);
for (const r of res) console.log(`| ${r.fg} ${r.fgHex} | ${r.bg} ${r.bgHex} | ${r.use} | ${r.ratio} |`);
await b.close();
