import { DeleteCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { getConfig } from '../../config';
import { ddb, myIdentityId } from '../aws';
import { buildShareItem, validateShareInput, type SyncShareInput } from './shareItem';

/**
 * 同期するReadOnly共有の管理 (作成者側)。共有は発行時点のスナップショットではなく、同期済みデータへのアクセス権。
 * ShareSyncTable: pk = identityId, sk = `share:<shareId>`。パスコードは必須で、保存するのはソルト付きハッシュだけ。
 * 共有を取り消すと、その共有に紐づく AI トークン (sk `ai:<tokenId>`, shareId 付き) も無効にする。
 */
export type { SyncShareInput };
export interface SyncShareRecord {
  shareId: string; title: string; createdAt: number; expiresAt?: number; revoked: boolean; views: number; lastViewedAt?: number;
  state: 'active' | 'expired' | 'revoked';
}

export const isShareSyncTableConfigured = () => !!getConfig().shareSyncTable;
const table = () => getConfig().shareSyncTable!;
const SK = 'share:';
export { buildShareItem, validateShareInput };

export const syncShareViewerUrl = (shareId: string) => `${location.origin}/#/shared/${shareId}`;

export async function createSyncShare(i: SyncShareInput): Promise<SyncShareRecord> {
  if (!isShareSyncTableConfigured()) throw new Error('共有の機能がまだ用意されていません');
  const err = validateShareInput(i);
  if (err) throw new Error(err);
  const now = Date.now();
  const shareId = crypto.randomUUID();
  const item = await buildShareItem(await myIdentityId(), shareId, i, now);
  await ddb().send(new PutCommand({ TableName: table(), Item: item, ConditionExpression: 'attribute_not_exists(pk)' }));
  return { shareId, title: item.title as string, createdAt: now, expiresAt: i.expiresAt, revoked: false, views: 0, state: 'active' };
}

export async function listSyncShares(): Promise<SyncShareRecord[]> {
  const r = await ddb().send(new QueryCommand({ TableName: table(), KeyConditionExpression: 'pk = :pk AND begins_with(sk, :s)', ExpressionAttributeValues: { ':pk': await myIdentityId(), ':s': SK } }));
  const now = Date.now();
  return (r.Items ?? []).map((i) => ({
    shareId: String(i.byShareId), title: String(i.title ?? ''), createdAt: Number(i.createdAt), expiresAt: typeof i.expiresAt === 'number' ? i.expiresAt : undefined,
    revoked: i.revoked === true, views: Number(i.views ?? 0), lastViewedAt: typeof i.lastViewedAt === 'number' ? i.lastViewedAt : undefined,
    state: i.revoked === true ? ('revoked' as const) : typeof i.expiresAt === 'number' && now > i.expiresAt ? ('expired' as const) : ('active' as const),
  })).sort((a, b) => b.createdAt - a.createdAt);
}

/** Revokes the share and every AI token of that share (the Lambdas also check the share on each request). */
export async function revokeSyncShare(shareId: string): Promise<void> {
  const pk = await myIdentityId();
  await ddb().send(new UpdateCommand({ TableName: table(), Key: { pk, sk: `${SK}${shareId}` }, UpdateExpression: 'SET revoked = :t', ConditionExpression: 'attribute_exists(pk)', ExpressionAttributeValues: { ':t': true } }));
  const r = await ddb().send(new QueryCommand({
    TableName: table(), KeyConditionExpression: 'pk = :pk AND begins_with(sk, :s)', FilterExpression: 'shareId = :sid',
    ExpressionAttributeValues: { ':pk': pk, ':s': 'ai:', ':sid': shareId },
  }));
  for (const t of r.Items ?? []) {
    await ddb().send(new UpdateCommand({ TableName: table(), Key: { pk, sk: t.sk }, UpdateExpression: 'SET revoked = :t', ExpressionAttributeValues: { ':t': true } }));
  }
}

/** Removes a revoked or expired row from the list. Only rows that cannot be served any more. */
export async function deleteSyncShare(shareId: string): Promise<void> {
  const pk = await myIdentityId();
  await ddb().send(new DeleteCommand({ TableName: table(), Key: { pk, sk: `${SK}${shareId}` }, ConditionExpression: 'revoked = :t', ExpressionAttributeValues: { ':t': true } }));
}
