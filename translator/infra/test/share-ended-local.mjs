// Offline test of the retired legacy share Lambda: every route answers 'この共有は終了しました' with HTTP 200 and the old response shapes,
// and the source imports no AWS SDK (so it cannot touch DynamoDB or S3). Usage: npm run test:share
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { handler, ENDED_MESSAGE } from '../lambda/share/index.ts';

const ID = '0123456789abcdef0123456789abcdef0123';
const call = (rawPath, method = 'GET', headers = {}) => handler({ rawPath, headers, requestContext: { http: { method } } });
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };

for (const method of ['GET', 'HEAD', 'POST']) {
  const j = await call(`/share-api/${ID}`, method);
  ok(j.statusCode === 200 && j.headers['content-type'] === 'application/json' && j.headers['cache-control'] === 'no-store', `json ${method}`);
  const b = JSON.parse(j.body);
  ok(b.ok === false && b.error === 'ended' && b.message === ENDED_MESSAGE && ENDED_MESSAGE === 'この共有は終了しました', `json body ${method}`);
}
const jc = await call(`/share-api/${ID}`, 'GET', { 'x-share-code': 'whatever' });
ok(JSON.parse(jc.body).error === 'ended', 'a passcode header changes nothing');
for (const p of [`/share-api/${ID}/md`, `/share-api/${ID}/llms.txt`, `/share-api/${ID}/index.md`, '/share-api/not-an-id/md']) {
  const r = await call(p);
  ok(r.statusCode === 200 && r.headers['content-type'] === 'text/markdown; charset=utf-8' && r.headers['x-robots-tag'] === 'noindex, nofollow' && r.body.includes('この共有は終了しました'), `md ${p}`);
  const h = await call(p, 'HEAD');
  ok(h.statusCode === 200 && h.body === '', `md HEAD ${p}`);
}
ok(JSON.parse((await call('/share-api/zzz')).body).error === 'ended', 'a malformed id is also ended');
const src = readFileSync(new URL('../lambda/share/index.ts', import.meta.url), 'utf8');
ok(!/@aws-sdk|client-dynamodb|client-s3|process\.env/.test(src), 'source has no AWS SDK import or env read');
console.log(`share-ended-local: ${n} passed`);
