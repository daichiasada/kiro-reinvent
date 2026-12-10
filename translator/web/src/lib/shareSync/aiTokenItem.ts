/**
 * Pure part of the AI tokens of a synced share (no AWS), so scripts/sharesync-ai-check.mjs can run it.
 * Token = `rts_` + 43 base64url chars (32 random bytes), distinct from the old backup MCP's `rtm_`. The raw token exists once, on
 * screen, at minting. Only its SHA-256 hex is stored (ShareSyncTable sk `ai:<tokenId>`, `byAiHash` is the GSI key), with the shareId
 * it belongs to: revoking that human share stops it, revoking the token alone leaves the share.
 */
export const AI_TOKEN_RE = /^rts_[A-Za-z0-9_-]{43}$/;
export const AI_LABEL_MAX = 40;
const DAY = 86_400_000;

const b64url = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const sha256Hex = async (s: string) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map((x) => x.toString(16).padStart(2, '0')).join('');

export async function newAiToken(identityId: string, shareId: string, label: string, expiresDays: number | undefined, now: number): Promise<{ token: string; item: Record<string, unknown> }> {
  const token = `rts_${b64url(crypto.getRandomValues(new Uint8Array(32)))}`;
  const hash = await sha256Hex(token);
  return {
    token,
    item: {
      pk: identityId, sk: `ai:${b64url(crypto.getRandomValues(new Uint8Array(12)))}`, shareId, hash, byAiHash: hash,
      label: label.trim().slice(0, AI_LABEL_MAX) || '名前なし', createdAt: now, expiresAt: expiresDays ? now + expiresDays * DAY : null, revoked: false,
    },
  };
}

/** The AI URL: the token in the path is the credential, so it is a secret (it can appear in request logs). */
export const aiIndexUrl = (origin: string, token: string) => `${origin}/share-sync-api/ai/${token}/llms.txt`;

export const kiroConfig = (endpoint: string, token: string) => JSON.stringify({ mcpServers: { 'retranslate-share': { url: endpoint, headers: { Authorization: `Bearer ${token}` } } } }, null, 2);
export const claudeCommand = (endpoint: string, token: string) => `claude mcp add --transport http retranslate-share ${endpoint} --header "Authorization: Bearer ${token}"`;
