// Lambda Function URL (AuthType AWS_IAM, behind CloudFront with Origin Access Control: the public internet never
// needs AWS credentials, only CloudFront is allowed to invoke this). Serves a published 共有リンク (GitHub Issue #4)
// read-only: GET /share-api/<shareId> -> the snapshot JSON, or 404/410 when unknown or revoked.
//
// This Lambda has its OWN narrow read-only role (DynamoDB Query on a GSI, S3 GetObject under share/*). It never
// uses the browser app's Cognito identity role, so a public caller can read exactly one object class and nothing
// else in the account. See SHARE_DESIGN.md.
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { DynamoDBDocumentClient, QueryCommand } from '@aws-sdk/lib-dynamodb';

const REGION = process.env.AWS_REGION ?? 'us-west-2';
const TABLE = process.env.SHARE_TABLE ?? '';
const BUCKET = process.env.SHARE_BUCKET ?? '';
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({ region: REGION }));
const s3 = new S3Client({ region: REGION });

interface FnUrlEvent {
  rawPath?: string;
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
const json = (body: { ok: true; data: unknown } | { ok: false; error: string; message: string }): FnUrlResult => ({
  statusCode: 200,
  headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  body: JSON.stringify(body),
});

const NOT_FOUND = { ok: false as const, error: 'not_found', message: '見つかりません (リンクが間違っているか、取り消されています)' };
const SHARE_ID_RE = /^[0-9a-f-]{36}$/i;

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
