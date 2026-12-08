import { DeleteCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { getConfig } from '../config';
import { ddb, myIdentityId } from './aws';

/**
 * AIツール(MCP)用のトークン。32 バイトの乱数を base64url にして `rtm_` を付けたもの (infra/lambda/mcp/auth.ts と同じ形)。
 * 生のトークンは発行した瞬間に画面へ 1 度だけ出し、保存もログ出力もしない。表には SHA-256 (hex) だけを書く。
 * 表の行: pk = identity id, sk = tokenId, hash, label, createdAt, expiresAt (なし = null), lastUsedAt (サーバーが書く)。
 */
export interface McpToken {
  tokenId: string;
  label: string;
  createdAt: number;
  expiresAt: number | null;
  lastUsedAt?: number;
}

export const isMcpConfigured = () => !!getConfig().mcpUrl && !!getConfig().mcpTable;
const table = () => getConfig().mcpTable!;

const b64url = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const sha256Hex = async (s: string) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map((x) => x.toString(16).padStart(2, '0')).join('');

export const MCP_LABEL_MAX = 40;
const DAY = 86_400_000;

/** Creates a token row and returns the raw token (the only time it exists). expiresDays: undefined = no expiry. */
export async function mintToken(label: string, expiresDays?: number): Promise<string> {
  const token = `rtm_${b64url(crypto.getRandomValues(new Uint8Array(32)))}`;
  const now = Date.now();
  await ddb().send(new PutCommand({
    TableName: table(),
    Item: {
      pk: await myIdentityId(),
      sk: b64url(crypto.getRandomValues(new Uint8Array(12))),
      hash: await sha256Hex(token),
      label: label.trim().slice(0, MCP_LABEL_MAX) || '名前なし',
      createdAt: now,
      expiresAt: expiresDays ? now + expiresDays * DAY : null,
    },
  }));
  return token;
}

export async function listTokens(): Promise<McpToken[]> {
  const r = await ddb().send(new QueryCommand({ TableName: table(), KeyConditionExpression: 'pk = :pk', ExpressionAttributeValues: { ':pk': await myIdentityId() } }));
  return (r.Items ?? [])
    .map((i) => ({
      tokenId: i.sk as string, label: (i.label as string) ?? '', createdAt: (i.createdAt as number) ?? 0,
      expiresAt: typeof i.expiresAt === 'number' ? (i.expiresAt as number) : null, lastUsedAt: i.lastUsedAt as number | undefined,
    }))
    .sort((a, b) => b.createdAt - a.createdAt);
}

/** Revoke = delete the row; the server then no longer finds the hash. */
export async function deleteToken(tokenId: string): Promise<void> {
  await ddb().send(new DeleteCommand({ TableName: table(), Key: { pk: await myIdentityId(), sk: tokenId } }));
}
