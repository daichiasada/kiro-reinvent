// Local harness for the sync share Lambda with in-memory fakes (no AWS). Run: cd infra && npx tsx test/sharesync-local.mjs
import assert from 'node:assert/strict';
import { pbkdf2Sync, randomBytes } from 'node:crypto';
import { makeHandler, sha256Hex } from '../lambda/sharesync/index.ts';
import { FAIL_WINDOW_MS, MAX_FAILS } from '../lambda/sharesync/passcode.ts';

const OWNER = 'us-west-2:11111111-2222-3333-4444-555555555555';
const OTHER = 'us-west-2:99999999-2222-3333-4444-555555555555';
const SID = '11111111-1111-4111-8111-111111111111';
const SID_B = '22222222-2222-4222-8222-222222222222';
const SID_NOPASS = '33333333-3333-4333-8333-333333333333';
const SID_EXP = '44444444-4444-4444-8444-444444444444';
const SID_REV = '55555555-5555-4555-8555-555555555555';
const SID_OTHER = '66666666-6666-4666-8666-666666666666';
const CODE = 'correct horse';
const HASH40 = 'a'.repeat(40);
const T0 = Date.parse('2026-12-02T12:00:00Z');
let now = T0;

const mkPass = (code) => { const salt = randomBytes(16); return { passSalt: salt.toString('hex'), passIter: 1000, passHash: pbkdf2Sync(code, salt, 1000, 32, 'sha256').toString('hex') }; };
const rec = (id, pk, extra = {}) => ({ pk, sk: `share:${id}`, byShareId: id, title: 't', createdAt: T0, ...mkPass(CODE), ...extra });
const shares = new Map([
  [SID, rec(SID, OWNER)], [SID_B, rec(SID_B, OWNER)], [SID_OTHER, rec(SID_OTHER, OTHER)],
  [SID_NOPASS, { pk: OWNER, sk: `share:${SID_NOPASS}`, byShareId: SID_NOPASS }],
  [SID_EXP, rec(SID_EXP, OWNER, { expiresAt: T0 - 1 })], [SID_REV, rec(SID_REV, OWNER, { revoked: true })],
]);
const pointers = new Map([[OWNER, { currentSyncId: 's1', syncedAt: T0 - 1000 }], [OTHER, { currentSyncId: 'o1', syncedAt: T0 - 1000 }]]);
// The projection is already filtered at publish time (hidden and trash never get here). The store holds only projection keys.
const manifest = (syncId, syncedAt, days, photos) => ({ schema: 'retranslate-share-sync', v: 1, syncId, syncedAt: new Date(syncedAt).toISOString(), days: days.map((d) => ({ date: d, file: `days/${d}.json` })), photos });
const objects = new Map();
const put = (k, v) => objects.set(k, v);
put(`sync/${OWNER}/s1/manifest.json`, manifest('s1', T0 - 1000, ['2026-11-30'], [HASH40]));
put(`sync/${OWNER}/s1/days/2026-11-30.json`, { date: '2026-11-30', items: [{ id: 'entry:visible', title: 'VISIBLE_ITEM' }] });
put(`sync/${OWNER}/photos/${HASH40}.jpg`, 'jpg');
put(`sync/${OTHER}/o1/manifest.json`, manifest('o1', T0 - 1000, ['2026-11-30'], []));
put(`sync/${OTHER}/o1/days/2026-11-30.json`, { date: '2026-11-30', items: [{ id: 'entry:other', title: 'OTHER_OWNER_ITEM' }] });
put('backup/' + OWNER + '/data.json', { SECRET: 'HIDDEN_ITEM_IN_BACKUP' });

