// Local MCP harness with in-memory fakes (no AWS). Run: cd infra && npx tsx test/mcp-local.mjs
import assert from 'node:assert/strict';
import { makeHandler } from '../lambda/mcp/index.ts';
import { sha256Hex, resetLimits } from '../lambda/mcp/auth.ts';
import { clearCache } from '../lambda/mcp/data.ts';

const ID = 'us-west-2:11111111-2222-3333-4444-555555555555';
const OTHER = 'us-west-2:99999999-2222-3333-4444-555555555555';
const tok = (c) => 'rtm_' + c.repeat(43);
const T_OK = tok('a'), T_EXP = tok('b'), T_OTHER = tok('c'), T_REV = tok('d');
const T0 = Date.parse('2026-12-02T12:00:00Z');
let now = T0;
const rows = new Map([
  [sha256Hex(T_OK), { pk: ID, sk: 't1', hash: sha256Hex(T_OK), expiresAt: null }],
  [sha256Hex(T_EXP), { pk: ID, sk: 't2', hash: sha256Hex(T_EXP), expiresAt: T0 - 1 }],
  [sha256Hex(T_OTHER), { pk: OTHER, sk: 't3', hash: sha256Hex(T_OTHER) }],
]);
const touched = [];
const auth = { now: () => now, findByHash: async (h) => rows.get(h), touch: async (r, n) => { touched.push([r.sk, n]); } };

const at = (iso) => Date.parse(iso);
const big = 'あ'.repeat(1500);
const file = {
  schema: 'retranslate-backup', version: 1, createdAt: T0 - 3_600_000,
  main: {
    reports: [{ id: 'r1', title: '出張メモ', createdAt: at('2026-12-01T20:00:00Z'), updatedAt: at('2026-12-01T21:00:00Z'), output: '# 下書き SECRETWORD' }],
    entries: [
      { id: 'e1', reportId: 'r1', at: at('2026-12-01T17:00:00Z'), kind: 'text', text: 'Bedrockの話が良かった' },
      { id: 'e2', reportId: 'r1', at: at('2026-12-01T17:05:00Z'), kind: 'photo', caption: '会場の写真' },
      { id: 'e3', reportId: 'r1', at: at('2026-12-02T07:30:00Z'), kind: 'text', text: '23:30 PST ではなく前日扱い' },
      ...Array.from({ length: 300 }, (_, i) => ({ id: `m${i}`, reportId: 'r1', at: at('2026-12-03T17:00:00Z') + i * 1000, kind: 'text', text: `${i} ${big}` })),
    ],
    events: [], plans: [{ eventId: 'ACT004-R@2026-11-29T10:00', status: 'attended' }],
    convSessions: [{ id: 'c1', startedAt: at('2026-12-01T18:00:00Z'), endedAt: at('2026-12-01T18:05:00Z'), title: '会話', items: [{ at: at('2026-12-01T18:00:00Z'), lang: 'en', original: 'Hello there', translated: 'こんにちは' }] }],
    camShots: [{ id: 'k1', at: at('2026-12-01T19:00:00Z'), boxes: [{ text: 'RESERVE SIGN', translated: '予約' }] }],
    askThreads: [{ id: 'a1', title: '質問', createdAt: at('2026-12-01T19:30:00Z'), updatedAt: at('2026-12-01T19:31:00Z'), turns: [{ question: 'What is Nova?', answer: 'モデルです' }] }],
  },
  timeline: { fixes: [{ ts: at('2026-12-01T18:30:00Z'), lat: 1, lng: 2, placeId: 'venetian' }], overrides: [{ id: 'entry:e1', hidden: true }] },
  oplog: { ops: [{ id: 'o1', kind: 'captions', at: at('2026-12-01T17:30:00Z'), updatedAt: at('2026-12-01T17:40:00Z'), data: { lines: 2 } }], texts: [{ id: 'o1', at: at('2026-12-01T17:30:00Z'), lines: [{ at: at('2026-12-01T17:31:00Z'), en: 'Welcome to re:Invent', ja: 'ようこそ' }] }] },
  local: {}, blobs: { 'backup/x/blobs/entries/e2/photo': 5 },
};
let loads = 0, notModified = 0;
const source = {
  async load(id, known) {
    loads++;
    if (id === OTHER) return undefined;
    assert.equal(id, ID);
    if (known === 'etag1') { notModified++; return { etag: 'etag1' }; }
    return { etag: 'etag1', file };
  },
};
const h = makeHandler(auth, source);
const realLog = console.log; console.log = (...a) => { if (globalThis.__show) realLog(...a); };
const ev = (body, token = T_OK, method = 'POST', ip = '1.1.1.1') => ({
  headers: token ? { authorization: `Bearer ${token}` } : {}, body: typeof body === 'string' ? body : JSON.stringify(body),
  requestContext: { http: { method, sourceIp: ip } },
});
const rpc = async (method, params, token) => {
  const r = await h(ev({ jsonrpc: '2.0', id: 1, method, params }, token));
  return { r, j: r.body ? JSON.parse(r.body) : undefined };
};
const call = async (name, args, token) => {
  const { r, j } = await rpc('tools/call', { name, arguments: args }, token);
  if (j.error) return { r, err: j.error };
  return { r, out: JSON.parse(j.result.content[0].text) };
};
let n = 0;
const t = async (name, fn) => { resetLimits(); await fn(); n++; realLog('ok', name); };

