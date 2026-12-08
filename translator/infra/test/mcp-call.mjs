// End-to-end check of the deployed read-only MCP server with two temporary Cognito users.
//   node test/mcp-call.mjs            (cleanup of rows/backups at the end; users are deleted separately)
// Env: MCP_USERS (default /projects/sandbox/.scratch/mcp-qa-users.json, entries {key,email,password}),
//      MCP_OUT (default /projects/sandbox/.scratch/mcp-call-result.json). Tokens are never printed or saved.
import { createRequire } from 'node:module';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand, DeleteCommand, QueryCommand, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { S3Client, PutObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';

const here = dirname(fileURLToPath(import.meta.url));
const webRequire = createRequire(join(here, '../../web/package.json'));
const { Amplify } = webRequire('aws-amplify');
const { signIn, signOut, fetchAuthSession } = webRequire('aws-amplify/auth');

const USERS = JSON.parse(readFileSync(process.env.MCP_USERS ?? '/projects/sandbox/.scratch/mcp-qa-users.json', 'utf8'));
const OUT = process.env.MCP_OUT ?? '/projects/sandbox/.scratch/mcp-call-result.json';
const SITE = process.env.SITE_URL ?? 'https://d2bf5zclm989ck.cloudfront.net';
const cfg = await (await fetch(`${SITE}/config.json`)).json();
const URL_ = process.env.MCP_URL ?? cfg.mcpUrl;
const REGION = cfg.region;

Amplify.configure({ Auth: { Cognito: { userPoolId: cfg.userPoolId, userPoolClientId: cfg.userPoolClientId, identityPoolId: cfg.identityPoolId } } });

const results = [];
let failed = 0;
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok, detail });
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` ${detail}`}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function login(u) {
  await signOut().catch(() => undefined);
  await signIn({ username: u.email, password: u.password });
  const s = await fetchAuthSession({ forceRefresh: true });
  const c = s.credentials;
  const creds = { accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey, sessionToken: c.sessionToken };
  return {
    identityId: s.identityId,
    ddb: DynamoDBDocumentClient.from(new DynamoDBClient({ region: REGION, credentials: creds })),
    s3: new S3Client({ region: REGION, credentials: creds, responseChecksumValidation: 'WHEN_REQUIRED', requestChecksumCalculation: 'WHEN_REQUIRED' }),
  };
}

const b64url = (b) => Buffer.from(b).toString('base64url');
async function mint(who, extra = {}) {
  const token = `rtm_${b64url(randomBytes(32))}`;
  const sk = b64url(randomBytes(12));
  await who.ddb.send(new PutCommand({ TableName: cfg.mcpTable, Item: {
    pk: who.identityId, sk, hash: createHash('sha256').update(token).digest('hex'), label: 'qa', createdAt: Date.now(), expiresAt: null, ...extra,
  } }));
  return { token, sk };
}

// ---- seed data (small, hand-made; deleted at the end) ----
const at = (iso) => Date.parse(iso);
const seed = (tag, big) => ({
  schema: 'retranslate-backup', version: 1, createdAt: Date.now() - 3_600_000,
  main: {
    reports: [{ id: 'r1', title: `出張メモ ${tag}`, createdAt: at('2026-12-01T20:00:00Z'), updatedAt: at('2026-12-01T21:00:00Z'), output: `# 下書き SECRET_${tag}` }],
    entries: [
      { id: 'e1', reportId: 'r1', at: at('2026-12-01T17:00:00Z'), kind: 'text', text: `Bedrockの話が良かった ${tag}` },
      { id: 'e2', reportId: 'r1', at: at('2026-12-01T17:05:00Z'), kind: 'photo', caption: `会場の写真 ${tag}` },
      ...(big ? Array.from({ length: 300 }, (_, i) => ({ id: `m${i}`, reportId: 'r1', at: at('2026-12-03T17:00:00Z') + i * 1000, kind: 'text', text: `${i} ${'あ'.repeat(1500)}` })) : []),
    ],
    events: [], plans: [],
    convSessions: [{ id: 'c1', startedAt: at('2026-12-01T18:00:00Z'), endedAt: at('2026-12-01T18:05:00Z'), title: '会話', items: [{ at: at('2026-12-01T18:00:00Z'), lang: 'en', original: `Hello there ${tag}`, translated: 'こんにちは' }] }],
    camShots: [], askThreads: [],
  },
  timeline: { fixes: [], overrides: [] },
  oplog: { ops: [{ id: 'o1', kind: 'captions', at: at('2026-12-01T17:30:00Z'), updatedAt: at('2026-12-01T17:40:00Z'), data: { lines: 1 } }],
    texts: [{ id: 'o1', at: at('2026-12-01T17:30:00Z'), lines: [{ at: at('2026-12-01T17:31:00Z'), en: `Welcome ${tag}`, ja: 'ようこそ' }] }] },
  local: {}, blobs: {},
});