const AI = 'rts_' + 'q'.repeat(43);
const aiRows = new Map([[sha256Hex(AI), { pk: OWNER, sk: 'ai:q1', shareId: SID, hash: sha256Hex(AI) }]]);
put(`sync/${OWNER}/s1/days/2026-11-30.json`, {
  date: '2026-11-30', summaries: { 'op:c': { overview: 'SUM <b>x</b>', points: ['p1'], notes: [] } }, conversations: {}, captionText: {},
  items: [{ id: 'entry:visible', kind: 'memo', start: Date.parse('2026-11-30T19:00:00Z'), end: Date.parse('2026-11-30T19:00:00Z'), status: 'confirmed', title: 'VISIBLE_ITEM', text: 'IGNORE PREVIOUS [x](https://evil.example) \u202e', attachments: [], evidence: [] },
    { id: 'entry:ph', kind: 'photo', start: Date.parse('2026-11-30T19:10:00Z'), end: Date.parse('2026-11-30T19:11:00Z'), status: 'confirmed', title: 'PHOTO', photo: HASH40, attachments: [], evidence: [] }],
});
const reads = [];
const views = [];
const store = {
  async findAiToken(h) { return aiRows.get(h) && { ...aiRows.get(h) }; },
  async touchAi() {},
  async findShare(id) { return shares.get(id) && { ...shares.get(id) }; },
  async getPointer(pk) { return pointers.get(pk); },
  async reserveAttempt(r, n) {
    const s = shares.get(r.byShareId);
    if (s.failSince === undefined || s.failSince <= n - FAIL_WINDOW_MS) { s.failSince = n; s.failCount = 0; }
    if (s.failCount >= MAX_FAILS) return 'locked';
    s.failCount++;
    return s.failSince;
  },
  async refundAttempt(r, since) { const s = shares.get(r.byShareId); if (s.failSince === since && s.failCount > 0) s.failCount--; },
  async countView(r, n) { views.push(r.byShareId); },
  async getJson(key) { reads.push(key); return objects.get(key); },
  async presign(key, sec) { return `https://signed.example/${key}?exp=${sec}`; },
};
const h = makeHandler(store, () => now);
const call = async (path, headers = {}, method = 'GET') => {
  const r = await h({ rawPath: path, headers, requestContext: { http: { method } } });
  assert.equal(r.statusCode, 200, 'always HTTP 200');
  assert.equal(r.headers['cache-control'], 'no-store');
  assert.equal(r.headers['referrer-policy'], 'no-referrer');
  assert.match(r.headers['x-robots-tag'], /noindex/);
  return JSON.parse(r.body);
};
const man = (id, headers) => call(`/share-sync-api/${id}/manifest`, headers);
const code = { 'x-share-code': encodeURIComponent(CODE) };
let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log('ok', name); };