await t('GET is 405', async () => assert.equal((await h(ev('', T_OK, 'GET'))).statusCode, 405));
await t('auth failures give 401 + WWW-Authenticate', async () => {
  for (const tk of [null, 'garbage', tok('z'), T_EXP]) {
    const r = await h(ev({ jsonrpc: '2.0', id: 1, method: 'ping' }, tk));
    assert.equal(r.statusCode, 401); assert.match(r.headers['www-authenticate'], /^Bearer/);
  }
});
await t('failed-auth rate limit (5/min per IP)', async () => {
  for (let i = 0; i < 5; i++) assert.equal((await h(ev({}, tok('z')))).statusCode, 401);
  assert.equal((await h(ev({}, tok('z')))).statusCode, 429);
  assert.equal((await h(ev({ jsonrpc: '2.0', id: 1, method: 'ping' }, T_OK))).statusCode, 429); // same IP stays blocked
  assert.equal((await h(ev({ jsonrpc: '2.0', id: 1, method: 'ping' }, T_OK, 'POST', '2.2.2.2'))).statusCode, 200);
});
await t('per-token rate limit (60/min)', async () => {
  for (let i = 0; i < 60; i++) assert.equal((await h(ev({ jsonrpc: '2.0', id: 1, method: 'ping' }))).statusCode, 200);
  assert.equal((await h(ev({ jsonrpc: '2.0', id: 1, method: 'ping' }))).statusCode, 429);
});
await t('lastUsedAt touch is throttled', async () => {
  touched.length = 0; rows.get(sha256Hex(T_OK)).lastUsedAt = undefined;
  await h(ev({ jsonrpc: '2.0', id: 1, method: 'ping' }));
  assert.equal(touched.length, 1); rows.get(sha256Hex(T_OK)).lastUsedAt = now;
  await h(ev({ jsonrpc: '2.0', id: 1, method: 'ping' }));
  assert.equal(touched.length, 1);
});
await t('JSON-RPC errors', async () => {
  assert.equal(JSON.parse((await h(ev('{bad'))).body).error.code, -32700);
  assert.equal(JSON.parse((await h(ev('[]'))).body).error.code, -32600);
  assert.equal(JSON.parse((await h(ev({ jsonrpc: '1.0', method: 'x', id: 1 }))).body).error.code, -32600);
  assert.equal((await rpc('nope')).j.error.code, -32601);
  assert.equal((await call('nope', {})).err.code, -32602);
  assert.equal((await call('get_day', { day: 'x' })).err.code, -32602);
  assert.equal((await call('get_day', { day: '2026-12-01', extra: 1 })).err.code, -32602);
  assert.equal((await call('search', { query: 'a'.repeat(201) })).err.code, -32602);
  assert.equal((await call('search', { query: 'a', limit: 51 })).err.code, -32602);
  assert.equal((await call('search', { query: 'a', cursor: '!!' })).err.code, -32602);
  const r = await h(ev({ jsonrpc: '2.0', method: 'notifications/initialized' })); assert.equal(r.statusCode, 202);
});
await t('initialize / tools / prompts', async () => {
  const i = (await rpc('initialize', { protocolVersion: '2025-06-18' })).j.result;
  assert.equal(i.protocolVersion, '2025-06-18');
  assert.equal((await rpc('initialize', { protocolVersion: '1999-01-01' })).j.result.protocolVersion, '2025-11-25');
  const tl = (await rpc('tools/list')).j.result.tools;
  assert.ok(tl.length >= 8 && tl.every((x) => x.annotations.readOnlyHint === true));
  const p = (await rpc('prompts/get', { name: 'write_trip_report', arguments: { audience: 'x' } })).j.result;
  assert.match(p.messages[0].content.text, /get_day/);
});
await t('status / days / Las Vegas day boundary', async () => {
  const s = (await call('get_backup_status', {})).out;
  assert.equal(s.ageHours, 1); assert.equal(s.photos, 1); assert.ok(s.backupCreatedAt);
  const d = (await call('list_days', {})).out.days.map((x) => x.day);
  assert.ok(d.includes('2026-12-01') && d.includes('2026-11-29'));
  // e3 is 2026-12-02T07:30Z = 2026-12-01 23:30 in Las Vegas
  const day = (await call('get_day', { day: '2026-12-01' })).out;
  assert.ok(day.items.some((i) => i.id === 'entry:e3'));
  assert.ok(day.places.length === 1 && day.places[0].placeId === 'venetian');
});
await t('hidden items are flagged', async () => {
  const day = (await call('get_day', { day: '2026-12-01' })).out;
  assert.equal(day.items.find((i) => i.id === 'entry:e1').hidden, true);
  assert.ok(!(await call('get_day', { day: '2026-12-01', includeHidden: false })).out.items.some((i) => i.id === 'entry:e1'));
});
await t('session catalog title', async () => {
  const d = (await call('get_day', { day: '2026-11-29' })).out;
  assert.match(d.items[0].title, /Merch|マーチ/);
});
await t('search covers memo, caption, conv, ocr, ask, report', async () => {
  for (const [q, kind] of [['bedrock', 'memo'], ['welcome to', 'captions'], ['hello', 'conv'], ['reserve', 'cam'], ['nova', 'ask'], ['secretword', 'report']]) {
    const o = (await call('search', { query: q })).out;
    assert.ok(o.hits.some((x) => x.kind === kind), q);
  }
});
await t('memo report, caption run, conversation', async () => {
  assert.equal((await call('get_memo_report', {})).out.reports.length, 1);
  const r = (await call('get_memo_report', { id: 'r1' })).out;
  assert.ok(r.output.includes('SECRETWORD') && r.entries[0].id === 'e1');
  assert.equal((await call('get_caption_run', { id: 'o1' })).out.lines[0].en, 'Welcome to re:Invent');
  assert.equal((await call('get_conversation', { id: 'c1' })).out.lines.length, 1);
  assert.equal((await call('get_conversation', { id: 'zz' })).err.code, -32602);
  assert.match((await call('get_markdown_summary', { day: '2026-12-01' })).out.markdown, /^# 2026-12-01/);
});
await t('size cap and pagination', async () => {
  let cursor, seen = 0, pages = 0;
  do {
    const { r, out } = await call('get_day', { day: '2026-12-03', cursor });
    assert.ok(Buffer.byteLength(r.body) <= 200_000, `page ${r.body.length}`);
    seen += out.items.length; pages++; cursor = out.nextCursor;
  } while (cursor);
  assert.equal(seen, 300); assert.ok(pages > 1, 'day pages ' + pages); // 300 x 1500 Japanese chars = ~1.35 MB UTF-8, must be split by bytes
  cursor = undefined; seen = 0; pages = 0;
  do {
    const { r, out } = await call('get_memo_report', { id: 'r1', cursor });
    assert.ok(Buffer.byteLength(r.body) <= 200_000, `memo page ${r.body.length}`);
    seen += out.entries.length; pages++; cursor = out.nextCursor;
  } while (cursor);
  assert.equal(seen, 303); assert.ok(pages > 1, 'memo pages ' + pages);
});
await t('cache: second call within 60s does not reload; after 60s revalidates with etag', async () => {
  clearCache(); loads = 0; notModified = 0; now = T0;
  await call('get_backup_status', {}); await call('list_days', {});
  assert.equal(loads, 1);
  now = T0 + 61_000; resetLimits();
  await call('list_days', {});
  assert.equal(loads, 2); assert.equal(notModified, 1);
  now = T0;
});
await t('other identity is isolated; missing backup message', async () => {
  const r = await call('get_backup_status', {}, T_OTHER);
  assert.equal(r.out.error, 'no_backup');
});
await t('no token or content in logs', async () => {
  const lines = []; const orig = console.log; console.log = (...a) => lines.push(a.join(' '));
  try { await call('search', { query: 'secretword' }); await h(ev('{}', tok('z'))); } finally { console.log = orig; }
  const all = lines.join('\n');
  assert.ok(all.length > 0 && !all.includes('rtm_') && !/SECRETWORD|secretword|Bedrock/.test(all) && !all.includes(ID));
});
realLog(`\n${n} tests passed`);