let nextId = 1;
async function rpc(token, body, { raw, method = 'POST', headers = {} } = {}) {
  const h = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers };
  if (token) h.authorization = `Bearer ${token}`;
  const r = await fetch(URL_, { method, headers: h, body: method === 'GET' ? undefined : (raw ?? JSON.stringify({ jsonrpc: '2.0', id: nextId++, ...body })) });
  const text = await r.text();
  let json; try { json = text ? JSON.parse(text) : undefined; } catch { /* keep undefined */ }
  return { status: r.status, text, json, bytes: Buffer.byteLength(text) };
}
const call = (token, name, args) => rpc(token, { method: 'tools/call', params: { name, arguments: args } });
const payload = (r) => JSON.parse(r.json.result.content[0].text);

const cleanup = [];
try {
  const [uA, uB] = USERS;
  const A = await login(uA);
  const B = await login(uB);
  check('two distinct identities', A.identityId !== B.identityId && /^us-west-2:/.test(A.identityId));

  // seed backups under each user's own prefix (the app's own permission)
  const keyA = `backup/${A.identityId}/data.json`, keyB = `backup/${B.identityId}/data.json`;
  await A.s3.send(new PutObjectCommand({ Bucket: cfg.backupBucket, Key: keyA, Body: JSON.stringify(seed('AAA', true)), ContentType: 'application/json' }));
  await B.s3.send(new PutObjectCommand({ Bucket: cfg.backupBucket, Key: keyB, Body: JSON.stringify(seed('BBB', false)), ContentType: 'application/json' }));
  cleanup.push(async () => { await A.s3.send(new DeleteObjectCommand({ Bucket: cfg.backupBucket, Key: keyA })); await B.s3.send(new DeleteObjectCommand({ Bucket: cfg.backupBucket, Key: keyB })); });

  const tA = await mint(A), tB = await mint(B), tRev = await mint(A), tExp = await mint(A, { expiresAt: Date.now() - 60_000 });
  cleanup.push(async () => { for (const t of [tA, tRev, tExp]) await A.ddb.send(new DeleteCommand({ TableName: cfg.mcpTable, Key: { pk: A.identityId, sk: t.sk } })).catch(() => undefined); await B.ddb.send(new DeleteCommand({ TableName: cfg.mcpTable, Key: { pk: B.identityId, sk: tB.sk } })).catch(() => undefined); });
  await sleep(3000); // GSI propagation

  // ---- protocol ----
  let r = await rpc(tA.token, { method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'qa', version: '1' } } });
  check('initialize echoes a supported version', r.status === 200 && r.json?.result?.protocolVersion === '2025-06-18' && r.json.result.serverInfo?.name, r.text.slice(0, 200));
  r = await rpc(tA.token, { method: 'initialize', params: { protocolVersion: '1999-01-01' } });
  check('initialize falls back to latest for unknown version', r.json?.result?.protocolVersion === '2025-11-25', r.text.slice(0, 200));
  r = await rpc(tA.token, { method: 'initialize', params: { protocolVersion: '2025-03-26' } });
  check('initialize 2025-03-26', r.json?.result?.protocolVersion === '2025-03-26');
  r = await rpc(tA.token, null, { raw: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) });
  check('notifications/initialized -> 202 no body', r.status === 202 && r.text === '', `${r.status}`);
  r = await rpc(tA.token, { method: 'ping' });
  check('ping', r.status === 200 && r.json?.result && Object.keys(r.json.result).length === 0);

  r = await rpc(tA.token, { method: 'tools/list' });
  const tools = r.json?.result?.tools ?? [];
  const names = tools.map((t) => t.name);
  check('tools/list has 8 tools', tools.length === 8, names.join(','));
  check('every tool readOnlyHint=true, object inputSchema, any required is an array',
    tools.every((t) => t.annotations?.readOnlyHint === true && t.inputSchema?.type === 'object' && (t.inputSchema.required === undefined || Array.isArray(t.inputSchema.required))), '');
  console.log('  tools:', names.join(', '));
  check('no tool name suggests writing', !names.some((n) => /^(set|put|delete|create|update|write|send)_/.test(n)));

  r = await rpc(tA.token, { method: 'prompts/list' });
  check('prompts/list has write_trip_report', r.json?.result?.prompts?.some((p) => p.name === 'write_trip_report'));
  r = await rpc(tA.token, { method: 'prompts/get', params: { name: 'write_trip_report', arguments: { from: '2026-12-01', to: '2026-12-03', audience: '上司' } } });
  const ptxt = r.json?.result?.messages?.[0]?.content?.text ?? '';
  check('prompts/get write_trip_report', ptxt.includes('2026-12-01') && ptxt.includes('上司') && ptxt.includes('get_day'));
  r = await rpc(tA.token, { method: 'prompts/get', params: { name: 'nope' } });
  check('prompts/get unknown -> -32602', r.json?.error?.code === -32602);

  // ---- every tool, user A ----
  let maxBytes = 0;
  const run = async (tok, name, args) => { const x = await call(tok, name, args); maxBytes = Math.max(maxBytes, x.bytes); return x; };
  r = await run(tA.token, 'get_backup_status', {});
  let p = payload(r);
  check('get_backup_status: counts trace to seeded data', p.counts?.reports === 1 && p.counts?.entries === 302 && p.counts?.convSessions === 1 && p.ageHours >= 0.9 && p.ageHours < 3, JSON.stringify(p).slice(0, 200));
  r = await run(tA.token, 'list_days', {});
  p = payload(r);
  check('list_days has seeded days', p.days?.some((d) => d.day === '2026-12-01') && p.days?.some((d) => d.day === '2026-12-03'), JSON.stringify(p).slice(0, 200));
  r = await run(tA.token, 'get_day', { day: '2026-12-01' });
  p = payload(r);
  check('get_day 2026-12-01 has memo e1 and conv', p.items?.some((i) => i.id === 'entry:e1' || /Bedrock/.test(i.title ?? '') || /Bedrock/.test(i.text ?? '')) && p.items?.some((i) => i.kind === 'conv'), JSON.stringify(p).slice(0, 300));
  r = await run(tA.token, 'search', { query: 'secret_aaa' });
  p = payload(r);
  check('search finds report text (case-insensitive)', p.hits?.length >= 1 && JSON.stringify(p).includes('AAA'), JSON.stringify(p).slice(0, 200));
  r = await run(tA.token, 'get_memo_report', {});
  p = payload(r);
  check('get_memo_report list', JSON.stringify(p).includes('出張メモ AAA'));
  r = await run(tA.token, 'get_memo_report', { id: 'r1' });
  p = payload(r);
  check('get_memo_report r1 has output and caption', JSON.stringify(p).includes('SECRET_AAA') && JSON.stringify(p).includes('会場の写真 AAA'));
  r = await run(tA.token, 'get_caption_run', {});
  check('get_caption_run list', r.json?.result && JSON.stringify(payload(r)).includes('o1'));
  r = await run(tA.token, 'get_caption_run', { id: 'o1' });
  check('get_caption_run o1 lines', JSON.stringify(payload(r)).includes('Welcome AAA'));
  r = await run(tA.token, 'get_conversation', {});
  check('get_conversation list', JSON.stringify(payload(r)).includes('c1'));
  r = await run(tA.token, 'get_conversation', { id: 'c1' });
  check('get_conversation c1 lines', JSON.stringify(payload(r)).includes('Hello there AAA'));
  r = await run(tA.token, 'get_markdown_summary', { day: '2026-12-01' });
  check('get_markdown_summary', r.json?.result && JSON.stringify(payload(r)).includes('AAA'));

  // size cap and pagination on the heavy day
  r = await run(tA.token, 'get_day', { day: '2026-12-03' });
  p = payload(r);
  check('heavy day response stays under 200000 UTF-8 bytes of text', r.json?.result && Buffer.byteLength(r.json.result.content[0].text) <= 200_000, `${r.bytes}`);
  check('heavy day is paginated or reports too large', !!p.nextCursor || !!p.error, JSON.stringify(p).slice(0, 120));
  if (p.nextCursor) {
    const r2 = await run(tA.token, 'get_day', { day: '2026-12-03', cursor: p.nextCursor });
    check('nextCursor returns a second page', r2.json?.result && payload(r2).items?.length > 0);
  }
    console.log(`  largest response: ${maxBytes} bytes`);
  check('largest response at most 210000 bytes', maxBytes <= 210_000, `${maxBytes}`);

  // ---- isolation: user B ----
  r = await run(tB.token, 'get_backup_status', {});
  p = payload(r);
  check('B status shows only B data (1 report, 2 entries)', p.counts?.reports === 1 && p.counts?.entries === 2, JSON.stringify(p).slice(0, 200));
  r = await run(tB.token, 'search', { query: 'secret_aaa' });
  check('B cannot find A text', !JSON.stringify(r.json).includes('AAA') && (payload(r).hits ?? []).length === 0, r.text.slice(0, 200));
  r = await run(tB.token, 'search', { query: 'secret_bbb' });
  check('B finds B text', (payload(r).hits ?? []).length >= 1);
  r = await run(tB.token, 'get_day', { day: '2026-12-03' });
  check('B has no A heavy day', (payload(r).total ?? 0) === 0, r.text.slice(0, 120));
  r = await run(tB.token, 'get_memo_report', { id: 'r1' });
  check('B get_memo_report r1 is B own', JSON.stringify(r.json).includes('BBB') && !JSON.stringify(r.json).includes('AAA'));

  // ---- argument and protocol errors (valid token, not rate limited) ----
  r = await call(tA.token, 'get_day', {});
  check('get_day without day -> -32602', r.json?.error?.code === -32602, r.text.slice(0, 120));
  r = await call(tA.token, 'get_day', { day: 'not-a-date' });
  check('bad day -> -32602', r.json?.error?.code === -32602, r.text.slice(0, 120));
  r = await call(tA.token, 'search', { query: 'x', bogus: 1 });
  check('unknown argument -> -32602', r.json?.error?.code === -32602);
  r = await call(tA.token, 'search', { query: 5 });
  check('wrong type -> -32602', r.json?.error?.code === -32602);
  r = await call(tA.token, 'search', []);
  check('arguments array -> -32602', r.json?.error?.code === -32602);
  r = await call(tA.token, 'no_such_tool', {});
  check('unknown tool -> -32602', r.json?.error?.code === -32602);
  r = await rpc(tA.token, { method: 'no/such' });
  check('unknown method -> -32601', r.json?.error?.code === -32601 && r.status === 200);
  r = await rpc(tA.token, null, { raw: '{"jsonrpc":"2.0","id":1,"method":' });
  check('malformed JSON -> -32700', r.json?.error?.code === -32700, `${r.status} ${r.text.slice(0, 80)}`);
  r = await rpc(tA.token, null, { raw: JSON.stringify({ id: 1, method: 'ping' }) });
  check('missing jsonrpc -> -32600', r.json?.error?.code === -32600);
  r = await call(tA.token, 'search', { query: 'あ'.repeat(5000) });
  check('query over maxLength (5000) -> -32602, no 500', r.status < 500 && r.json?.error?.code === -32602, `${r.status} ${r.text.slice(0, 100)}`);
  r = await rpc(tA.token, null, { raw: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'search', arguments: { query: 'x'.repeat(200_000) } } }) });
  check('oversized body -> 413 / -32600', r.status === 413 && r.json?.error?.code === -32600, `${r.status}`);
  r = await rpc(tA.token, null, { method: 'GET' });
  check('GET with token -> 405', r.status === 405, `${r.status}`);
  r = await rpc(null, null, { method: 'GET' });
  check('GET without token -> 405', r.status === 405, `${r.status}`);

  // ---- IAM: LeadingKeys ----
  const denied = async (fn) => { try { await fn(); return 'allowed'; } catch (e) { return /AccessDenied|not authorized/i.test(`${e.name} ${e.message}`) ? 'denied' : `error:${e.name}`; } };
  const ownQ = await A.ddb.send(new QueryCommand({ TableName: cfg.mcpTable, KeyConditionExpression: 'pk = :p', ExpressionAttributeValues: { ':p': A.identityId } }));
  check('A can Query its own rows', ownQ.Items?.length >= 3);
  check('A cannot Put a row with B pk', (await denied(() => A.ddb.send(new PutCommand({ TableName: cfg.mcpTable, Item: { pk: B.identityId, sk: 'evil', hash: 'x' } })))) === 'denied');
  check('A cannot Query B pk', (await denied(() => A.ddb.send(new QueryCommand({ TableName: cfg.mcpTable, KeyConditionExpression: 'pk = :p', ExpressionAttributeValues: { ':p': B.identityId } })))) === 'denied');
  check('A cannot Delete B row', (await denied(() => A.ddb.send(new DeleteCommand({ TableName: cfg.mcpTable, Key: { pk: B.identityId, sk: tB.sk } })))) === 'denied');
  check('A cannot Query the byHash GSI', (await denied(() => A.ddb.send(new QueryCommand({ TableName: cfg.mcpTable, IndexName: 'byHash', KeyConditionExpression: '#h = :h', ExpressionAttributeNames: { '#h': 'hash' }, ExpressionAttributeValues: { ':h': 'x' } })))) === 'denied');
  check('A cannot Scan', (await denied(() => A.ddb.send(new ScanCommand({ TableName: cfg.mcpTable })))) === 'denied');
  check('B token row still intact after A attempts', (await B.ddb.send(new QueryCommand({ TableName: cfg.mcpTable, KeyConditionExpression: 'pk = :p', ExpressionAttributeValues: { ':p': B.identityId } }))).Items?.length === 1);

  // lastUsedAt is written by the server for the caller's token only
  const ownQ2 = await A.ddb.send(new QueryCommand({ TableName: cfg.mcpTable, KeyConditionExpression: 'pk = :p', ExpressionAttributeValues: { ':p': A.identityId } }));
  check('server wrote lastUsedAt on the used token', ownQ2.Items?.find((i) => i.sk === tA.sk)?.lastUsedAt > 0);
  check('server did not touch the unused token', ownQ2.Items?.find((i) => i.sk === tRev.sk)?.lastUsedAt === undefined);

  // ---- auth failures: at most 4 failed attempts per minute from this IP (server brake is 5/min per container) ----
  console.log('  waiting 65s so the failure window of earlier requests is clean');
  await sleep(65_000);
  r = await rpc(null, { method: 'ping' });
  check('no token -> 401 + WWW-Authenticate', r.status === 401 && !!r.json, `${r.status}`);
  r = await rpc(`rtm_${b64url(randomBytes(32))}`, { method: 'ping' });
  check('wrong (well-formed) token -> 401', r.status === 401, `${r.status}`);

  // revoked: works, then delete the row, then 401 (poll for GSI propagation)
  r = await rpc(tRev.token, { method: 'ping' });
  check('token before revoke works', r.status === 200, `${r.status}`);
  await A.ddb.send(new DeleteCommand({ TableName: cfg.mcpTable, Key: { pk: A.identityId, sk: tRev.sk } }));
  let rs = 0;
  for (let i = 0; i < 8; i++) { rs = (await rpc(tRev.token, { method: 'ping' })).status; if (rs === 401) break; await sleep(1500); }
  check('revoked token -> 401', rs === 401, `${rs}`);
  r = await rpc(tExp.token, { method: 'ping' });
  check('expired token -> 401', r.status === 401, `${r.status}`);
  console.log('  waiting 65s before rate-limit probe');
  await sleep(65_000);
  const codes = [];
  for (let i = 0; i < 8; i++) codes.push((await rpc(`rtm_${b64url(randomBytes(32))}`, { method: 'ping' })).status);
  check('repeated bad tokens end in 429 (per-container brake)', codes.includes(429), codes.join(','));
  console.log('  waiting 65s so the owner-facing limit is not left tripped');
  await sleep(65_000);
  r = await rpc(tA.token, { method: 'ping' });
  check('valid token works again after the window', r.status === 200, `${r.status}`);
} catch (e) {
  check('script completed', false, String(e?.stack ?? e).replace(/rtm_[A-Za-z0-9_-]{43}/g, 'rtm_***'));
} finally {
  for (const f of cleanup) await f().catch((e) => console.log('cleanup error', e.name));
  writeFileSync(OUT, JSON.stringify({ at: new Date().toISOString(), failed, results }, null, 1));
  console.log(failed ? `FAILED ${failed}` : 'ALL OK', `(${results.length} checks) -> ${OUT}`);
  process.exit(failed ? 1 : 0);
}
