// Production dependencies (DynamoDB token table, S3 backup bucket). Kept apart so tests can swap them for fakes.
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { DynamoDBDocumentClient, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { IDENTITY_RE, type AuthDeps, type TokenRow } from './auth';
import { MAX_DATA_BYTES, type BackupFile, type BackupSource } from './data';

const REGION = process.env.AWS_REGION ?? 'us-west-2';
const TABLE = process.env.MCP_TABLE ?? '';
const BUCKET = process.env.BACKUP_BUCKET ?? '';
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({ region: REGION }));
const s3 = new S3Client({ region: REGION });

export const authDeps: AuthDeps = {
  now: () => Date.now(),
  async findByHash(hash) {
    const r = await ddb.send(new QueryCommand({
      TableName: TABLE, IndexName: 'byHash', KeyConditionExpression: '#h = :h', ExpressionAttributeNames: { '#h': 'hash' },
      ExpressionAttributeValues: { ':h': hash }, Limit: 1,
    }));
    return r.Items?.[0] as TokenRow | undefined;
  },
  async touch(row, now) {
    // ReturnValues NONE and only lastUsedAt is written (the IAM policy allows nothing else). Never creates a row.
    await ddb.send(new UpdateCommand({
      TableName: TABLE, Key: { pk: row.pk, sk: row.sk }, UpdateExpression: 'SET lastUsedAt = :n',
      ConditionExpression: 'attribute_exists(pk)', ExpressionAttributeValues: { ':n': now }, ReturnValues: 'NONE',
    }));
  },
};

export const backupSource: BackupSource = {
  async load(identityId, knownEtag) {
    if (!IDENTITY_RE.test(identityId)) throw new Error('bad identity');
    try {
      const r = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: `backup/${identityId}/data.json`, IfNoneMatch: knownEtag }));
      if ((r.ContentLength ?? 0) > MAX_DATA_BYTES) throw Object.assign(new Error('too large'), { code: 'too_large' });
      const body = await r.Body!.transformToString('utf8');
      const file = JSON.parse(body) as BackupFile;
      if (file?.schema !== 'retranslate-backup') throw new Error('bad schema');
      return { etag: r.ETag ?? '', file };
    } catch (e) {
      const x = e as { name?: string; $metadata?: { httpStatusCode?: number } };
      if (x.$metadata?.httpStatusCode === 304) return { etag: knownEtag ?? '' };
      if (x.name === 'NoSuchKey' || x.name === 'NotFound') return undefined;
      throw e;
    }
  },
};
