// Personal access token check. The token is `rtm_` + 43 base64url chars (32 random bytes). Only its SHA-256 hex is
// stored (McpTokenTable, GSI byHash). The S3 prefix used by the data layer comes ONLY from the stored identityId.
import { createHash } from 'node:crypto';

export interface TokenRow {
  pk: string; // identityId
  sk: string; // tokenId
  hash: string;
  label?: string;
  createdAt?: number;
  /** Epoch ms; missing/null = never expires. */
  expiresAt?: number | null;
  lastUsedAt?: number;
}

export interface AuthDeps {
  findByHash(hash: string): Promise<TokenRow | undefined>;
  touch(row: TokenRow, now: number): Promise<void>;
  now(): number;
}

export const TOKEN_RE = /^rtm_[A-Za-z0-9_-]{43}$/;
export const IDENTITY_RE = /^us-west-2:[0-9a-f-]{36}$/;
export const sha256Hex = (s: string) => createHash('sha256').update(s).digest('hex');

// Fixed-window counters kept in the container (reservedConcurrency is small, so this is a coarse brake, not exact).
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
export const resetLimits = () => buckets.clear();

export type AuthResult =
  | { ok: true; identityId: string; tokenKey: string }
  | { ok: false; status: 401 | 429; reason: 'missing' | 'invalid' | 'expired' | 'rate' };

export async function authenticate(authHeader: string | undefined, ip: string, deps: AuthDeps): Promise<AuthResult> {
  const now = deps.now();
  const failKey = `f:${ip}`;
  if (!hit(failKey, FAIL_LIMIT, now, false)) return { ok: false, status: 429, reason: 'rate' };
  const fail = (reason: 'missing' | 'invalid' | 'expired'): AuthResult => {
    hit(failKey, FAIL_LIMIT, now);
    return { ok: false, status: 401, reason };
  };
  const m = /^Bearer\s+(\S+)$/i.exec(authHeader ?? '');
  if (!m) return fail('missing');
  if (!TOKEN_RE.test(m[1])) return fail('invalid');
  const hash = sha256Hex(m[1]);
  const row = await deps.findByHash(hash);
  if (!row || row.hash !== hash || !IDENTITY_RE.test(row.pk ?? '')) return fail('invalid');
  if (typeof row.expiresAt === 'number' && row.expiresAt <= now) return fail('expired');
  const tokenKey = `t:${row.sk}`;
  if (!hit(tokenKey, OK_LIMIT, now)) return { ok: false, status: 429, reason: 'rate' };
  // lastUsedAt is written at most once a minute per token to keep the write count low.
  if (!row.lastUsedAt || now - row.lastUsedAt >= WINDOW_MS) await deps.touch(row, now).catch(() => undefined);
  return { ok: true, identityId: row.pk, tokenKey };
}
