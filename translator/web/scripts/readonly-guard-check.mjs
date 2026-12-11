// Guards of the read-only app share (READONLY_APP_SHARE.md). Usage: node scripts/readonly-guard-check.mjs (runs from npm run build).
//  1. lib/readonly.ts: assertWritable throws only after setReadOnlyMode().
//  2. The read-only data layer (readonlySource.ts, sharedShim.ts) never reach the on-device database, AWS, Amplify, or any mutating module through their imports.
//  3. Every IndexedDB open helper and AWS credential getter calls the guard.
//  5. The shared entry (main.tsx -> SharedApp) never reaches App.tsx, and main.tsx does not import it statically.
//  6. Every mutation / device control (test ID or component) reachable from the shared entry sits under a read-only guard.
//  7. The shared screen has no presentation of its own: conversation and captions details go through ConvBody / OpDetail, as for the owner.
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
const ENTRIES = ['lib/shareSync/readonlySource.ts', 'views/sharedShim.ts']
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
    if (/^\s*(import|export)\s+type\b/.test(m[0])) continue; // type-only imports are erased at build time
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
ok(ENTRIES.some((e) => e.endsWith('sharedShim.ts')), 'views/sharedShim.ts must exist');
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

// ---- 5. the shared path never reaches App.tsx ----
const sharedApp = join(src, 'views/SharedApp.tsx');
ok(existsSync(sharedApp), 'views/SharedApp.tsx must exist');
const reach = new Set();
const reachWalk = (file) => {
  if (reach.has(file)) return;
  reach.add(file);
  for (const m of readFileSync(file, 'utf8').matchAll(IMPORT_RE)) {
    const spec = m[1] ?? m[2] ?? m[3];
    if (!spec?.startsWith('.')) continue;
    const target = resolveRel(file, spec);
    if (target) reachWalk(target);
  }
};
if (existsSync(sharedApp)) reachWalk(sharedApp);
ok(!reach.has(join(src, 'App.tsx')), 'the shared entry (SharedApp) must not reach App.tsx');
const mainText = readFileSync(join(src, 'main.tsx'), 'utf8');
ok(!/^\s*import\s[^;]*from\s*['"]\.\/App['"]/m.test(mainText), 'main.tsx must not import ./App statically');
ok(/import\(\s*['"]\.\/views\/SharedApp['"]\s*\)/.test(mainText), 'main.tsx must load SharedApp with a dynamic import');
ok(mainText.indexOf('setReadOnlyMode()') >= 0 && mainText.indexOf('setReadOnlyMode()') < mainText.indexOf("import('./views/SharedApp')"), 'main.tsx must call setReadOnlyMode() before loading SharedApp');

// ---- 6. mutation and device controls are under a read-only guard ----
// A control passes when its own line, or any enclosing line (walking up by indentation), holds a read-only condition.
// Every file the shared entry reaches is checked (a new file cannot slip a control in), not only the two timeline files.
const MUTATION_IDS = ['tl-add', 'tl-report-open', 'tl-share-open', 'tl-show-ops', 'tl-export-open', 'tl-show-hidden', 'tl-open-map', 'tl-open-own', 'tl-hide', 'tl-unhide', 'tl-delete', 'tl-edit-save', 'tl-time-save', 'tl-attach', 'tl-detach', 'tl-cover-set', 'tl-ai-run', 'tl-attended', 'tl-skipped', 'tl-op-open-subs'];
// Controls of the operation-detail branches that the share never reaches: OpDetail returns before them (checked in step 7).
const OP_BRANCH_IDS = ['tl-op-open-conv', 'tl-op-open-events', 'tl-op-open-reco', 'tl-op-open-memo-report', 'tl-op-open-standby', 'tl-op-open-memo'];
const MUTATION_COMPONENTS = ['MakeSummary', 'SummaryBatch', 'RunSessionLink', 'OverlayIconButton', 'TimelineReport', 'TimelineShare', 'TimelineExport', 'RecordSwitch'];
const GUARD = /!readOnly|!imported|!shared|\beditable\b|\bmapTarget\b|\bownTarget\b/;
const indent = (l) => l.match(/^\s*/)[0].length;
const guardedAt = (lines, i) => {
  let guarded = GUARD.test(lines[i]);
  let want = indent(lines[i]);
  for (let j = i - 1; j >= 0 && !guarded && want > 0; j--) {
    if (!lines[j].trim() || indent(lines[j]) >= want) continue;
    want = indent(lines[j]);
    if (GUARD.test(lines[j])) guarded = true;
  }
  return guarded;
};
let controlsSeen = 0;
for (const f of [...reach].filter((x) => x.endsWith('.tsx'))) {
  const rel = relative(src, f);
  const lines = readFileSync(f, 'utf8').split('\n');
  lines.forEach((line, i) => {
    for (const id of MUTATION_IDS) {
      if (!line.includes(`data-testid="${id}"`)) continue;
      controlsSeen++;
      ok(guardedAt(lines, i), `${rel}:${i + 1}: mutation control ${id} is not under a !readOnly / !imported / !shared / editable guard`);
    }
    for (const c of MUTATION_COMPONENTS) {
      if (!line.includes(`<${c}`) || /^\s*(export\s+)?function\s/.test(line)) continue;
      controlsSeen++;
      ok(guardedAt(lines, i), `${rel}:${i + 1}: <${c}> is not under a !readOnly / !imported / !shared guard`);
    }
  });
}
ok(controlsSeen >= 20, `expected to find the mutation controls in the shared path (found ${controlsSeen})`);
const tlDetailText = readFileSync(join(src, 'views/TimelineDetail.tsx'), 'utf8');
ok(/const mapTarget = readOnly \? null :/.test(tlDetailText) && /const ownTarget = readOnly \? null :/.test(tlDetailText), 'TimelineDetail: mapTarget and ownTarget must be null when read-only');

// ---- 7. no presentation of its own for the shared screen ----
const viewFiles = readdirSync(join(src, 'views')).filter((n) => /^shared/i.test(n));
ok(viewFiles.every((n) => ['SharedApp.tsx', 'sharedShim.ts', 'shared.css'].includes(n)), `views/ has a shared-only presentation file: ${viewFiles.join(', ')}`);
for (const f of all(src)) if (/data-testid="tl-shared/.test(readFileSync(f, 'utf8'))) fail(`${relative(root, f)} has a tl-shared* test ID (a separate shared presentation)`);
const tlViewText = readFileSync(join(src, 'views/TimelineView.tsx'), 'utf8');
ok(/<TimelineDetail[^>]*?\bdata=\{imported \? null : data\}/s.test(tlViewText), 'TimelineView must give ItemDetail the shim data in shared mode (data={imported ? null : data}), not null');
ok(/useState\(!!shared \|\| showOpsPref\)/.test(tlViewText), 'TimelineView must show operation items in shared mode (showOps starts true)');
const dLines = tlDetailText.split('\n');
const convAt = dLines.findIndex((l) => l.includes('<ConvBody'));
ok(convAt > 0, 'TimelineDetail must render <ConvBody>');
if (convAt > 0) {
  const gate = dLines.slice(Math.max(0, convAt - 1), convAt + 1).join('\n');
  ok(/\bdata\b/.test(gate) && !/readOnly|shared/.test(gate), 'TimelineDetail: <ConvBody> must be gated on data only, so the shared path renders it too');
}
const opAt = dLines.findIndex((l) => l.includes('<OpDetail'));
ok(opAt > 0 && /sharedCaption/.test(dLines[opAt]) && !/!readOnly/.test(dLines[opAt]), 'TimelineDetail: <OpDetail> must also render for shared captions (sharedCaption) and not be gated on !readOnly');
ok(!/SharedExtras/.test(tlDetailText), 'TimelineDetail must not use SharedExtras');
const opsText = readFileSync(join(src, 'views/TimelineOps.tsx'), 'utf8');
const iShared = opsText.indexOf('if (sharedCaption && item.kind');
const iNoR = opsText.indexOf('if (!r) return null;');
ok(iShared > 0 && iNoR > iShared, 'TimelineOps: OpDetail must return the shared captions body, then `if (!r) return null`, before any other branch');
const cb = opsText.slice(opsText.indexOf('function CaptionsBody'));
ok(cb.indexOf('if (shared) return;') > 0 && cb.indexOf('if (shared) return;') < cb.indexOf('getCaptionText('), 'TimelineOps: CaptionsBody must not read the on-device caption text when it has shared text');
for (const id of OP_BRANCH_IDS) {
  const k = opsText.indexOf(`data-testid="${id}"`);
  ok(k < 0 || k > iNoR, `TimelineOps: ${id} must come after the \`if (!r) return null\` early return`);
}

if (failures) { console.error(`${failures} failure(s)`); process.exit(1); }
console.log(`readonly-guard-check ok (${seen.size} files in the read-only import graph)`);
