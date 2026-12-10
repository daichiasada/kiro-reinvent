import { PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { getConfig } from '../../config';
import { ddb, myIdentityId } from '../aws';
import { newAiToken } from './aiTokenItem';

export { AI_LABEL_MAX, aiIndexUrl, claudeCommand, kiroConfig } from './aiTokenItem';

/** AI tokens of one synced share (ShareSyncTable rows sk `ai:<tokenId>`, shareId = the share). See aiTokenItem.ts. */
export interface AiToken { tokenId: string; shareId: string; label: string; createdAt: number; expiresAt: number | null; revoked: boolean; lastUsedAt?: number }

export const isAiConfigured = () => !!getConfig().shareSyncTable && !!getConfig().mcpShareUrl;
export const mcpShareEndpoint = () => getConfig().mcpShareUrl ?? '';
const table = () => getConfig().shareSyncTable!;

/** Creates a token row and returns the raw token (the only time it exists). expiresDays: undefined = no expiry. */
export async function mintAiToken(shareId: string, label: string, expiresDays?: number): Promise<string> {
  const { token, item } = await newAiToken(await myIdentityId(), shareId, label, expiresDays, Date.now());
  await ddb().send(new PutCommand({ TableName: table(), Item: item }));
  return token;
}

export async function listAiTokens(shareId: string): Promise<AiToken[]> {
  const r = await ddb().send(new QueryCommand({
    TableName: table(), KeyConditionExpression: 'pk = :pk AND begins_with(sk, :s)', FilterExpression: 'shareId = :sid',
    ExpressionAttributeValues: { ':pk': await myIdentityId(), ':s': 'ai:', ':sid': shareId },
  }));
  return (r.Items ?? []).map((i) => ({
    tokenId: i.sk as string, shareId, label: (i.label as string) ?? '', createdAt: (i.createdAt as number) ?? 0,
    expiresAt: typeof i.expiresAt === 'number' ? i.expiresAt : null, revoked: i.revoked === true, lastUsedAt: i.lastUsedAt as number | undefined,
  })).sort((a, b) => b.createdAt - a.createdAt);
}

/** Revokes one token only; the human share stays. The Lambdas refuse a revoked token on the next request. */
export async function revokeAiToken(tokenId: string): Promise<void> {
  await ddb().send(new UpdateCommand({
    TableName: table(), Key: { pk: await myIdentityId(), sk: tokenId }, UpdateExpression: 'SET revoked = :t', ConditionExpression: 'attribute_exists(pk) AND begins_with(sk, :a)',
    ExpressionAttributeValues: { ':t': true, ':a': 'ai:' },
  }));
}
