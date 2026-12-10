// Asserts the AI token rules of 同期するReadOnly共有 (src/lib/shareSync/aiTokenItem.ts): format distinct from the old MCP token, only the
// SHA-256 is stored, the row carries the shareId and the GSI key, expiry, and the URLs / config snippets built from the token.
// Usage: node scripts/sharesync-ai-check.mjs (runs from npm run build).
import { rolldown } from 'rolldown';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(process.env.RECO_TMP ?? tmpdir(), 'syncai-'));
const entry = join(dir, 'entry.ts');
writeFileSync(entry, `export * from '${join(root, 'src/lib/shareSync/aiTokenItem.ts')}';`);
const b = await rolldown({ input: entry, platform: 'node', logLevel: 'silent' });
await b.write({ file: join(dir, 's.mjs'), format: 'esm', codeSplitting: false });
const S = await import(pathToFileURL(join(dir, 's.mjs')).href);

let failures = 0;
const ok = (c, m) => { if (!c) { failures++; console.error('FAIL', m); } };
const now = 1_800_000_000_000;
const { token, item } = await S.newAiToken('us-west-2:abc', 'share-1', '  Kiro  ', 7, now);
ok(S.AI_TOKEN_RE.test(token) && token.startsWith('rts_') && !token.startsWith('rtm_'), 'token is rts_ + 43 base64url chars, not the old rtm_ form');
ok(item.pk === 'us-west-2:abc' && String(item.sk).startsWith('ai:') && item.shareId === 'share-1', 'row keys and shareId');
ok(item.hash === createHash('sha256').update(token).digest('hex') && item.byAiHash === item.hash, 'only the SHA-256 is stored, also as the GSI key');
ok(!JSON.stringify(item).includes(token), 'the raw token is never in the row');
ok(item.label === 'Kiro' && item.revoked === false && item.createdAt === now, 'label trimmed, not revoked');
ok(item.expiresAt === now + 7 * 86_400_000, 'expiry from days');
ok((await S.newAiToken('i', 's', 'x', undefined, now)).item.expiresAt === null, 'no expiry = null');
ok((await S.newAiToken('i', 's', '', undefined, now)).item.label === '名前なし', 'default label');
ok((await S.newAiToken('i', 's', 'x'.repeat(100), undefined, now)).item.label.length === S.AI_LABEL_MAX, 'label length is capped');
const t2 = (await S.newAiToken('i', 's', 'x', undefined, now)).token;
ok(t2 !== token, 'tokens are random');
ok(S.aiIndexUrl('https://x.example', token) === `https://x.example/share-sync-api/ai/${token}/llms.txt`, 'AI URL carries the token in the path, no passcode');
ok(JSON.parse(S.kiroConfig('https://m.example/', token)).mcpServers['retranslate-share'].headers.Authorization === `Bearer ${token}`, 'Kiro snippet');
ok(S.claudeCommand('https://m.example/', token).includes(`--header "Authorization: Bearer ${token}"`), 'Claude Code snippet');

if (failures) { console.error(`${failures} failure(s)`); process.exit(1); }
console.log('sharesync-ai-check ok');
