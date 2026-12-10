// Duplicate photo finder (Issue #39). READ ONLY for the user's data: reads backup/<identityId>/data.json and writes
// backup/<identityId>/dedupe/report.json. It never deletes or changes photos, data.json or blobs.
// The identity comes only from the caller's Cognito ID token (header x-id-token), resolved by Cognito GetId, which validates
// the token's signature and expiry. The Function URL request context carries no Cognito identity id for these credentials.
// The body is never used for identity. The token is never logged.
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { buildReport } from './group';

const BUCKET = process.env.BACKUP_BUCKET ?? '';
const s3 = new S3Client({ region: process.env.AWS_REGION });
export const IDENTITY_RE = /^us-west-2:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const IDENTITY_POOL_ID = process.env.IDENTITY_POOL_ID ?? '';
const USER_POOL_PROVIDER = process.env.USER_POOL_PROVIDER ?? '';
const MAX_DATA_BYTES = 30_000_000;

const json = (statusCode: number, body: unknown) => ({ statusCode, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }, body: JSON.stringify(body) });

/** Resolves the identity id of an ID token via Cognito GetId (unauthenticated API; Cognito validates the token). */
export async function identityFromToken(token: unknown): Promise<string | undefined> {
  if (typeof token !== 'string' || token.length < 20 || token.length > 8192 || !IDENTITY_POOL_ID || !USER_POOL_PROVIDER) return undefined;
  try {
    const res = await fetch(`https://cognito-identity.${process.env.AWS_REGION}.amazonaws.com/`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-amz-json-1.1', 'x-amz-target': 'AWSCognitoIdentityService.GetId' },
      body: JSON.stringify({ IdentityPoolId: IDENTITY_POOL_ID, Logins: { [USER_POOL_PROVIDER]: token } }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      console.error('GetId rejected', res.status, String(((await res.json().catch(() => ({}))) as { __type?: string }).__type ?? '').slice(0, 60));
      return undefined;
    }
    const id = ((await res.json()) as { IdentityId?: string }).IdentityId;
    return typeof id === 'string' && IDENTITY_RE.test(id) ? id : undefined;
  } catch (e: any) {
    console.error('GetId failed', e?.name);
    return undefined;
  }
}

export async function handler(event: any) {
  const method = event?.requestContext?.http?.method;
  if (method !== 'POST') return json(405, { status: 'error', message: 'POST only' });
  const identityId = await identityFromToken(event?.headers?.['x-id-token']);
  if (!identityId) console.error('no identity', Object.keys(event?.headers ?? {}).join(','));
  if (!identityId) return json(403, { status: 'error', message: 'no identity' });
  const prefix = `backup/${identityId}/`;
  let body: string;
  try {
    const r = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: `${prefix}data.json` }));
    if ((r.ContentLength ?? 0) > MAX_DATA_BYTES) return json(413, { status: 'error', message: 'backup too large' });
    body = await r.Body!.transformToString('utf8');
  } catch (e: any) {
    if (e?.name === 'NoSuchKey') return json(404, { status: 'no_backup', message: 'バックアップがありません。先にバックアップを取ってください。' });
    console.error('read failed', e?.name);
    return json(500, { status: 'error', message: 'read failed' });
  }
  let file: any;
  try { file = JSON.parse(body); } catch { return json(422, { status: 'error', message: 'bad backup' }); }
  if (file?.schema !== 'retranslate-backup') return json(422, { status: 'error', message: 'bad backup' });
  const report = buildReport(file, Date.now());
  const key = `${prefix}dedupe/report.json`;
  try {
    await s3.send(new PutObjectCommand({ Bucket: BUCKET, Key: key, Body: JSON.stringify(report), ContentType: 'application/json' }));
  } catch (e: any) {
    console.error('write failed', e?.name);
    return json(500, { status: 'error', message: 'write failed' });
  }
  return json(200, { status: 'ok', reportKey: key, version: report.version, createdAt: report.createdAt, backupCreatedAt: report.backupCreatedAt, stats: report.stats });
}
