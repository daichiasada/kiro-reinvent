// Asserts the owner-side rules of 同期するReadOnly共有 (src/lib/shareSync/shareItem.ts): the passcode is mandatory, only a salted hash
// is stored, and the item has the shape the sync Lambda expects. (The import-graph rules of the read-only viewer live in readonly-guard-check.mjs.)
// With --dist (after `vite build`) it asserts the retired /ref/ and /share/ bundles are not emitted.
// Usage: node scripts/sharesync-shares-check.mjs [--dist] (runs from npm run build).
import { rolldown } from 'rolldown';
import { mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const ok = (c, m) => { if (!c) { failures++; console.error('FAIL', m); } };

if (process.argv.includes('--dist')) {
  // The /ref/ and /share/ bundles are retired: the build must not emit them, and the main page must stay the only entry that serves a share.
  ok(!existsSync(join(root, 'dist/ref')), 'dist/ref is gone');
  ok(!existsSync(join(root, 'dist/share')), 'dist/share is gone');
  ok(existsSync(join(root, 'dist/index.html')), 'dist/index.html exists');
  if (failures) process.exit(1);
  console.log('sharesync-shares-check --dist ok');
  process.exit(0);
}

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
ok(S.validateShareInput({ title: 't', passcode: 'x'.repeat(65) }, now) !== null && S.validateShareInput({ title: 'x'.repeat(81), passcode: '123456' }, now) !== null, 'too long passcode or title is rejected');

// ---- expired and revoked shares do not trigger publishes (hasActiveShare) ----
ok(S.isActiveShareRow({ revoked: false }, now), 'a live share is active');
ok(S.isActiveShareRow({ revoked: false, expiresAt: now + 1000 }, now), 'a share before its expiry is active');
ok(!S.isActiveShareRow({ revoked: false, expiresAt: now - 1 }, now), 'an expired share is not active');
ok(!S.isActiveShareRow({ revoked: true }, now), 'a revoked share is not active');

if (failures) { console.error(`${failures} failure(s)`); process.exit(1); }
console.log('sharesync-shares-check ok');
