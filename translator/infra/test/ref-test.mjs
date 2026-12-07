// Throwaway checks for 参照モード (Issue #35) against the disposable ShareTest stack:
//   node test/ref-test.mjs <fnUrl> <bucket> <table>
import { SignatureV4 } from '@smithy/signature-v4';
import { createHash, createHmac } from 'node:crypto';
import { defaultProvider } from '@aws-sdk/credential-provider-node';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand, GetCommand } from '@aws-sdk/lib-dynamodb';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { pbkdf2Sync, randomBytes, randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';

// Minimal Sha256 for SignatureV4 (the sha256-js package is not installed here).
class Sha256 {
  constructor(secret) { this.secret = secret; this.h = secret ? createHmac('sha256', Buffer.from(secret)) : createHash('sha256'); }
  update(d) { this.h.update(typeof d === 'string' ? d : Buffer.from(d)); }
  digest() { return Promise.resolve(new Uint8Array(this.h.digest())); }
  reset() { this.h = this.secret ? createHmac('sha256', Buffer.from(this.secret)) : createHash('sha256'); }
}
const HttpRequest = function (o) { Object.assign(this, { query: {}, ...o }); };
const [fnUrl, bucket, table] = process.argv.slice(2);
const u = new URL(fnUrl);
const signer = new SignatureV4({ credentials: defaultProvider(), region: 'us-west-2', service: 'lambda', sha256: Sha256 });
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'us-west-2' }));
const s3 = new S3Client({ region: 'us-west-2' });
async function call(id, code) {
  const req = new HttpRequest({ method: 'GET', protocol: u.protocol, hostname: u.hostname, path: `/share-api/${id}`, headers: { host: u.hostname, ...(code ? { 'x-share-code': encodeURIComponent(code) } : {}) } });
  const signed = await signer.sign(req);
  const res = await fetch(`${u.protocol}//${u.hostname}${signed.path}`, { method: 'GET', headers: signed.headers });
  return { status: res.status, headers: res.headers, body: await res.json() };
}
async function mk(extra, body = { schema: 'retranslate-timeline-export', version: 1, items: [] }) {
  const id = randomUUID();
  await s3.send(new PutObjectCommand({ Bucket: bucket, Key: `share/${id}.json`, Body: JSON.stringify(body), ContentType: 'application/json' }));
  await ddb.send(new PutCommand({ TableName: table, Item: { pk: 'test:owner', sk: id, byShareId: id, createdAt: Date.now(), revoked: false, ...extra } }));
  return id;
}
const pass = (code, iter = 600000) => { const salt = randomBytes(16); return { passSalt: salt.toString('hex'), passHash: pbkdf2Sync(code, salt, iter, 32, 'sha256').toString('hex'), passIter: iter }; };
const rec = (id) => ddb.send(new GetCommand({ TableName: table, Key: { pk: 'test:owner', sk: id } })).then((r) => r.Item);

// v1: inline data, unchanged shape
let id = await mk({});
let r = await call(id);
assert.equal(r.body.ok, true); assert.ok(r.body.data && !r.body.url); assert.equal(r.headers.get('cache-control'), 'no-store'); assert.equal(r.headers.get('x-robots-tag'), 'noindex, nofollow'); assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
assert.equal((await rec(id)).views, undefined); console.log('v1 inline ok, no counters');
// v2: presigned url, view counter
id = await mk({ v: 2 });
r = await call(id); assert.equal(r.body.v, 2); assert.match(r.body.url, /X-Amz-Signature/);
const got = await fetch(r.body.url); assert.equal(got.status, 200); await call(id);
let x = await rec(id); assert.equal(x.views, 2); assert.ok(x.lastViewedAt); console.log('v2 presigned + views ok');
// expiry, revoked
id = await mk({ v: 2, expiresAt: Date.now() - 1000 }); assert.equal((await call(id)).body.error, 'expired');
id = await mk({ v: 2, expiresAt: Date.now() + 60000 }); assert.equal((await call(id)).body.ok, true);
id = await mk({ v: 2, revoked: true }); assert.equal((await call(id)).body.error, 'revoked'); console.log('expiry/revoked ok');
// passcode
id = await mk({ v: 2, ...pass('correct-horse') });
r = await call(id); assert.equal(r.body.error, 'passcode'); assert.ok(!r.body.url && !r.body.data);
r = await call(id, 'wrong-code-1'); assert.equal(r.body.error, 'passcode'); assert.equal(r.body.wrong, true); assert.ok(!JSON.stringify(r.body).includes('amazonaws'));
r = await call(id, 'correct-horse'); assert.equal(r.body.ok, true); assert.equal((await rec(id)).failCount, 0);
console.log('passcode right/wrong ok');
// lockout: 5 wrong -> locked; even the right code is refused until lockUntil
id = await mk({ v: 2, ...pass('s3cret-pass') });
for (let i = 0; i < 5; i++) assert.equal((await call(id, `bad-guess-${i}`)).body.error, 'passcode');
r = await call(id, 's3cret-pass'); assert.equal(r.body.error, 'locked'); assert.ok(!r.body.url); assert.ok(r.body.retryAfterSec > 800);
console.log('lockout ok');
// non-ASCII passcode, and >6 MB snapshot through presigned URL
id = await mk({ v: 2, ...pass('パスコード日本語1') }); assert.equal((await call(id, 'パスコード日本語1')).body.ok, true);
const big = { schema: 'retranslate-timeline-export', version: 1, items: [], pad: 'x'.repeat(20 * 1024 * 1024) };
id = await mk({ v: 2 }, big); r = await call(id); const bigRes = await fetch(r.body.url); assert.ok((await bigRes.text()).length > 20e6); console.log('20 MB v2 via presigned ok');
id = await mk({}, { ...big, pad: 'x'.repeat(7 * 1024 * 1024) }); r = await call(id).catch((e) => ({ err: String(e) })); console.log('7 MB v1 inline result:', r.err ?? `${r.status} ok=${r.body?.ok} ${r.body?.error ?? ''}`);
console.log('ALL OK');
