// 同期するReadOnly共有の公開 Lambda (REFERENCE_MODE.md, SHARE_SYNC_DESIGN.md). Function URL behind CloudFront (OAC).
//   GET /share-sync-api/<shareId>/manifest                      current manifest (+ a short session token)
//   GET /share-sync-api/<shareId>/<syncId>/day/<YYYY-MM-DD>     one day file of that sync
//   GET /share-sync-api/<shareId>/<syncId>/photo/<hash>         a 5 minute presigned URL for one photo of that sync
// Reads ONLY the projection (ShareSyncTable pointer, ShareSyncBucket sync/<owner>/...). It has no permission on the backup
// bucket or the legacy share bucket. Always HTTP 200 with {ok:false,error} (CloudFront rewrites 403/404, see lambda/share).
// The passcode is mandatory and travels in the x-share-code header, never the URL.
import { checkCode, checkSession, lockRemainingMs, mintSession, type ShareRec } from './passcode';

export interface Pointer { currentSyncId: string; prevSyncId?: string; syncedAt: number }
export interface Store {
  findShare(shareId: string): Promise<ShareRec | undefined>;
  getPointer(pk: string): Promise<Pointer | undefined>;
  /** Atomically takes one passcode attempt. Returns the failSince of its window, or 'locked'. */
  reserveAttempt(rec: ShareRec, now: number): Promise<number | 'locked'>;
  /** Gives a reserved attempt back after a correct passcode (same window only). */
  refundAttempt(rec: ShareRec, since: number): Promise<void>;
  countView(rec: ShareRec, now: number): Promise<void>;
  getJson(key: string): Promise<unknown | undefined>;
  presign(key: string, seconds: number): Promise<string>;
}

export interface FnUrlEvent {
  rawPath?: string;
  headers?: Record<string, string | undefined>;
  requestContext?: { http?: { method?: string } };
}
export interface FnUrlResult { statusCode: number; headers: Record<string, string>; body: string }

export const PRESIGN_SECONDS = 300;
const SHARE_ID_RE = /^[0-9a-f-]{36}$/i;
const SYNC_ID_RE = /^[0-9a-z-]{1,48}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const HASH_RE = /^[0-9a-f]{40}$/;

type Body = { ok: true; [k: string]: unknown } | { ok: false; error: string; message: string; wrong?: boolean; retryAfterSec?: number };
const json = (body: Body): FnUrlResult => ({
  statusCode: 200,
  headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow', 'referrer-policy': 'no-referrer' },
  body: JSON.stringify(body),
});
const fail = (error: string, message: string): FnUrlResult => json({ ok: false, error, message });
const NOT_FOUND = () => fail('not_found', '見つかりません (リンクが間違っているか、取り消されています)');

interface Manifest { syncId: string; syncedAt: string; days: { date: string }[]; photos: string[] }
const isManifest = (v: unknown): v is Manifest => !!v && typeof v === 'object' && typeof (v as Manifest).syncId === 'string' && Array.isArray((v as Manifest).photos) && Array.isArray((v as Manifest).days) && typeof (v as Manifest).syncedAt === 'string';

