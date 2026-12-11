// Guards of the read-only app share (READONLY_APP_SHARE.md). Usage: node scripts/readonly-guard-check.mjs (runs from npm run build).
//  1. lib/readonly.ts: assertWritable throws only after setReadOnlyMode().
//  2. The read-only data layer (readonlySource.ts, SharedExtras.tsx) never reach the on-device database, AWS, Amplify, or any mutating module through their imports.
//  3. Every IndexedDB open helper and AWS credential getter calls the guard.
//  4. No service worker registration and no Cache API writes anywhere under src.
import { rolldown } from 'rolldown';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'src');
let failures = 0;
const fail = (m) => { failures++; console.error('FAIL', m); };
const ok = (c, m) => { if (!c) fail(m); };

// ---- 1. the flag ----
const dir = mkdtempSync(join(process.env.RECO_TMP ?? tmpdir(), 'roguard-'));
writeFileSync(join(dir, 'entry.ts'), `export * from '${join(src, 'lib/readonly.ts')}';`);
const b = await rolldown({ input: join(dir, 'entry.ts'), platform: 'node', logLevel: 'silent' });
await b.write({ file: join(dir, 'r.mjs'), format: 'esm', codeSplitting: false });
const R = await import(pathToFileURL(join(dir, 'r.mjs')).href);
let threw = false;
try { R.assertWritable('x'); } catch { threw = true; }
ok(!threw && R.isReadOnlyMode() === false, 'assertWritable must be a no-op before setReadOnlyMode()');
R.setReadOnlyMode();
try { R.assertWritable('x'); fail('assertWritable must throw after setReadOnlyMode()'); } catch (e) { ok(e.message === '閲覧専用のため実行できません', 'assertWritable message'); }
ok(R.isReadOnlyMode() === true, 'isReadOnlyMode after set');

// ---- 2. import graph ----
// TimelineView (reused as is) statically imports lib/aws, lib/events and timeline/actions, so the whole shell cannot be held to this rule.
// It is covered at run time by the guards in step 3. Only the files written for the read-only mode are held to it.
const FORBIDDEN_FILES = ['lib/db', 'lib/oplog/db', 'lib/timeline/locLog', 'lib/handson/db', 'lib/aws', 'lib/timeline/actions', 'lib/trash', 'lib/backup', 'lib/events', 'lib/history']
  .map((p) => join(src, p));
const FORBIDDEN_PKG = [/^@aws-sdk\//, /^aws-amplify(\/|$)/, /^@aws-amplify\//];
const ENTRIES = ['lib/shareSync/readonlySource.ts', 'views/SharedExtras.tsx']
  .map((p) => join(src, p)).filter(existsSync);
const resolveRel = (from, spec) => {
  const base = resolve(dirname(from), spec);
  for (const c of [base, base + '.ts', base + '.tsx', join(base, 'index.ts'), join(base, 'index.tsx')]) if (existsSync(c) && statSync(c).isFile()) return c;
  return null;
};
const IMPORT_RE = /(?:^|\n)\s*(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]|(?:^|\n)\s*import\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g;
const seen = new Map(); // file -> importer chain
const walk = (file, chain) => {
  if (seen.has(file)) return;
  seen.set(file, chain);
  const text = readFileSync(file, 'utf8');
  for (const m of text.matchAll(IMPORT_RE)) {
    const spec = m[1] ?? m[2] ?? m[3];
    if (FORBIDDEN_PKG.some((re) => re.test(spec))) { fail(`${relative(root, file)} imports forbidden package "${spec}" (via ${chain.join(' > ')})`); continue; }
    if (!spec.startsWith('.')) continue;
    const target = resolveRel(file, spec);
    if (!target) continue;
    const bad = FORBIDDEN_FILES.find((f) => target === f + '.ts' || target === f + '.tsx');
    if (bad) { fail(`${relative(root, file)} imports forbidden module "${spec}" (${relative(root, target)}), reached via ${chain.join(' > ')}`); continue; }
    walk(target, [...chain, relative(root, target)]);
  }
};
ok(ENTRIES.some((e) => e.endsWith('readonlySource.ts')), 'readonlySource.ts must exist');
for (const e of ENTRIES) walk(e, [relative(root, e)]);

// ---- 3. guard calls at the choke points ----
const needGuard = (file, pattern, label) => {
  const t = readFileSync(join(src, file), 'utf8');
  const i = t.search(pattern);
  if (i < 0) return fail(`${file}: cannot find ${label}`);
  const before = t.slice(Math.max(0, i - 200), i);
  ok(/assertWritable\(/.test(before), `${file}: ${label} must be preceded by assertWritable()`);
};
for (const f of ['lib/db.ts', 'lib/oplog/db.ts', 'lib/timeline/locLog.ts', 'lib/handson/db.ts']) needGuard(f, /indexedDB\.open\(/, 'indexedDB.open');
needGuard('lib/aws.ts', /await fetchAuthSession\(\);\n\s*if \(!credentials\)/, 'credentials getter');
needGuard('lib/aws.ts', /await fetchAuthSession\(\);\n\s*if \(!identityId\)/, 'myIdentityId');

// ---- 4. no service worker, no Cache API ----
const all = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? all(join(d, e.name)) : /\.(ts|tsx)$/.test(e.name) ? [join(d, e.name)] : []));
for (const f of all(src)) {
  const t = readFileSync(f, 'utf8');
  if (/serviceWorker\s*\.\s*register|caches\s*\.\s*open/.test(t)) fail(`${relative(root, f)} registers a service worker or opens the Cache API`);
}

if (failures) { console.error(`${failures} failure(s)`); process.exit(1); }
console.log(`readonly-guard-check ok (${seen.size} files in the read-only import graph)`);
