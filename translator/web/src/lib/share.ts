import { DeleteObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { DeleteCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { getConfig } from '../config';
import { ddb, myIdentityId, s3 } from './aws';
import { readSummary } from './captionSummary';
import { listConvSessions } from './history';
import { getCaptionText } from './oplog/log';
import { captionTextEnabled, oplogEnabled } from './oplog/settings';
import { renderShareMarkdown } from './shareMarkdown';
import { EXTRA_CATEGORIES, REF_VERSION, buildShareFile, filterSummaries, hashPasscode, sanitizeShareItems, selectShareItems, type RefCaptionRun, type RefConv, type RefSummary, type ShareCategories, type ShareExtraPool } from './shareRef';
import { sharePhotos } from './timeline/load';
import { dayKey } from './timeline/time';
import { MAX_IMPORT_BYTES } from './timeline/export';
import type { TimelineData } from './timeline/load';
import type { Override, TimelineItem } from './timeline/types';

/**
 * 共有リンク: a read-only, unauthenticated URL (GitHub Issue #4) of the whole timeline, for a few named people the
 * link is given to (it is not access-controlled beyond the URL itself being unguessable; see REFERENCE_MODE.md).
 *
 * A publish is a SNAPSHOT: the JSON and photos are fixed at publish time, in the same shape the JSON export/import
 * already uses (lib/timeline/export.ts toShareItems/ExportFile), so later edits or deletions on the device never
 * change what has already been shared, and the static viewer bundle (web/share) can read it with no app code.
 *
 * Storage (new ShareBucket, new ShareTable; neither touches any existing bucket, table or Cognito resource):
 *  - S3 `share/<shareId>.json`: the snapshot (ExportFile shape, photos embedded as data URLs, same as JSON export).
 *  - DynamoDB ShareTable: pk = Cognito identity id (owner), sk = shareId. A `byShareId` GSI (pk = shareId) lets the
 *    public read Lambda resolve a shareId without knowing the owner. `revoked` stops the Lambda from serving it;
 *    the S3 object is deleted right after; a failed delete is reported to the owner (see revokeShare).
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
  /** A Markdown copy (share/<id>.md, read through /share-api/<id>/md) was uploaded. Absent on shares made before. */
  hasMd?: boolean;
  /** Period of the snapshot (Las Vegas days, YYYY-MM-DD), for the AI index. Absent on shares made before Issue #40. */
  periodFrom?: string;
  periodTo?: string;
  /** Derived from the record: 'active', 'expired' (past expiresAt, the Lambda refuses it but the object is still stored)
   * or 'purge-pending' (revoked, but the S3 object could not be deleted yet). */
  state?: 'active' | 'expired' | 'purge-pending';
}

export interface PublishOptions {
  title: string;
  description: string;
  categories: ShareCategories;
  passcode?: string;
  /** Epoch ms, or undefined for no expiry. */
  expiresAt?: number;
  /** Also publish share/<id>.md for AI tools. Ignored (no .md at all) for passcode shares: a passcode must never travel in a URL. */
  markdown?: boolean;
  /** The owner ticked the confirmation shown when 会話の履歴 / 字幕の全文 is on. Publishing those without it throws. */
  confirmExtra?: boolean;
}

/** True when a category that carries conversation or caption text is on. */
export const hasExtraCategory = (c: ShareCategories) => EXTRA_CATEGORIES.some((k) => c[k]);

/** Device-side pools for the two opt-in text categories (only what the switches ask for). Filtering by hidden / 共有に出さない
 * happens in shareRef (filterHistory / filterCaptionText). Caption text is read only while the existing 字幕の本文を残す setting allows it. */
export async function loadExtraPool(items: TimelineItem[], cats: ShareCategories): Promise<ShareExtraPool> {
  const history: RefConv[] = [];
  const captionText: RefCaptionRun[] = [];
  if (cats.history) {
    for (const c of await listConvSessions().catch(() => [])) {
      history.push({ id: `conv:${c.id}`, startedAt: c.startedAt, endedAt: c.endedAt, ...(c.title ? { title: c.title } : {}), items: c.items.map((l) => ({ at: l.at, lang: l.lang, original: l.original, translated: l.translated })) });
    }
  }
  if (cats.captionText && oplogEnabled() && captionTextEnabled()) {
    for (const it of items) {
      if (it.kind !== 'captions' || it.hidden || !it.ops?.[0]) continue;
      const t = await getCaptionText(it.ops[0].id).catch(() => undefined);
      if (t?.lines.length) captionText.push({ id: it.id, at: it.start, lines: t.lines.map((l) => ({ at: l.at, en: l.en, ja: l.ja })) });
    }
  }
  return { history, captionText };
}

/** Every saved caption summary (Issue #30) on this device, keyed by the captions item id. A pool only: what may be
 * published is decided by shareRef.filterSummaries (hidden / shareHidden items and sessions, categories). Summaries
 * only, never the transcript. */
export async function loadSummaryPool(items: TimelineItem[]): Promise<RefSummary[]> {
  const out: RefSummary[] = [];
  for (const it of items) {
    if (it.kind !== 'captions' || it.hidden || !it.ops?.[0]) continue;
    const t = await getCaptionText(it.ops[0].id).catch(() => undefined);
    const s = readSummary(t?.summary);
    if (!s) continue;
    out.push({ id: it.id, at: it.start, overview: s.overview, points: s.points, notes: s.notes });
  }
  return out;
}

export const isShareConfigured = () => !!getConfig().shareBucket && !!getConfig().shareTable;

const table = () => getConfig().shareTable!;
const bucket = () => getConfig().shareBucket!;

/** Every share this user has published (revoked or not), newest first. For "共有を管理". */
export async function listShares(): Promise<ShareRecord[]> {
  const r = await ddb().send(new QueryCommand({ TableName: table(), KeyConditionExpression: 'pk = :pk', ExpressionAttributeValues: { ':pk': await myIdentityId() } }));
  return (r.Items ?? [])
    .filter((i) => i.kind !== 'index' && (!i.revoked || i.purgePending))
    .map((i) => ({
      shareId: i.sk as string, createdAt: i.createdAt as number, itemCount: i.itemCount as number, photoCount: i.photoCount as number,
      v: i.v as number | undefined, title: i.title as string | undefined, expiresAt: i.expiresAt as number | undefined, hasPasscode: !!i.passHash,
      views: (i.views as number | undefined) ?? 0, lastViewedAt: i.lastViewedAt as number | undefined, summaryCount: i.summaryCount as number | undefined, hasMd: i.hasMd === true, periodFrom: i.periodFrom as string | undefined, periodTo: i.periodTo as string | undefined,
      state: i.revoked ? ('purge-pending' as const) : typeof i.expiresAt === 'number' && Date.now() > i.expiresAt ? ('expired' as const) : ('active' as const),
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
  const selected = sanitizeShareItems(selectShareItems(items, shareHiddenIds, opts.categories), opts.categories);
  const photos = opts.categories.photos ? await sharePhotos(selected, data.blobs, shareHiddenIds) : {};
  // Summaries are decided here, not trusted from the caller: hidden / shareHidden runs and sessions never get in.
  const summaries = filterSummaries(opts.categories.summaries ? await loadSummaryPool(items) : [], items, shareHiddenIds, opts.categories);
  if (hasExtraCategory(opts.categories) && !opts.confirmExtra) throw new Error('会話の履歴・字幕の全文を共有するには、確認のチェックが必要です');
  const extra = hasExtraCategory(opts.categories) ? await loadExtraPool(items, opts.categories) : undefined;
  const file = buildShareFile(items, shareHiddenIds, photos, { title: opts.title, description: opts.description, publishedAt: new Date().toISOString(), categories: opts.categories, summaries, ...(extra ? { extra } : {}) });
  const exportItems = file.items;
  const reference = file.reference;
  const body = JSON.stringify(file);
  if (body.length > MAX_IMPORT_BYTES * 0.9) throw new Error('共有する内容が大きすぎます。写真のカテゴリを外すか、「共有に出さない」で減らしてください');
  const pass = opts.passcode ? await hashPasscode(opts.passcode) : undefined;
  // The Markdown copy is rendered from the very same `file`, so it equals the JSON. Never for a passcode share.
  const md = opts.markdown && !pass ? renderShareMarkdown(file) : undefined;
  const shareId = crypto.randomUUID();
  if (md !== undefined) await s3().send(new PutObjectCommand({ Bucket: bucket(), Key: `share/${shareId}.md`, Body: md, ContentType: 'text/markdown; charset=utf-8' }));
  try {
    await s3().send(new PutObjectCommand({ Bucket: bucket(), Key: `share/${shareId}.json`, Body: body, ContentType: 'application/json' }));
  } catch (e) {
    if (md !== undefined) await s3().send(new DeleteObjectCommand({ Bucket: bucket(), Key: `share/${shareId}.md` })).catch(() => undefined);
    throw e;
  }
  const times = [...file.items.map((i) => i.start), ...summaries.map((x) => x.at)].filter(Number.isFinite);
  const periodFrom = times.length ? dayKey(Math.min(...times)) : undefined;
  const periodTo = times.length ? dayKey(Math.max(...times)) : undefined;
  const rec: ShareRecord = { shareId, createdAt: Date.now(), itemCount: exportItems.length, photoCount: Object.keys(photos).length, v: REF_VERSION, title: reference.title, expiresAt: opts.expiresAt, hasPasscode: !!pass, views: 0, summaryCount: summaries.length, hasMd: md !== undefined, periodFrom, periodTo };
  await ddb().send(new PutCommand({
    TableName: table(),
    Item: {
      pk: await myIdentityId(), sk: shareId, byShareId: shareId, createdAt: rec.createdAt, itemCount: rec.itemCount, photoCount: rec.photoCount, revoked: false,
      v: REF_VERSION, summaryCount: summaries.length, ...(md !== undefined ? { hasMd: true } : {}), ...(periodFrom ? { periodFrom, periodTo } : {}), ...(reference.title ? { title: reference.title } : {}), ...(opts.expiresAt ? { expiresAt: opts.expiresAt } : {}),
      ...(pass ? { passSalt: pass.salt, passHash: pass.hash, passIter: pass.iter, failCount: 0 } : {}),
    },
  }));
  return rec;
}

/** Deletes share/<id>.json and share/<id>.md (deleting a missing key succeeds). Both are attempted; the first error is thrown. */
async function deleteStored(shareId: string): Promise<void> {
  const r = await Promise.allSettled(['json', 'md'].map((ext) => s3().send(new DeleteObjectCommand({ Bucket: bucket(), Key: `share/${shareId}.${ext}` }))));
  const bad = r.find((x): x is PromiseRejectedResult => x.status === 'rejected');
  if (bad) throw bad.reason;
}

/** Stops the public read Lambda from serving this share and removes the snapshot object.
 * Order: (1) the DynamoDB `revoked` flag (the only thing the Lambda checks, so no new content or presigned URL is
 * issued from this moment on), (2) the S3 delete. When (2) fails the record stays revoked, is marked `purgePending`
 * so it still shows in the owner's list for a retry, and an error is thrown that says so. A presigned URL handed out
 * in the 300 seconds before the revoke keeps working until it expires while the object exists. */
export async function revokeShare(shareId: string): Promise<void> {
  if (!isShareConfigured()) throw new Error('共有の機能がまだ用意されていません');
  const key = { pk: await myIdentityId(), sk: shareId };
  await ddb().send(new UpdateCommand({ TableName: table(), Key: key, UpdateExpression: 'SET revoked = :t', ExpressionAttributeValues: { ':t': true } }));
  try {
    await deleteStored(shareId);
  } catch (e) {
    await ddb().send(new UpdateCommand({ TableName: table(), Key: key, UpdateExpression: 'SET purgePending = :t', ExpressionAttributeValues: { ':t': true } })).catch(() => undefined);
    throw new Error(`リンクは取り消しました (これ以上は開けません)。ただし保存されている内容の削除に失敗しました: ${e instanceof Error ? e.message : String(e)}。直前の 5 分以内に開かれた一時 URL は、期限 (最長 5 分) まで読める可能性があります。一覧の「削除をやり直す」を押してください`);
  }
  await ddb().send(new UpdateCommand({ TableName: table(), Key: key, UpdateExpression: 'REMOVE purgePending' })).catch(() => undefined);
}

/** Removes the record entirely (for "一覧から消す"; the record itself carries no secret). Deletes the stored snapshot first,
 * so removing a row never leaves an object behind that nothing points to. */
export async function deleteShareRecord(shareId: string): Promise<void> {
  await deleteStored(shareId);
  await ddb().send(new DeleteCommand({ TableName: table(), Key: { pk: await myIdentityId(), sk: shareId } }));
}

export const shareViewerUrl = (shareId: string) => `${location.origin}/share/#${shareId}`;
/** The AI-readable Markdown URL (no passcode, ever, in it). */
export const shareMarkdownUrl = (shareId: string) => `${location.origin}/share-api/${shareId}/md`;

// ---------- AI用インデックス (Issue #40) ----------
// A separate record in the same table (sk `idx:<indexId>`, kind 'index', byShareId = indexId) that lists the share ids the
// owner chose. The public Lambda resolves the list at request time (revoked / expired / passcode shares are dropped there),
// serving it at /share-api/<indexId>/llms.txt. Same IAM as shares (own pk). No passcode, no global listing.
export const INDEX_DEFAULT_TITLE = 're:Invent 2026 の記録 (AI用)';
export const INDEX_MAX_MEMBERS = 50;
export interface IndexRecord { indexId: string; createdAt: number; title: string; members: string[]; expiresAt?: number; expired: boolean }

/** Shares that may be put in an index: active, not expired, no passcode, with a Markdown copy. */
export const indexCandidates = (shares: ShareRecord[]) => shares.filter((s) => s.state === 'active' && s.v === 2 && !s.hasPasscode && s.hasMd).slice(0, INDEX_MAX_MEMBERS);

export const indexUrl = (indexId: string) => `${location.origin}/share-api/${indexId}/llms.txt`;

export async function listIndexes(): Promise<IndexRecord[]> {
  const r = await ddb().send(new QueryCommand({ TableName: table(), KeyConditionExpression: 'pk = :pk AND begins_with(sk, :p)', ExpressionAttributeValues: { ':pk': await myIdentityId(), ':p': 'idx:' } }));
  return (r.Items ?? [])
    .filter((i) => i.kind === 'index' && !i.revoked)
    .map((i) => ({
      indexId: (i.sk as string).slice(4), createdAt: i.createdAt as number, title: (i.title as string) || INDEX_DEFAULT_TITLE, members: (i.members as string[] | undefined) ?? [],
      expiresAt: i.expiresAt as number | undefined, expired: typeof i.expiresAt === 'number' && Date.now() > i.expiresAt,
    }))
    .sort((a, b) => b.createdAt - a.createdAt);
}

export async function publishIndex(opts: { title: string; members: string[]; expiresAt?: number }): Promise<IndexRecord> {
  if (!isShareConfigured()) throw new Error('共有の機能がまだ用意されていません');
  const members = [...new Set(opts.members)].slice(0, INDEX_MAX_MEMBERS);
  if (!members.length) throw new Error('インデックスに入れる共有を 1 つ以上選んでください');
  const indexId = crypto.randomUUID();
  const title = opts.title.trim().slice(0, 100) || INDEX_DEFAULT_TITLE;
  const createdAt = Date.now();
  await ddb().send(new PutCommand({
    TableName: table(),
    Item: { pk: await myIdentityId(), sk: `idx:${indexId}`, byShareId: indexId, kind: 'index', createdAt, title, members, origin: location.origin, revoked: false, ...(opts.expiresAt ? { expiresAt: opts.expiresAt } : {}) },
  }));
  return { indexId, createdAt, title, members, expiresAt: opts.expiresAt, expired: false };
}

/** Stops the index from listing anything at once (the Lambda checks `revoked`), and drops the stored list. */
export async function revokeIndex(indexId: string): Promise<void> {
  if (!isShareConfigured()) throw new Error('共有の機能がまだ用意されていません');
  await ddb().send(new UpdateCommand({ TableName: table(), Key: { pk: await myIdentityId(), sk: `idx:${indexId}` }, UpdateExpression: 'SET revoked = :t REMOVE members', ExpressionAttributeValues: { ':t': true } }));
}
