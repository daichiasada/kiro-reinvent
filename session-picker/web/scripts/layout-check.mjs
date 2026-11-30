// Build-time check: styles.css must not bring back layouts that broke the page before.
// Rules (screen media only; @media print is skipped):
//  1. A grid/page region (.top .side .main .foot or anything with grid-area) must not be position sticky/fixed:
//     a sticky side panel overlapped the footer on short viewports (Windows at 125-150% zoom).
//  2. No rule may combine max-height/max-block-size with overflow auto/scroll/hidden: that makes a panel scroll
//     inside the page, and the panel's own scrollbar hides content. Opt out with a `/* allow-scroll */` comment in the rule.
//     Exception, deliberately narrow: the chat panel. A rule whose selector list is exactly `.chat-panel` may be sticky/fixed
//     when its body carries a `/* allow-panel */` comment. Any other region with that comment still fails, and an unmarked
//     `.chat-panel` fails. The panel is its own grid column, so it cannot overlap the footer.
//  3. No raw px except 1px/2px hairlines, and no hex colors: spacing and color come from Astryx tokens.
// LAYOUT_CSS=<file> checks another stylesheet. Run `node scripts/layout-check.mjs --self-test` to confirm each rule still catches its bad case.
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const REGIONS = new Set(['.top', '.side', '.main', '.foot', '.page', '.workspace', '.chat-panel']);

/** Flat list of { media, selector, body } from a CSS string (enough for this project's hand-written stylesheet). */
function rules(css) {
  const out = [];
  const src = css.replace(/\/\*(?!\s*allow-(?:scroll|panel))[\s\S]*?\*\//g, '');
  let i = 0;
  const walk = (media, end) => {
    while (i < end) {
      const open = src.indexOf('{', i);
      if (open < 0 || open >= end) return;
      const head = src.slice(i, open).trim();
      let depth = 1, j = open + 1;
      while (j < src.length && depth) depth += src[j] === '{' ? 1 : src[j] === '}' ? -1 : 0, j++;
      if (head.startsWith('@media')) {
        i = open + 1;
        walk(`${media} ${head}`.trim(), j - 1);
      } else out.push({ media, selector: head, body: src.slice(open + 1, j - 1) });
      i = j;
    }
  };
  walk('', src.length);
  return out;
}

export function check(css) {
  const problems = [];
  for (const r of rules(css)) {
    if (/\bprint\b/.test(r.media)) continue;
    const where = `${r.media ? r.media + ' ' : ''}${r.selector}`;
    const decl = (p) => new RegExp(`(?:^|[;\\s])${p}\\s*:\\s*([^;]+)`).exec(r.body)?.[1].trim();
    const pos = decl('position');
    const isRegion = r.selector.split(',').some((s) => REGIONS.has(s.trim())) || decl('grid-area');
    const panelOptOut = /allow-panel/.test(r.body) && r.selector.split(',').every((s) => s.trim() === '.chat-panel');
    if (isRegion && pos && /sticky|fixed/.test(pos) && !panelOptOut) problems.push(`${where}: page region is position ${pos} (overlaps the footer on short viewports)`);
    const maxH = decl('max-height') ?? decl('max-block-size');
    const ov = decl('overflow-y') ?? decl('overflow');
    if (maxH && ov && /auto|scroll|hidden/.test(ov) && !/allow-scroll/.test(r.body)) problems.push(`${where}: max-height with overflow ${ov} (content scrolls or is cut inside the panel)`);
    for (const m of r.body.matchAll(/(?<![\w-])(\d*\.?\d+)px\b/g)) if (!['1', '2'].includes(m[1])) problems.push(`${where}: raw ${m[0]} (use a spacing token)`);
    for (const m of r.body.matchAll(/#[0-9a-fA-F]{3,8}\b/g)) problems.push(`${where}: raw color ${m[0]} (use a color token)`);
  }
  return problems;
}

const BAD = {
  sticky: '.side { grid-area: side; position: sticky; top: var(--spacing-4); }',
  scroll: '.side { max-height: calc(100dvh - var(--spacing-8)); overflow-y: auto; }',
  panel: '.chat-panel { position: sticky; top: 0; height: 100dvh; }',
  otherPanel: '.side { position: sticky; top: 0; /* allow-panel */ }',
  px: '.cand { padding: 12px; }',
  hex: '.cand { color: #fff; }',
};

if (process.argv.includes('--self-test')) {
  for (const [k, css] of Object.entries(BAD)) {
    if (!check(css).length) throw new Error(`layout-check self-test: rule "${k}" did not catch: ${css}`);
  }
  if (check('@media print { .side { position: fixed; max-height: 1px; overflow: hidden; } }').length) throw new Error('layout-check self-test: print rules must be skipped');
  if (check('.chat-panel { /* allow-panel */ position: sticky; top: 0; height: 100dvh; }').length) throw new Error('layout-check self-test: allow-panel opt out ignored for .chat-panel');
  if (check('.chat-panel, .side { /* allow-panel */ position: fixed; }').length === 0) throw new Error('layout-check self-test: allow-panel must not cover other regions');
  if (check('.list { max-height: var(--spacing-8); overflow: auto; /* allow-scroll */ }').length) throw new Error('layout-check self-test: allow-scroll opt out ignored');
  console.log('layout-check self-test: OK');
}

const problems = check(readFileSync(process.env.LAYOUT_CSS ?? join(root, 'src/styles.css'), 'utf8'));
if (problems.length) {
  console.error('layout-check: FAIL\n  ' + problems.join('\n  '));
  process.exit(1);
}
console.log('layout-check: OK (no sticky regions, no panel scroll, no raw px or hex)');
