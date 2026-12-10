// Live check of DedupeFn with the temp QA user (env QA_EMAIL/QA_PASSWORD). Writes only under the caller's own backup prefix.
//   node test/dedupe-call.mjs [run|cleanup]   (env QA_EMAIL/QA_PASSWORD; QA2_EMAIL/QA2_PASSWORD = second temp user; BACKUP_BUCKET)
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { S3Client, PutObjectCommand, ListObjectVersionsCommand, DeleteObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
const here = dirname(fileURLToPath(import.meta.url));
const webRequire = createRequire(join(here, '../../web/package.json'));
const { Amplify } = webRequire('aws-amplify');
const { signIn, signOut, fetchAuthSession } = webRequire('aws-amplify/auth');
const { SignatureV4 } = webRequire('@smithy/signature-v4');
const { Sha256 } = webRequire('@aws-crypto/sha256-js');
const mode = process.argv[2] ?? 'run';
const SITE = 'https://d2bf5zclm989ck.cloudfront.net';
const cfg = await (await fetch(`${SITE}/config.json`)).json();
Amplify.configure({ Auth: { Cognito: { userPoolId: cfg.userPoolId, userPoolClientId: cfg.userPoolClientId, identityPoolId: cfg.identityPoolId } } });
const OWNER = 'us-west-2:0c111cbf-6954-cf0e-5752-cd3379efb93b';
const u = new URL(cfg.dedupeUrl);
async function login(email, password) {
  await signOut().catch(() => undefined);
  await signIn({ username: email, password });
  const s = await fetchAuthSession({ forceRefresh: true });
  if (s.identityId === OWNER) throw new Error('owner identity, abort');
  const c = s.credentials;
  return { id: s.identityId, idToken: s.tokens.idToken.toString(), creds: { accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey, sessionToken: c.sessionToken } };
}
async function call(creds, token, sign = true) {
  const body = '{}';
  const headers = { host: u.hostname, 'content-type': 'application/json', ...(token ? { 'x-id-token': token } : {}) };
  let req = { method: 'POST', protocol: u.protocol, hostname: u.hostname, path: '/', query: {}, headers, body };
  if (sign) req = await new SignatureV4({ credentials: creds, region: cfg.region, service: 'lambda', sha256: Sha256 }).sign(req);
  const r = await fetch(`${u.protocol}//${u.hostname}/`, { method: 'POST', headers: req.headers, body });
  return [r.status, (await r.text()).slice(0, 300)];
}
// signOut revokes the user's tokens, so the second user's token comes from a child process (no signOut of the first user).
if (mode === 'token') { const t = await login(process.env.QA_EMAIL, process.env.QA_PASSWORD); console.log(JSON.stringify({ id: t.id, idToken: t.idToken })); process.exit(0); }
const A = await login(process.env.QA_EMAIL, process.env.QA_PASSWORD);
const B = process.env.QA2_EMAIL ? JSON.parse(execFileSync(process.execPath, [fileURLToPath(import.meta.url), 'token'], { env: { ...process.env, QA_EMAIL: process.env.QA2_EMAIL, QA_PASSWORD: process.env.QA2_PASSWORD }, encoding: 'utf8' }).trim().split('\n').pop()) : undefined;
if (B && B.id === A.id) throw new Error('same identity');
const bucket = process.env.BACKUP_BUCKET;
const s3 = new S3Client({ region: cfg.region, credentials: A.creds });
const keyOf = (id, f) => `backup/${id}/${f}`;
const guard = (id) => { if (id === OWNER || !id.startsWith('us-west-2:')) throw new Error('bad prefix'); };
guard(A.id); if (B) guard(B.id);
if (mode === 'run') {
  console.log('(d) unsigned', (await call(A.creds, A.idToken, false))[0]);
  console.log('(b1) no token', ...(await call(A.creds, undefined)));
  console.log('(b2) forged token', ...(await call(A.creds, 'eyJhbGciOiJSUzI1NiJ9.' + 'e30'.repeat(30) + '.sig' + 'x'.repeat(40))));
  console.log('(a) no backup', ...(await call(A.creds, A.idToken)));
  const hex = (n) => n.toString(16).padStart(16, '0');
  const rows = [0, 1, 2].map((i) => ({ id: `e${i}`, reportId: 'r', at: 1000 + i, kind: 'photo', photo: { $blob: `backup/x/blobs/entries/e${i}/photo`, type: 'image/jpeg' }, hash: { sha256: 'a'.repeat(64), dhash: hex(0x0123456789abcdefn), v: 1 } }));
  rows[2].hash = { sha256: 'b'.repeat(64), dhash: hex(0xfedcba9876543210n), v: 1 };
  const data = { schema: 'retranslate-backup', createdAt: 5, main: { entries: rows }, blobs: Object.fromEntries(rows.map((r) => [r.photo.$blob, 100])) };
  await s3.send(new PutObjectCommand({ Bucket: bucket, Key: keyOf(A.id, 'data.json'), Body: JSON.stringify(data), ContentType: 'application/json' }));
  const [st, tx] = await call(A.creds, A.idToken);
  console.log('(c) with backup', st, tx);
  const rep = JSON.parse(await (await s3.send(new GetObjectCommand({ Bucket: bucket, Key: keyOf(A.id, 'dedupe/report.json') }))).Body.transformToString());
  console.log('report groups', rep.groups.length, rep.groups.map((g) => g.kind + ':' + g.members.length).join(','));
  if (B) {
    // A's credentials with B's token: the token's identity (B) is used. B has no backup, so no_backup proves B's prefix was resolved, not A's.
    console.log('(b3) A creds + B token', ...(await call(A.creds, B.idToken)));
  }
}
if (mode === 'cleanup') {
  // The temp users' role cannot delete versions; use the operator's AWS credentials, only for the two temp prefixes.
  const admin = new S3Client({ region: cfg.region });
  for (const id of [A.id, ...(B ? [B.id] : [])]) for (const f of ['data.json', 'dedupe/report.json']) {
    const v = await admin.send(new ListObjectVersionsCommand({ Bucket: bucket, Prefix: keyOf(id, f) }));
    for (const x of [...(v.Versions ?? []), ...(v.DeleteMarkers ?? [])]) if (x.Key === keyOf(id, f)) await admin.send(new DeleteObjectCommand({ Bucket: bucket, Key: x.Key, VersionId: x.VersionId }));
  }
  console.log('cleaned');
}
