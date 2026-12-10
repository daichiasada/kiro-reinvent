import { MAX_TITLE, hashPasscode, passcodeError } from '../shareRef';

/** Pure part of lib/shareSync/shares.ts (no AWS), so scripts/sharesync-shares-check.mjs can run it. */
export interface SyncShareInput { title: string; passcode: string; expiresAt?: number }
const SK = 'share:';

/** Rejects an input the server would also refuse. The passcode is mandatory. */
export function validateShareInput(i: SyncShareInput, now = Date.now()): string | null {
  if (!i.passcode) return 'パスコードは必須です';
  const pe = passcodeError(i.passcode);
  if (pe) return pe;
  if (!i.title.trim()) return '題名を入力してください';
  if (i.title.trim().length > MAX_TITLE) return `題名は ${MAX_TITLE} 文字以内にしてください`;
  if (i.expiresAt !== undefined && !(i.expiresAt > now)) return '有効期限は今より後にしてください';
  return null;
}

/** A share row that still has to be served: not revoked and not past `expiresAt`. Decides whether a backup publishes a projection. */
export const isActiveShareRow = (r: { revoked?: unknown; expiresAt?: unknown }, now: number): boolean =>
  r.revoked !== true && !(typeof r.expiresAt === 'number' && now > r.expiresAt);

/** The DynamoDB item for a new share. Pure apart from the passcode hashing (WebCrypto). Never contains the plain passcode. */
export async function buildShareItem(identityId: string, shareId: string, i: SyncShareInput, now: number): Promise<Record<string, unknown>> {
  const err = validateShareInput(i, now);
  if (err) throw new Error(err);
  const h = await hashPasscode(i.passcode);
  return {
    pk: identityId, sk: `${SK}${shareId}`, byShareId: shareId, title: i.title.trim(), createdAt: now,
    ...(i.expiresAt !== undefined ? { expiresAt: i.expiresAt } : {}),
    revoked: false, passHash: h.hash, passSalt: h.salt, passIter: h.iter, views: 0,
  };
}

