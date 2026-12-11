// Asserts the TEMPORARY /orient/ CloudFront rewrite and its wiring in the stack. Usage: npx tsx scripts/orient-check.ts (runs from npm run check)
import { readFileSync } from 'node:fs';
import { ORIENT_REWRITE_CODE } from '../lib/orient-rewrite';

let failures = 0;
const ok = (c: boolean, m: string) => { if (!c) { failures++; console.error('FAIL', m); } };

const load = (code: string) => new Function(`${code}; return handler;`)() as (e: any) => any;
const run = (code: string, uri: string) => load(code)({ request: { uri } });
const handler = (uri: string) => run(ORIENT_REWRITE_CODE, uri);

const r = handler('/orient');
ok(r.statusCode === 301 && r.headers?.location?.value === '/orient/', '/orient -> 301 /orient/');
ok(handler('/orient/').uri === '/orient/index.html', '/orient/ -> index.html');
ok(handler('/orient/anything').uri === '/orient/index.html', '/orient/anything -> index.html');
ok(handler('/orient/index.html').uri === '/orient/index.html', '/orient/index.html unchanged');
ok(handler('/orient/assets/a-1.js').uri === '/orient/assets/a-1.js', 'files with a dot pass through');
for (const u of ['/', '/voice/', '/ref/x', '/orientation', '/assets/a.js']) {
  const o = handler(u);
  ok(o.statusCode === undefined && o.uri === u, `unrelated uri unchanged: ${u}`);
}

// Stack wiring (source text): import, function, both behaviors, voice function untouched.
const stack = readFileSync(new URL('../lib/translator-stack.ts', import.meta.url), 'utf8');
ok(/import \{ ORIENT_REWRITE_CODE \} from '\.\/orient-rewrite'/.test(stack), 'stack imports ORIENT_REWRITE_CODE');
ok(stack.includes("'OrientRewrite'") && stack.includes('fromInline(ORIENT_REWRITE_CODE)'), 'stack defines OrientRewrite from ORIENT_REWRITE_CODE');
ok(stack.includes("'/orient': {") && stack.includes("'/orient/*': {"), "stack defines '/orient' and '/orient/*' behaviors");
ok((stack.match(/function: orientRewrite/g) ?? []).length === 2, 'both /orient behaviors use orientRewrite');
ok(stack.includes("uri === '/voice'"), 'legacy /voice rewrite handling still in the stack');
ok(!stack.includes("'RefRewrite'") && !stack.includes("'ShareRewrite'") && !stack.includes("'/ref/*'"), 'retired /share/ and /ref/ rewrites and behaviors are gone');
ok(!ORIENT_REWRITE_CODE.includes('/voice') && !ORIENT_REWRITE_CODE.includes('/ref'), 'orient code does not touch other apps');

if (failures) { console.error(`${failures} failed`); process.exit(1); }
console.log('orient-check: ok');
