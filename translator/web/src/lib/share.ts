import { DeleteObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { DeleteCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { getConfig } from '../config';
import { ddb, myIdentityId, s3 } from './aws';
import { readSummary } from './captionSummary';
import { getCaptionText } from './oplog/log';
import { REF_VERSION, hashPasscode, selectShareItems, summaryCandidates, type RefSummary, type ReferenceBlock, type ShareCategories } from './shareRef';
import { sharePhotos } from './timeline/load';
import { MAX_IMPORT_BYTES, toShareItems } from './timeline/export';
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
  /** 参照モード (Issue #35) fields; absent on shares made before. */
  v?: number;
  title?: string;
  expiresAt?: number;
  hasPasscode?: boolean;
  views?: number;
  lastViewedAt?: number;
  summaryCount?: number;
}

export interface PublishOptions {
  title: string;
  description: string;
  categories: ShareCategories;
  passcode?: string;
  /** Epoch ms, or undefined for no expiry. */
  expiresAt?: number;
  summaries: RefSummary[];
}

/** Saved caption summaries (Issue #30) of caption runs that may be shared. Summaries only, never the transcript. */
export async function collectSummaries(items: TimelineItem[], shareHiddenIds: ReadonlySet<string>): Promise<RefSummary[]> {
  const out: RefSummary[] = [];
  for (const it of summaryCandidates(items, shareHiddenIds)) {
    const t = await getCaptionText(it.ops![0].id).catch(() => undefined);
    const s = readSummary(t?.summary);
    if (!s) continue;
    out.push({ id: it.id, at: it.start, ...(it.placeName ? { place: it.placeName } : {}), ...(it.sessionId ? { sessionId: it.sessionId } : {}), overview: s.overview, points: s.points, notes: s.notes });
  }
  return out.sort((a, b) => a.at - b.at);
}

export const isShareConfigured = () => !!getConfig().shareBucket && !!getConfig().shareTable;

const table = () => getConfig().shareTable!;
const bucket = () => getConfig().shareBucket!;

/** Every share this user has published (revoked or not), newest first. For "共有を管理". */
export async function listShares(): Promise<ShareRecord[]> {
  const r = await ddb().send(new QueryCommand({ TableName: table(), KeyConditionExpression: 'pk = :pk', ExpressionAttributeValues: { ':pk': await myIdentityId() } }));
  return (r.Items ?? [])
    .filter((i) => !i.revoked)
    .map((i) => ({
      shareId: i.sk as string, createdAt: i.createdAt as number, itemCount: i.itemCount as number, photoCount: i.photoCount as number,
      v: i.v as number | undefined, title: i.title as string | undefined, expiresAt: i.expiresAt as number | undefined, hasPasscode: !!i.passHash,
      views: (i.views as number | undefined) ?? 0, lastViewedAt: i.lastViewedAt as number | undefined, summaryCount: i.summaryCount as number | undefined,
    }))
    .sort((a, b) => b.createdAt - a.createdAt);
}

/**
 * Builds the 参照モード snapshot (Issue #35) and uploads it. Only kinds listed in shareRef.CATEGORY_KINDS can enter;
 * hidden and 共有に出さない items never do; photos only when the 写真 category is on. The Issue #4 `items` shape is kept
 * and a `reference` block is added. The passcode never leaves this function in clear: only a salted PBKDF2 hash is stored.
 */
export async function publishShare(items: TimelineItem[], overrides: Override[], data: TimelineData, opts: PublishOptions): Promise<ShareRecord> {
  if (!isShareConfigured()) throw new Error('共有の機能がまだ用意されていません');
  const shareHiddenIds = new Set(overrides.filter((o) => o.shareHidden).map((o) => o.id));
  const selected = selectShareItems(items, shareHiddenIds, opts.categories);
  const photos = opts.categories.photos ? await sharePhotos(selected, data.blobs, shareHiddenIds) : {};
  const exportItems = toShareItems(selected, photos, shareHiddenIds);
  const summaries = opts.categories.summaries ? opts.summaries : [];
  const publishedAt = new Date().toISOString();
  const reference: ReferenceBlock = { v: REF_VERSION, title: opts.title.trim(), description: opts.description.trim(), publishedAt, categories: opts.categories, summaries };
  const file = {
    app: 're:Translate', schema: SHARE_SCHEMA, version: TIMELINE_SCHEMA_VERSION,
    exportedAt: publishedAt, timezone: 'America/Los_Angeles' as const,
    items: exportItems, reference,
  };
  const body = JSON.stringify(file);
  if (body.length > MAX_IMPORT_BYTES * 0.9) throw new Error('共有する内容が大きすぎます。写真のカテゴリを外すか、「共有に出さない」で減らしてください');
  const pass = opts.passcode ? await hashPasscode(opts.passcode) : undefined;
  const shareId = crypto.randomUUID();
  await s3().send(new PutObjectCommand({ Bucket: bucket(), Key: `share/${shareId}.json`, Body: body, ContentType: 'application/json' }));
  const rec: ShareRecord = { shareId, createdAt: Date.now(), itemCount: exportItems.length, photoCount: Object.keys(photos).length, v: REF_VERSION, title: reference.title, expiresAt: opts.expiresAt, hasPasscode: !!pass, views: 0, summaryCount: summaries.length };
  await ddb().send(new PutCommand({
    TableName: table(),
    Item: {
      pk: await myIdentityId(), sk: shareId, byShareId: shareId, createdAt: rec.createdAt, itemCount: rec.itemCount, photoCount: rec.photoCount, revoked: false,
      v: REF_VERSION, summaryCount: summaries.length, ...(reference.title ? { title: reference.title } : {}), ...(opts.expiresAt ? { expiresAt: opts.expiresAt } : {}),
      ...(pass ? { passSalt: pass.salt, passHash: pass.hash, passIter: pass.iter, failCount: 0 } : {}),
    },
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
