// AI token check for the share MCP. Token = `rts_` + 43 base64url chars; only its SHA-256 hex is stored (ShareSyncTable, GSI byAiHash).
// The owner (pk) and the S3 prefix come ONLY from the stored row. The parent human share is re-checked on every request.
import { AI_TOKEN_RE, sha256Hex, type AiTokenRow, type Store } from '../sharesync/index';
import type { ShareRec } from '../sharesync/passcode';

export type Deps = Pick<Store, 'findAiToken' | 'touchAi' | 'findShare' | 'getPointer' | 'getJson' | 'getBytes'> & { now(): number };
export const IDENTITY_RE = /^us-west-2:[0-9a-f-]{36}$/;

// Fixed-window counters kept in the container (same coarse brake as lambda/mcp/auth.ts).
const WINDOW_MS = 60_000;
const OK_LIMIT = 60;
const FAIL_LIMIT = 5;
const buckets = new Map<string, { start: number; n: number }>();
function hit(key: string, limit: number, now: number, count = true): boolean {
  let b = buckets.get(key);
  if (!b || now - b.start >= WINDOW_MS) {
    if (buckets.size > 5000) buckets.clear();
    b = { start: now, n: 0 };
    buckets.set(key, b);
  }
  if (b.n >= limit) return false;
  if (count) b.n++;
  return true;
}
// Images cost more bandwidth than text, so each token also has its own smaller budget.
const IMAGE_LIMIT = 20;
export const allowImage = (rowSk: string, now: number): boolean => hit(`i:${rowSk}`, IMAGE_LIMIT, now);
export const resetLimits = () => buckets.clear();

export type AuthResult =
  | { ok: true; row: AiTokenRow; share: ShareRec }
  | { ok: false; status: 401 | 429; reason: 'missing' | 'invalid' | 'expired' | 'revoked' | 'rate' };

export async function authenticate(authHeader: string | undefined, ip: string, deps: Deps): Promise<AuthResult> {
  const now = deps.now();
  const failKey = `f:${ip}`;
  if (!hit(failKey, FAIL_LIMIT, now, false)) return { ok: false, status: 429, reason: 'rate' };
  const fail = (reason: 'missing' | 'invalid' | 'expired' | 'revoked'): AuthResult => {
    hit(failKey, FAIL_LIMIT, now);
    return { ok: false, status: 401, reason };
  };
  const m = /^Bearer\s+(\S+)$/i.exec(authHeader ?? '');
  if (!m) return fail('missing');
  if (!AI_TOKEN_RE.test(m[1])) return fail('invalid');
  const hash = sha256Hex(m[1]);
  const row = await deps.findAiToken(hash);
  if (!row || row.hash !== hash || !IDENTITY_RE.test(row.pk ?? '') || !row.sk?.startsWith('ai:')) return fail('invalid');
  if (row.revoked) return fail('revoked');
  if (typeof row.expiresAt === 'number' && row.expiresAt <= now) return fail('expired');
  const share = await deps.findShare(row.shareId);
  // Revoking the human share stops its AI tokens; a share of another owner is never accepted.
  if (!share || share.pk !== row.pk || !share.sk.startsWith('share:') || share.revoked) return fail('revoked');
  if (typeof share.expiresAt === 'number' && now > share.expiresAt) return fail('expired');
  if (!hit(`t:${row.sk}`, OK_LIMIT, now)) return { ok: false, status: 429, reason: 'rate' };
  if (!row.lastUsedAt || now - row.lastUsedAt >= WINDOW_MS) await deps.touchAi(row, now).catch(() => undefined);
  return { ok: true, row, share };
}
