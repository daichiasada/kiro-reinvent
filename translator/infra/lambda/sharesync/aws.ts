import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { DynamoDBDocumentClient, GetCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { FAIL_WINDOW_MS, MAX_FAILS, type ShareRec } from './passcode';
import type { AiTokenRow, Store } from './index';

const REGION = process.env.AWS_REGION ?? 'us-west-2';
const TABLE = process.env.SHARE_SYNC_TABLE ?? '';
const BUCKET = process.env.SHARE_SYNC_BUCKET ?? '';
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({ region: REGION }));
const s3 = new S3Client({ region: REGION });
const isConditionFailed = (e: unknown) => (e as { name?: string }).name === 'ConditionalCheckFailedException';

async function reload(rec: ShareRec): Promise<ShareRec | undefined> {
  const r = await ddb.send(new GetCommand({ TableName: TABLE, Key: { pk: rec.pk, sk: rec.sk } }));
  return r.Item as ShareRec | undefined;
}

export const awsStore: Store = {
  async findAiToken(hash) {
    const r = await ddb.send(new QueryCommand({ TableName: TABLE, IndexName: 'byAiHash', KeyConditionExpression: 'byAiHash = :h', ExpressionAttributeValues: { ':h': hash }, Limit: 1 }));
    return r.Items?.[0] as AiTokenRow | undefined;
  },
  async touchAi(row, now) {
    await ddb.send(new UpdateCommand({ TableName: TABLE, Key: { pk: row.pk, sk: row.sk }, UpdateExpression: 'SET lastUsedAt = :n', ConditionExpression: 'attribute_exists(pk)', ExpressionAttributeValues: { ':n': now } }));
  },
  async findShare(shareId) {
    const r = await ddb.send(new QueryCommand({ TableName: TABLE, IndexName: 'byShareId', KeyConditionExpression: 'byShareId = :id', ExpressionAttributeValues: { ':id': shareId }, Limit: 1 }));
    return r.Items?.[0] as ShareRec | undefined;
  },
  async getPointer(pk) {
    const r = await ddb.send(new GetCommand({ TableName: TABLE, Key: { pk, sk: 'proj' } }));
    const i = r.Item;
    if (!i || typeof i.currentSyncId !== 'string' || typeof i.syncedAt !== 'number') return undefined;
    return { currentSyncId: i.currentSyncId, syncedAt: i.syncedAt, ...(typeof i.prevSyncId === 'string' ? { prevSyncId: i.prevSyncId } : {}) };
  },
  // Same atomic reservation as lambda/share/index.ts: one conditional UpdateItem BEFORE the PBKDF2 check.
  async reserveAttempt(rec, now) {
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
        const cur = await reload(rec);
        if (!cur || cur.revoked) return 'locked';
        rec.failSince = cur.failSince;
        rec.failCount = cur.failCount;
      }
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
  },
  async refundAttempt(rec, since) {
    await ddb.send(new UpdateCommand({
      TableName: TABLE, Key: { pk: rec.pk, sk: rec.sk }, UpdateExpression: 'ADD failCount :neg',
      ConditionExpression: 'attribute_exists(pk) AND failSince = :since AND failCount > :zero',
      ExpressionAttributeValues: { ':neg': -1, ':zero': 0, ':since': since },
    }));
  },
  async countView(rec, now) {
    await ddb.send(new UpdateCommand({
      TableName: TABLE, Key: { pk: rec.pk, sk: rec.sk }, UpdateExpression: 'ADD #v :one SET lastViewedAt = :now', ConditionExpression: 'attribute_exists(pk)',
      ExpressionAttributeNames: { '#v': 'views' }, ExpressionAttributeValues: { ':one': 1, ':now': now },
    }));
  },
  async getJson(key) {
    try {
      const r = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
      return JSON.parse(await r.Body!.transformToString('utf-8'));
    } catch (e) {
      const n = (e as { name?: string }).name;
      if (n === 'NoSuchKey' || n === 'NotFound') return undefined;
      throw e;
    }
  },
  async getBytes(key, maxBytes) {
    try {
      const r = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
      if (typeof r.ContentLength !== 'number' || r.ContentLength > maxBytes) { (r.Body as { destroy?: () => void } | undefined)?.destroy?.(); return 'too_large'; }
      return await r.Body!.transformToByteArray();
    } catch (e) {
      const n = (e as { name?: string }).name;
      if (n === 'NoSuchKey' || n === 'NotFound') return undefined;
      throw e;
    }
  },
  presign: (key, seconds) => getSignedUrl(s3, new GetObjectCommand({ Bucket: BUCKET, Key: key }), { expiresIn: seconds }),
};