export function makeHandler(store: Store, clock: () => number = Date.now) {
  return async (event: FnUrlEvent): Promise<FnUrlResult> => {
    try {
      return await handle(event);
    } catch (e) {
      console.error('share-sync failed', (e as { name?: string }).name);
      return fail('unavailable', '一時的に読めません。しばらくしてからもう一度試してください');
    }
  };

  async function handle(event: FnUrlEvent): Promise<FnUrlResult> {
    if (event.requestContext?.http?.method !== 'GET') return fail('method_not_allowed', 'GET only');
    const m = /\/share-sync-api\/(.+)$/.exec(event.rawPath ?? '');
    const seg = (m?.[1] ?? '').split('/');
    const shareId = seg[0] ?? '';
    if (!SHARE_ID_RE.test(shareId)) return NOT_FOUND();
    let route: { kind: 'manifest' } | { kind: 'day'; syncId: string; date: string } | { kind: 'photo'; syncId: string; hash: string };
    if (seg.length === 2 && seg[1] === 'manifest') route = { kind: 'manifest' };
    else if (seg.length === 4 && SYNC_ID_RE.test(seg[1]) && seg[2] === 'day' && DAY_RE.test(seg[3])) route = { kind: 'day', syncId: seg[1], date: seg[3] };
    else if (seg.length === 4 && SYNC_ID_RE.test(seg[1]) && seg[2] === 'photo' && HASH_RE.test(seg[3])) route = { kind: 'photo', syncId: seg[1], hash: seg[3] };
    else return NOT_FOUND();

    const rec = await store.findShare(shareId);
    if (!rec || !rec.sk.startsWith('share:')) return NOT_FOUND();
    if (rec.revoked) return fail('revoked', 'この共有は取り消されています');
    const now = clock();
    if (typeof rec.expiresAt === 'number' && now > rec.expiresAt) return fail('expired', 'この共有の公開期限が過ぎています');
    // The passcode is mandatory: a record without one is never served.
    if (!rec.passHash || !rec.passSalt) return fail('invalid', 'この共有は設定が正しくないため読めません');

    let session: { token: string; exp: number } | undefined;
    const h = event.headers ?? {};
    if (!checkSession(rec, h['x-share-session'], now)) {
      // The code travels in a header (never the URL), is never logged, and nothing is released before it matches.
      let code = '';
      try { code = h['x-share-code'] ? decodeURIComponent(h['x-share-code']) : ''; } catch { code = ''; }
      if (!code) return fail('passcode', 'パスコードを入力してください');
      const lockedFor = lockRemainingMs(rec, now);
      if (lockedFor > 0) return locked(lockedFor);
      const reserved = await store.reserveAttempt(rec, now);
      if (reserved === 'locked') return locked(Math.max(lockRemainingMs(rec, now), 60_000));
      if (!(await checkCode(rec, code))) return json({ ok: false, error: 'passcode', message: 'パスコードが違います', wrong: true });
      await store.refundAttempt(rec, reserved).catch(() => undefined);
      session = mintSession(rec, now);
    }

    const ptr = await store.getPointer(rec.pk);
    if (!ptr) return fail('not_synced', 'まだ同期されていません。作成者がクラウド同期をすると読めるようになります');
    const base = `sync/${rec.pk}/`;
    const readManifest = async (syncId: string): Promise<Manifest | undefined> => {
      const v = await store.getJson(`${base}${syncId}/manifest.json`);
      return isManifest(v) && v.syncId === syncId ? v : undefined;
    };

    if (route.kind === 'manifest') {
      const man = await readManifest(ptr.currentSyncId);
      if (!man) return fail('not_synced', 'まだ同期されていません。作成者がクラウド同期をすると読めるようになります');
      await store.countView(rec, now).catch(() => undefined);
      return json({ ok: true, syncId: man.syncId, syncedAt: Date.parse(man.syncedAt), manifest: man, ...(session ? { session: session.token, sessionExp: session.exp } : {}) });
    }
    // A reader that started on an earlier sync may ask for that one (only the current and the previous are kept). Never mix syncs.
    if (route.syncId !== ptr.currentSyncId && route.syncId !== ptr.prevSyncId) return fail('stale', '共有が更新されました。再読み込みしてください');
    const man = await readManifest(route.syncId);
    if (!man) return fail('stale', '共有が更新されました。再読み込みしてください');
    const syncedAt = Date.parse(man.syncedAt);
    if (route.kind === 'day') {
      if (!man.days.some((d) => d.date === route.date)) return NOT_FOUND();
      const day = await store.getJson(`${base}${route.syncId}/days/${route.date}.json`);
      if (day === undefined) return NOT_FOUND();
      return json({ ok: true, syncId: man.syncId, syncedAt, day, ...(session ? { session: session.token, sessionExp: session.exp } : {}) });
    }
    // Photos: only keys the manifest of that sync lists.
    if (!man.photos.includes(route.hash)) return NOT_FOUND();
    const url = await store.presign(`${base}photos/${route.hash}.jpg`, PRESIGN_SECONDS);
    return json({ ok: true, syncId: man.syncId, syncedAt, url, ...(session ? { session: session.token, sessionExp: session.exp } : {}) });
  }

  function locked(ms: number): FnUrlResult {
    return json({ ok: false, error: 'locked', message: '失敗が続いたため、しばらく入力できません。時間をおいてやり直してください', retryAfterSec: Math.ceil(ms / 1000) });
  }
}
