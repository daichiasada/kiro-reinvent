// Passcode handling for the sync share Lambda. Copied from lambda/share/index.ts (legacy, untouched) with the same budget:
// at most MAX_FAILS wrong guesses per FAIL_WINDOW_MS per share. Here the passcode is MANDATORY: a share without passHash is refused.
import { createHmac, pbkdf2, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const pbkdf2Async = promisify(pbkdf2);
export const MAX_FAILS = 5;
export const FAIL_WINDOW_MS = 15 * 60_000;
export const SESSION_MS = 10 * 60_000;

export interface ShareRec {
  pk: string; sk: string; byShareId: string;
  title?: string; createdAt?: number; expiresAt?: number | null; revoked?: boolean;
  passHash?: string; passSalt?: string; passIter?: number;
  views?: number; lastViewedAt?: number; failCount?: number; failSince?: number;
}

/** Milliseconds left of the lock: the window of the first failure while the budget is used up, else 0. */
export function lockRemainingMs(rec: Pick<ShareRec, 'failCount' | 'failSince'>, now: number): number {
  const since = rec.failSince;
  if (typeof since !== 'number' || typeof rec.failCount !== 'number') return 0;
  return rec.failCount >= MAX_FAILS && now < since + FAIL_WINDOW_MS ? since + FAIL_WINDOW_MS - now : 0;
}

export async function checkCode(rec: ShareRec, code: string): Promise<boolean> {
  const iter = typeof rec.passIter === 'number' && rec.passIter >= 1000 && rec.passIter <= 2_000_000 ? rec.passIter : 600_000;
  const got = await pbkdf2Async(code.slice(0, 256), Buffer.from(String(rec.passSalt), 'hex'), iter, 32, 'sha256');
  const want = Buffer.from(String(rec.passHash), 'hex');
  return want.length === got.length && timingSafeEqual(got, want);
}

// A short session token so the viewer does not run PBKDF2 and spend an attempt on every day or photo request. HMAC over
// shareId and expiry with a key only the server knows (the stored hash and salt); it is never valid for another share.
const sessionKey = (rec: ShareRec) => Buffer.from(`${rec.passHash}:${rec.passSalt}`);
export function mintSession(rec: ShareRec, now: number): { token: string; exp: number } {
  const exp = now + SESSION_MS;
  const sig = createHmac('sha256', sessionKey(rec)).update(`${rec.byShareId}.${exp}`).digest('base64url');
  return { token: `${exp}.${sig}`, exp };
}
export function checkSession(rec: ShareRec, token: string | undefined, now: number): boolean {
  const m = /^(\d{10,16})\.([A-Za-z0-9_-]{43})$/.exec(token ?? '');
  if (!m || Number(m[1]) <= now) return false;
  const want = createHmac('sha256', sessionKey(rec)).update(`${rec.byShareId}.${m[1]}`).digest();
  const got = Buffer.from(m[2], 'base64url');
  return got.length === want.length && timingSafeEqual(got, want);
}
