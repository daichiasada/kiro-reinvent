// Lambda Function URL (AuthType AWS_IAM, behind CloudFront with Origin Access Control: the public internet never
// needs AWS credentials, only CloudFront is allowed to invoke this). Serves a published 共有リンク (GitHub Issue #4)
// read-only: GET /share-api/<shareId> -> the snapshot JSON, or 404/410 when unknown or revoked.
//
// This Lambda has its OWN narrow read-only role (DynamoDB Query on a GSI, S3 GetObject under share/*). It never
// uses the browser app's Cognito identity role, so a public caller can read exactly one object class and nothing
// else in the account. See SHARE_DESIGN.md.
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { DynamoDBDocumentClient, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { pbkdf2, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const pbkdf2Async = promisify(pbkdf2);
// 参照モード (Issue #35): v2 records (rec.v === 2) may carry a passcode hash, an expiry and counters; they are
// delivered as a short-lived presigned S3 URL (a Function URL response is capped near 6 MB, a snapshot may be 24 MB).
// v1 records (no `v`) keep the original inline `data` response byte for byte.
//
// Passcode attempt budget: at most MAX_FAILS wrong guesses per FAIL_WINDOW_MS per share (not per caller: behind OAC
// there is no caller identity). `failCount` / `failSince` live on the record. An attempt is RESERVED with one atomic
// conditional UpdateItem BEFORE the PBKDF2 check, so parallel requests cannot exceed the limit (the condition fails
// once failCount reached MAX_FAILS). A correct code gives its own reservation back (ADD -1, only inside the same
// window), so a success never refills the budget an attacker already spent. The lock ends only by time (the window
// started by the first failure ends). Trade-off: anyone holding the link can burn the 5 attempts and block every
// viewer for up to FAIL_WINDOW_MS; accepted for a company-internal link (the owner can revoke and reissue).
const MAX_FAILS = 5;
const FAIL_WINDOW_MS = 15 * 60_000;
const PRESIGN_SECONDS = 300;

const REGION = process.env.AWS_REGION ?? 'us-west-2';
const TABLE = process.env.SHARE_TABLE ?? '';
const BUCKET = process.env.SHARE_BUCKET ?? '';
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({ region: REGION }));
const s3 = new S3Client({ region: REGION });

interface FnUrlEvent {
  rawPath?: string;
  headers?: Record<string, string | undefined>;
  requestContext?: { http?: { method?: string } };
}
interface FnUrlResult {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
}

// Always answers 200 at the HTTP level, even for "not found" / "revoked": CloudFront's custom error pages
// (403/404 -> /index.html, used for the main SPA's client-side routing) apply distribution-wide, not per
// behavior, so a real 404 here would be rewritten into the SPA's index.html before the viewer ever saw it. The
// actual outcome is the `ok` field in the JSON body; the viewer (web/share) checks that, not the status code.
const json = (body: { ok: true; data: unknown } | { ok: true; v: 2; url: string } | { ok: false; error: string; message: string; wrong?: boolean; retryAfterSec?: number }): FnUrlResult => ({
  statusCode: 200,
  headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow', 'referrer-policy': 'no-referrer' },
  body: JSON.stringify(body),
});

const NOT_FOUND = { ok: false as const, error: 'not_found', message: '見つかりません (リンクが間違っているか、取り消されています)' };
const SHARE_ID_RE = /^[0-9a-f-]{36}$/i;

const LOCKED = (ms: number) => json({ ok: false, error: 'locked', message: '失敗が続いたため、しばらく入力できません。時間をおいてやり直してください', retryAfterSec: Math.ceil(ms / 1000) });

/** Milliseconds left of the lock: the window of the first failure while the budget is used up, else 0. */
function lockRemainingMs(rec: Record<string, unknown>, now: number): number {
  const since = rec.failSince;
  if (typeof since !== 'number' || typeof rec.failCount !== 'number') return 0;
  return rec.failCount >= MAX_FAILS && now < since + FAIL_WINDOW_MS ? since + FAIL_WINDOW_MS - now : 0;
}

const isConditionFailed = (e: unknown) => (e as { name?: string }).name === 'ConditionalCheckFailedException';

/** Atomically takes one attempt. Returns the `failSince` of the window it was counted in, or 'locked'. */
async function reserveAttempt(rec: Record<string, unknown>, now: number): Promise<number | 'locked'> {
  const key = { pk: rec.pk, sk: rec.sk };
  const windowStart = now - FAIL_WINDOW_MS;
  for (let round = 0; round < 3; round++) {
    try {
      const u = await ddb.send(new UpdateCommand({
        TableName: TABLE, Key: key,
        UpdateExpression: 'SET failCount = if_not_exists(failCount, :zero) + :one, failSince = if_not_exists(failSince, :now)',
        ConditionExpression: 'attribute_exists(pk) AND (attribute_not_exists(failSince) OR failSince > :windowStart) AND (attribute_not_exists(failCount) OR failCount < :max)',
        ExpressionAttributeValues: { ':zero': 0, ':one': 1, ':now': now, ':windowStart': windowStart, ':max': MAX_FAILS },
        ReturnValues: 'UPDATED_NEW',
      }));
      return (u.Attributes?.failSince as number | undefined) ?? now;
    } catch (e) {
      if (!isConditionFailed(e)) throw e;
      // Re-read the current values (another request may have used up the budget since we read the record). The GSI
      // read is eventually consistent; at worst a lock looks shorter or a window reset is retried next round.
      const cur = (await ddb.send(new QueryCommand({ TableName: TABLE, IndexName: 'byShareId', KeyConditionExpression: 'byShareId = :id', ExpressionAttributeValues: { ':id': rec.byShareId }, Limit: 1 }))).Items?.[0];
      if (!cur || cur.revoked) return 'locked';
      rec.failSince = cur.failSince;
      rec.failCount = cur.failCount;
    }
    // The condition failed: either the budget is used up inside the window (locked), or the window has ended (start a
    // new one, only if the record still has the failSince we read: exactly one request wins the reset).
    const old = rec.failSince;
    if (typeof old === 'number' && old > windowStart) return 'locked';
    try {
      await ddb.send(new UpdateCommand({
        TableName: TABLE, Key: key, UpdateExpression: 'SET failCount = :zero, failSince = :now',
        ConditionExpression: typeof old === 'number' ? 'failSince = :old' : 'attribute_exists(pk) AND attribute_not_exists(failSince)',
        ExpressionAttributeValues: typeof old === 'number' ? { ':zero': 0, ':now': now, ':old': old } : { ':zero': 0, ':now': now },
      }));
      rec.failSince = now;
    } catch (e) {
      if (!isConditionFailed(e)) throw e;
      return 'locked';
    }
  }
  return 'locked';
}

export const handler = async (event: FnUrlEvent): Promise<FnUrlResult> => {
  if (event.requestContext?.http?.method !== 'GET') return json({ ok: false, error: 'method_not_allowed', message: 'GET only' });
  const m = /\/share-api\/([^/]+)$/.exec(event.rawPath ?? '');
  const shareId = m?.[1] ?? '';
  if (!SHARE_ID_RE.test(shareId)) return json(NOT_FOUND);

  const r = await ddb.send(
    new QueryCommand({
      TableName: TABLE,
      IndexName: 'byShareId',
      KeyConditionExpression: 'byShareId = :id',
      ExpressionAttributeValues: { ':id': shareId },
      Limit: 1,
    }),
  );
  const rec = r.Items?.[0];
  if (!rec) return json(NOT_FOUND);
  if (rec.revoked) return json({ ok: false, error: 'revoked', message: 'この共有は取り消されています' });
  const isV2 = rec.v === 2;

  if (isV2) {
    const now = Date.now();
    if (typeof rec.expiresAt === 'number' && now > rec.expiresAt) return json({ ok: false, error: 'expired', message: 'この共有の公開期限が過ぎています' });
    if (rec.passHash) {
      // The code travels in a header (never the URL), is never logged, and the snapshot is not touched before it matches.
      const raw = event.headers?.['x-share-code'];
      let code = '';
      try { code = raw ? decodeURIComponent(raw) : ''; } catch { code = ''; }
      if (!code) return json({ ok: false, error: 'passcode', message: 'パスコードを入力してください' });
      const lockedFor = lockRemainingMs(rec, now);
      if (lockedFor > 0) return LOCKED(lockedFor);
      const reserved = await reserveAttempt(rec, now);
      if (reserved === 'locked') return LOCKED(Math.max(lockRemainingMs(rec, now), 60_000));
      const iter = typeof rec.passIter === 'number' && rec.passIter >= 1000 && rec.passIter <= 2_000_000 ? rec.passIter : 600_000;
      const got = await pbkdf2Async(code.slice(0, 256), Buffer.from(String(rec.passSalt), 'hex'), iter, 32, 'sha256');
      const want = Buffer.from(String(rec.passHash), 'hex');
      if (want.length !== got.length || !timingSafeEqual(got, want)) {
        // The only thing a caller learns is "wrong" or "locked".
        return json({ ok: false, error: 'passcode', message: 'パスコードが違います', wrong: true });
      }
      await ddb.send(new UpdateCommand({
        TableName: TABLE, Key: { pk: rec.pk, sk: rec.sk }, UpdateExpression: 'ADD failCount :neg',
        ConditionExpression: 'attribute_exists(pk) AND failSince = :since AND failCount > :zero',
        ExpressionAttributeValues: { ':neg': -1, ':zero': 0, ':since': reserved },
      })).catch(() => undefined);
    }
    // Counted once the content is released. Best effort: a counter failure must not hide the content.
    await ddb.send(new UpdateCommand({
      TableName: TABLE, Key: { pk: rec.pk, sk: rec.sk }, UpdateExpression: 'ADD #v :one SET lastViewedAt = :now', ConditionExpression: 'attribute_exists(pk)', ExpressionAttributeNames: { '#v': 'views' }, ExpressionAttributeValues: { ':one': 1, ':now': now },
    })).catch(() => undefined);
    const url = await getSignedUrl(s3, new GetObjectCommand({ Bucket: BUCKET, Key: `share/${shareId}.json` }), { expiresIn: PRESIGN_SECONDS });
    return json({ ok: true, v: 2, url });
  }

  try {
    const obj = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: `share/${shareId}.json` }));
    const data = JSON.parse(await obj.Body!.transformToString('utf-8'));
    return json({ ok: true, data });
  } catch (e) {
    const name = (e as { name?: string }).name;
    if (name === 'NoSuchKey' || name === 'NotFound') return json(NOT_FOUND);
    throw e;
  }
};
