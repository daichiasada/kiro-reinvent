import { DeleteObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { DeleteCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { getConfig } from '../config';
import { ddb, myIdentityId, s3 } from './aws';
import { sharePhotos } from './timeline/load';
import { toShareItems } from './timeline/export';
import type { TimelineData } from './timeline/load';
import { TIMELINE_SCHEMA_VERSION } from './timeline/types';
import type { Override, TimelineItem } from './timeline/types';

/**
 * 共有リンク: a read-only, unauthenticated URL (GitHub Issue #4) of the whole timeline, for a few named people the
 * link is given to (it is not access-controlled beyond the URL itself being unguessable; see SHARE_DESIGN.md).
 *
 * A publish is a SNAPSHOT: the JSON and photos are fixed at publish time, in the same shape the JSON export/import
 * already uses (lib/timeline/export.ts toShareItems/ExportFile), so later edits or deletions on the device never
 * change what has already been shared, and the static viewer bundle (web/share) can read it with no app code.
 *
 * Storage (new ShareBucket, new ShareTable; neither touches any existing bucket, table or Cognito resource):
 *  - S3 `share/<shareId>.json`: the snapshot (ExportFile shape, photos embedded as data URLs, same as JSON export).
 *  - DynamoDB ShareTable: pk = Cognito identity id (owner), sk = shareId. A `byShareId` GSI (pk = shareId) lets the
 *    public read Lambda resolve a shareId without knowing the owner. `revoked` stops the Lambda from serving it;
 *    the S3 object is deleted at the same time (best effort) so nothing of the old snapshot is left reachable even
 *    if someone kept a copy of the (still bucket-private) key.
 *  - IAM (role.addToPrincipalPolicy in the stack) scopes writes to the caller's own identity id, the same
 *    LeadingKeys / own-prefix pattern as LocationTable and BackupBucket.
 */
export const SHARE_SCHEMA = 'retranslate-timeline-export';

export interface ShareRecord {
  shareId: string;
  createdAt: number;
  itemCount: number;
  photoCount: number;
}

export const isShareConfigured = () => !!getConfig().shareBucket && !!getConfig().shareTable;

const table = () => getConfig().shareTable!;
const bucket = () => getConfig().shareBucket!;

/** Every share this user has published (revoked or not), newest first. For "共有を管理". */
export async function listShares(): Promise<ShareRecord[]> {
  const r = await ddb().send(new QueryCommand({ TableName: table(), KeyConditionExpression: 'pk = :pk', ExpressionAttributeValues: { ':pk': await myIdentityId() } }));
  return (r.Items ?? [])
    .filter((i) => !i.revoked)
    .map((i) => ({ shareId: i.sk as string, createdAt: i.createdAt as number, itemCount: i.itemCount as number, photoCount: i.photoCount as number }))
    .sort((a, b) => b.createdAt - a.createdAt);
}

/** Builds the snapshot and uploads it. Returns the share id (the viewer URL is built by the caller: /share/#<id>). */
export async function publishShare(items: TimelineItem[], overrides: Override[], data: TimelineData): Promise<ShareRecord> {
  if (!isShareConfigured()) throw new Error('共有の機能がまだ用意されていません');
  const shareHiddenIds = new Set(overrides.filter((o) => o.shareHidden).map((o) => o.id));
  const photos = await sharePhotos(items, data.blobs, shareHiddenIds);
  const exportItems = toShareItems(items, photos, shareHiddenIds);
  const file = {
    app: 're:Translate', schema: SHARE_SCHEMA, version: TIMELINE_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(), timezone: 'America/Los_Angeles' as const,
    items: exportItems,
  };
  const shareId = crypto.randomUUID();
  await s3().send(new PutObjectCommand({ Bucket: bucket(), Key: `share/${shareId}.json`, Body: JSON.stringify(file), ContentType: 'application/json' }));
  const rec: ShareRecord = { shareId, createdAt: Date.now(), itemCount: exportItems.length, photoCount: Object.keys(photos).length };
  await ddb().send(new PutCommand({
    TableName: table(),
    Item: { pk: await myIdentityId(), sk: shareId, byShareId: shareId, createdAt: rec.createdAt, itemCount: rec.itemCount, photoCount: rec.photoCount, revoked: false },
  }));
  return rec;
}

/** Stops the public read Lambda from serving this share, and removes the snapshot object (best effort: the
 * DynamoDB flip is what actually matters, since that is the only thing the Lambda checks). */
export async function revokeShare(shareId: string): Promise<void> {
  if (!isShareConfigured()) throw new Error('共有の機能がまだ用意されていません');
  await ddb().send(new UpdateCommand({
    TableName: table(), Key: { pk: await myIdentityId(), sk: shareId },
    UpdateExpression: 'SET revoked = :t', ExpressionAttributeValues: { ':t': true },
  }));
  await s3().send(new DeleteObjectCommand({ Bucket: bucket(), Key: `share/${shareId}.json` })).catch(() => undefined);
}

/** Removes the record entirely (after a revoke, for "一覧から消す"; the record itself carries no secret). */
export async function deleteShareRecord(shareId: string): Promise<void> {
  await ddb().send(new DeleteCommand({ TableName: table(), Key: { pk: await myIdentityId(), sk: shareId } }));
}

export const shareViewerUrl = (shareId: string) => `${location.origin}/share/#${shareId}`;