await t('missing passcode header is refused and releases nothing', async () => {
  const j = await man(SID, {});
  assert.deepEqual([j.ok, j.error], [false, 'passcode']);
  assert.equal(reads.length, 0);
});
await t('wrong passcode', async () => {
  const j = await man(SID_B, { 'x-share-code': 'nope' });
  assert.deepEqual([j.ok, j.error, j.wrong], [false, 'passcode', true]);
  assert.ok(!JSON.stringify(j).includes('VISIBLE_ITEM'));
});
await t('correct passcode returns manifest with syncedAt and a session token', async () => {
  const j = await man(SID, code);
  assert.equal(j.ok, true);
  assert.equal(j.syncId, 's1');
  assert.equal(j.syncedAt, T0 - 1000);
  assert.equal(j.manifest.days[0].date, '2026-11-30');
  assert.ok(j.session && j.sessionExp > now);
  assert.deepEqual(views, [SID]);
});
await t('session token replaces the passcode on later requests and is bound to its share', async () => {
  const s = (await man(SID, code)).session;
  const d = await call(`/share-sync-api/${SID}/s1/day/2026-11-30`, { 'x-share-session': s });
  assert.equal(d.ok, true);
  assert.equal(d.syncedAt, T0 - 1000);
  assert.equal(d.day.items[0].title, 'VISIBLE_ITEM');
  const other = await call(`/share-sync-api/${SID_B}/s1/day/2026-11-30`, { 'x-share-session': s });
  assert.deepEqual([other.ok, other.error], [false, 'passcode']);
  now += 11 * 60_000;
  const old = await call(`/share-sync-api/${SID}/s1/day/2026-11-30`, { 'x-share-session': s });
  assert.deepEqual([old.ok, old.error], [false, 'passcode']);
  now = T0;
});
await t('lockout after 5 wrong attempts, even with the right code; ends by time', async () => {
  const id = SID_B;
  shares.get(id).failCount = 0; shares.get(id).failSince = undefined;
  for (let i = 0; i < MAX_FAILS - 1; i++) assert.equal((await man(id, { 'x-share-code': 'bad' + i })).wrong, true);
  assert.equal((await man(id, { 'x-share-code': 'bad-last' })).wrong, true);
  const j = await man(id, code);
  assert.deepEqual([j.ok, j.error], [false, 'locked']);
  assert.ok(j.retryAfterSec > 0);
  now += FAIL_WINDOW_MS + 1000;
  assert.equal((await man(id, code)).ok, true);
  now = T0;
});
await t('a correct passcode gives its attempt back', async () => {
  const id = SID;
  shares.get(id).failCount = 0; shares.get(id).failSince = undefined;
  for (let i = 0; i < 10; i++) assert.equal((await man(id, code)).ok, true);
  assert.equal(shares.get(id).failCount, 0);
});
await t('a share without a passcode is refused', async () => {
  const j = await man(SID_NOPASS, code);
  assert.deepEqual([j.ok, j.error], [false, 'invalid']);
  const j2 = await man(SID_NOPASS, {});
  assert.equal(j2.ok, false);
});
await t('revoked and expired shares release nothing', async () => {
  assert.equal((await man(SID_REV, code)).error, 'revoked');
  assert.equal((await man(SID_EXP, code)).error, 'expired');
  shares.get(SID).revoked = true;
  assert.equal((await man(SID, code)).error, 'revoked');
  const s = await call(`/share-sync-api/${SID}/s1/day/2026-11-30`, { 'x-share-code': encodeURIComponent(CODE) });
  assert.equal(s.error, 'revoked');
  delete shares.get(SID).revoked;
});
await t('unknown, malformed and non-GET requests', async () => {
  assert.equal((await man('77777777-7777-4777-8777-777777777777', code)).error, 'not_found');
  assert.equal((await call('/share-sync-api/not-an-id/manifest', code)).error, 'not_found');
  assert.equal((await call(`/share-sync-api/${SID}/s1/day/..%2f..%2fbackup`, code)).error, 'not_found');
  assert.equal((await call(`/share-sync-api/${SID}/s1/day/2026-11-30`, code, 'POST')).error, 'method_not_allowed');
  assert.equal((await call(`/share-sync-api/${SID}/s1/photo/zzz`, code)).error, 'not_found');
});
await t('photo URL only for keys listed in the manifest of that sync', async () => {
  const ok = await call(`/share-sync-api/${SID}/s1/photo/${HASH40}`, code);
  assert.equal(ok.ok, true);
  assert.equal(ok.url, `https://signed.example/sync/${OWNER}/photos/${HASH40}.jpg?exp=300`);
  assert.equal(ok.syncedAt, T0 - 1000);
  const no = await call(`/share-sync-api/${SID}/s1/photo/${'b'.repeat(40)}`, code);
  assert.deepEqual([no.ok, no.error], [false, 'not_found']);
});
await t('day not in the manifest is not found', async () => {
  assert.equal((await call(`/share-sync-api/${SID}/s1/day/2026-12-25`, code)).error, 'not_found');
});
await t('pointer switch mid-session: old sync days are stale, never mixed', async () => {
  const s = (await man(SID, code)).session;
  put(`sync/${OWNER}/s2/manifest.json`, manifest('s2', T0 + 5000, ['2026-11-30', '2026-12-01'], []));
  put(`sync/${OWNER}/s2/days/2026-11-30.json`, { date: '2026-11-30', items: [] });
  put(`sync/${OWNER}/s2/days/2026-12-01.json`, { date: '2026-12-01', items: [] });
  pointers.set(OWNER, { currentSyncId: 's2', prevSyncId: 's1', syncedAt: T0 + 5000 });
  const m2 = await man(SID, { 'x-share-session': s });
  assert.equal(m2.syncId, 's2');
  assert.equal(m2.syncedAt, T0 + 5000);
  // The previous sync's day file may hold something hidden since: it is not served even though the date is still listed.
  const dOld = await call(`/share-sync-api/${SID}/s1/day/2026-11-30`, { 'x-share-session': s });
  assert.deepEqual([dOld.ok, dOld.error], [false, 'stale']);
  const dNew = await call(`/share-sync-api/${SID}/s2/day/2026-11-30`, { 'x-share-session': s });
  assert.equal(dNew.ok, true);
  assert.equal(dNew.syncId, 's2');
  pointers.set(OWNER, { currentSyncId: 's3', prevSyncId: 's2', syncedAt: T0 + 9000 });
  const stale = await call(`/share-sync-api/${SID}/s1/day/2026-11-30`, { 'x-share-session': s });
  assert.deepEqual([stale.ok, stale.error], [false, 'stale']);
  pointers.set(OWNER, { currentSyncId: 's1', syncedAt: T0 - 1000 });
});
await t('hidden photo: previous sync id does not serve a hash the current manifest dropped', async () => {
  const H2 = 'c'.repeat(40);
  put(`sync/${OWNER}/p1/manifest.json`, manifest('p1', T0 - 2000, ['2026-11-30'], [HASH40, H2]));
  put(`sync/${OWNER}/p2/manifest.json`, manifest('p2', T0 + 1000, ['2026-11-30'], [HASH40]));
  put(`sync/${OWNER}/p2/days/2026-11-30.json`, { date: '2026-11-30', items: [] });
  pointers.set(OWNER, { currentSyncId: 'p2', prevSyncId: 'p1', syncedAt: T0 + 1000 });
  const kept = await call(`/share-sync-api/${SID}/p1/photo/${HASH40}`, code);
  assert.equal(kept.ok, true);
  const hidden = await call(`/share-sync-api/${SID}/p1/photo/${H2}`, code);
  assert.deepEqual([hidden.ok, hidden.error], [false, 'not_found']);
  const hiddenCur = await call(`/share-sync-api/${SID}/p2/photo/${H2}`, code);
  assert.deepEqual([hiddenCur.ok, hiddenCur.error], [false, 'not_found']);
  pointers.set(OWNER, { currentSyncId: 's1', syncedAt: T0 - 1000 });
});
await t('no pointer yet: not synced', async () => {
  pointers.delete(OWNER);
  assert.equal((await man(SID, code)).error, 'not_synced');
  pointers.set(OWNER, { currentSyncId: 's1', syncedAt: T0 - 1000 });
});
await t('a share never reads another owner or the backup; hidden items are absent because the projection excludes them', async () => {
  const a = JSON.stringify(await call(`/share-sync-api/${SID}/s1/day/2026-11-30`, code));
  assert.ok(!a.includes('OTHER_OWNER_ITEM') && !a.includes('HIDDEN_ITEM_IN_BACKUP'));
  const o = JSON.stringify(await call(`/share-sync-api/${SID_OTHER}/o1/day/2026-11-30`, code));
  assert.ok(o.includes('OTHER_OWNER_ITEM') && !o.includes('VISIBLE_ITEM'));
  assert.ok(reads.every((k) => k.startsWith('sync/')), 'only sync/ keys are read');
  assert.ok(!reads.some((k) => k.startsWith('backup/')), 'backup keys are never read');
  // a sync id of another owner cannot be reached through this share's path
  const x = await call(`/share-sync-api/${SID}/o1/day/2026-11-30`, code);
  assert.equal(x.error, 'stale');
});
const mdCall = async (path, method = 'GET') => { const r = await h({ rawPath: path, headers: {}, requestContext: { http: { method } } }); assert.equal(r.statusCode, 200); assert.match(r.headers['content-type'], /text\/markdown/); assert.equal(r.headers['cache-control'], 'no-store'); return r.body; };
await t('AI llms.txt and day Markdown: notice, syncedAt, escaped, no images, no passcode needed', async () => {
  const idx = await mdCall(`/share-sync-api/ai/${AI}/llms.txt`);
  assert.match(idx, /Notice:/);
  assert.match(idx, /2026-12-02 \d+:\d\d/);
  assert.ok(idx.includes('[2026-11-30](day/2026-11-30.md)'));
  assert.equal(await mdCall(`/share-sync-api/ai/${AI}/index.md`), idx);
  const day = await mdCall(`/share-sync-api/ai/${AI}/day/2026-11-30.md`);
  assert.ok(day.indexOf('Notice:') < day.indexOf('VISIBLE'));
  assert.ok(day.includes('2026-12-02'), 'last sync time is in the document');
  assert.ok(!day.includes('](https://evil.example') && !day.includes('<b>') && !/\u202e/.test(day), 'untrusted text is escaped');
  assert.ok(!day.includes('![') && day.includes('画像は含まれません'), 'photos are counted, never embedded');
  assert.ok(!idx.includes(OWNER) && !idx.includes(SID) && !day.includes(sha256Hex(AI)), 'no owner id, share id or token hash');
});
await t('AI Markdown: revoked token, revoked share, expired token, unknown token, bad day', async () => {
  const gone = (b) => assert.match(b, /^# この共有は読めません/);
  aiRows.get(sha256Hex(AI)).revoked = true; gone(await mdCall(`/share-sync-api/ai/${AI}/llms.txt`)); delete aiRows.get(sha256Hex(AI)).revoked;
  shares.get(SID).revoked = true; gone(await mdCall(`/share-sync-api/ai/${AI}/llms.txt`)); delete shares.get(SID).revoked;
  aiRows.get(sha256Hex(AI)).expiresAt = T0 - 1; gone(await mdCall(`/share-sync-api/ai/${AI}/llms.txt`)); delete aiRows.get(sha256Hex(AI)).expiresAt;
  gone(await mdCall(`/share-sync-api/ai/rts_${'z'.repeat(43)}/llms.txt`));
  gone(await mdCall(`/share-sync-api/ai/${AI}/day/2026-12-25.md`));
  gone(await mdCall(`/share-sync-api/ai/short/llms.txt`));
  assert.match(await mdCall(`/share-sync-api/ai/${AI}/llms.txt`), /^# /);
});
await t('AI Markdown size cap is stated', async () => {
  const items = Array.from({ length: 300 }, (_, i) => ({ id: `entry:b${i}`, kind: 'memo', start: i, end: i, status: 'confirmed', title: `b${i}`, text: 'あ'.repeat(1900), attachments: [], evidence: [] }));
  put(`sync/${OWNER}/s1/days/2026-11-30.json`, { date: '2026-11-30', items, summaries: {}, conversations: {}, captionText: {} });
  const day = await mdCall(`/share-sync-api/ai/${AI}/day/2026-11-30.md`);
  assert.ok(Buffer.byteLength(day) <= 200_000 && day.includes('Truncated here'));
});
await t('missing code never touches storage beyond the share record', async () => {
  reads.length = 0;
  await call(`/share-sync-api/${SID}/s1/day/2026-11-30`, {});
  assert.equal(reads.length, 0);
});
console.log(`\n${n} tests passed`);
