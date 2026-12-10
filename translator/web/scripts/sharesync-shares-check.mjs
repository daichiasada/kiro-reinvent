// Asserts the owner-side rules of 同期するReadOnly共有 (src/lib/shareSync/shareItem.ts): the passcode is mandatory, only a salted hash
// is stored, the item has the shape the sync Lambda expects, and the viewer bundle sources import no AWS / database code.
// The viewer import check walks src/ref from its entry. After `vite build` it also greps dist/ref (see the end of the build chain).
// Usage: node scripts/sharesync-shares-check.mjs [--dist] (runs from npm run build).
import { rolldown } from 'rolldown';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const ok = (c, m) => { if (!c) { failures++; console.error('FAIL', m); } };

if (process.argv.includes('--dist')) {
  // Built viewer output: no AWS SDK, Amplify or database code in any file the /ref/ page loads.
  const html = join(root, 'dist/ref/index.html');
  ok(existsSync(html), 'dist/ref/index.html exists');
  const seen = new Set();
  const walk = (file) => {
    if (seen.has(file) || !existsSync(file)) return;
    seen.add(file);
    const src = readFileSync(file, 'utf8');
    for (const m of src.matchAll(/(?:from\s*|import\s*\(?\s*|src=|href=)["'](\/assets\/[^"']+\.js)["']/g)) walk(join(root, 'dist', m[1]));
    for (const m of src.matchAll(/["'](\.\/[^"']+\.js)["']/g)) walk(resolve(dirname(file), m[1]));
  };
  walk(html);
  const scripts = [...readFileSync(html, 'utf8').matchAll(/src="(\/assets\/[^"]+\.js)"/g)].map((m) => join(root, 'dist', m[1]));
  scripts.forEach(walk);
  ok(seen.size > 1, 'viewer entry script found');
  for (const f of seen) {
    if (!f.endsWith('.js')) continue;
    const t = readFileSync(f, 'utf8');
    ok(!/@aws-sdk|aws-amplify/.test(t), `${f}: no AWS SDK or Amplify code`);
    ok(!t.includes('PutObjectCommand') && !t.includes('DynamoDBClient') && !t.includes('indexedDB.open'), `${f}: no SDK commands or IndexedDB open`);
  }
  if (failures) process.exit(1);
  console.log(`sharesync-shares-check --dist ok (${seen.size} files)`);
  process.exit(0);
}

// ---- viewer source imports ----
const FORBIDDEN = /(@aws-sdk|aws-amplify|\/lib\/aws|\/lib\/db|\/lib\/backup|\/lib\/share\.|\/lib\/shareSync\/(publish|shares|aiToken\.)|\/lib\/timeline\/(actions|load|locLog)|\/lib\/trash|\/lib\/history|\/lib\/oplog\/db)/;
const visited = new Set();
const resolveImport = (from, spec) => {
  const base = resolve(dirname(from), spec);
  for (const c of [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), join(base, 'index.tsx')]) if (existsSync(c) && statSync(c).isFile()) return c;
  return undefined;
};
const crawl = (file) => {
  if (visited.has(file)) return;
  visited.add(file);
  const src = readFileSync(file, 'utf8');
  for (const m of src.matchAll(/(?:import|export)[^'"]*?from\s*['"]([^'"]+)['"]|import\s*['"]([^'"]+)['"]/g)) {
    const spec = m[1] ?? m[2];
    ok(!FORBIDDEN.test(spec) && !FORBIDDEN.test(`/${spec}`), `${file} imports ${spec}`);
    if (spec.startsWith('.')) {
      const r = resolveImport(file, spec);
      if (r) { ok(!FORBIDDEN.test(r), `${file} -> ${r} is forbidden in the viewer`); crawl(r); }
    }
  }
};
crawl(join(root, 'src/ref/main.tsx'));
ok(visited.size > 5, 'viewer import graph walked');
ok(![...visited].some((f) => /actions|db\.ts|aws\.ts/.test(f)), 'no mutating or database module in the viewer graph');

// ---- owner side: shares.ts rules (pure functions only; WebCrypto is available in Node) ----
const dir = mkdtempSync(join(process.env.RECO_TMP ?? tmpdir(), 'syncshares-'));
const entry = join(dir, 'entry.ts');
writeFileSync(entry, [`export { validateShareInput, buildShareItem, isActiveShareRow } from '${join(root, 'src/lib/shareSync/shareItem.ts')}';`].join('\n'));
const b = await rolldown({ input: entry, platform: 'node', logLevel: 'silent' });
await b.write({ file: join(dir, 's.mjs'), format: 'esm', codeSplitting: false });
let S;
try { S = await import(pathToFileURL(join(dir, 's.mjs')).href); } catch (e) { console.error('cannot load shares.ts in node:', e.message); process.exit(1); }
const now = Date.now();
ok(S.validateShareInput({ title: 't', passcode: '' }, now) !== null, 'empty passcode is rejected');
ok(S.validateShareInput({ title: 't', passcode: '12345' }, now) !== null, 'too short passcode is rejected');
ok(S.validateShareInput({ title: '', passcode: '123456' }, now) !== null, 'empty title is rejected');
ok(S.validateShareInput({ title: 't', passcode: '123456', expiresAt: now - 1 }, now) !== null, 'past expiry is rejected');
ok(S.validateShareInput({ title: 't', passcode: '123456', expiresAt: now + 1000 }, now) === null, 'valid input passes');
let threw = false;
try { await S.buildShareItem('id', 'sid', { title: 't', passcode: '' }, now); } catch { threw = true; }
ok(threw, 'buildShareItem refuses a missing passcode');
const item = await S.buildShareItem('us-west-2:abc', 'sid', { title: ' 出張 ', passcode: 'secret-pass-1' }, now);
ok(item.pk === 'us-west-2:abc' && item.sk === 'share:sid' && item.byShareId === 'sid' && item.title === '出張' && item.revoked === false, 'item keys and fields');
ok(typeof item.passHash === 'string' && item.passHash.length === 64 && typeof item.passSalt === 'string' && item.passIter === 600000, 'salted PBKDF2 hash stored');
ok(!JSON.stringify(item).includes('secret-pass-1'), 'plain passcode is never in the item');

// ---- expired and revoked shares do not trigger publishes (hasActiveShare) ----
ok(S.isActiveShareRow({ revoked: false }, now), 'a live share is active');
ok(S.isActiveShareRow({ revoked: false, expiresAt: now + 1000 }, now), 'a share before its expiry is active');
ok(!S.isActiveShareRow({ revoked: false, expiresAt: now - 1 }, now), 'an expired share is not active');
ok(!S.isActiveShareRow({ revoked: true }, now), 'a revoked share is not active');

if (failures) { console.error(`${failures} failure(s)`); process.exit(1); }
console.log('sharesync-shares-check ok');
