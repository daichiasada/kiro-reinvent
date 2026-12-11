// 同期するReadOnly共有の公開 Lambda (REFERENCE_MODE.md, SHARE_SYNC_DESIGN.md). Function URL behind CloudFront (OAC).
//   GET /share-sync-api/<shareId>/manifest                      current manifest (+ a short session token)
//   GET /share-sync-api/<shareId>/<syncId>/day/<YYYY-MM-DD>     one day file of that sync
//   GET /share-sync-api/<shareId>/<syncId>/photo/<hash>         a 5 minute presigned URL for one photo of that sync
// Reads ONLY the projection (ShareSyncTable pointer, ShareSyncBucket sync/<owner>/...). It has no permission on the backup
// bucket or the legacy share bucket. Always HTTP 200 with {ok:false,error} (CloudFront rewrites 403/404, see lambda/share).
// The passcode is mandatory and travels in the x-share-code header, never the URL.
import { createHash } from 'node:crypto';
import { dayMarkdown, indexMarkdown, type DayDoc } from './markdown';
import { checkCode, checkSession, lockRemainingMs, mintSession, type ShareRec } from './passcode';

export interface Pointer { currentSyncId: string; prevSyncId?: string; syncedAt: number }
/** One AI token row (ShareSyncTable sk `ai:<tokenId>`, GSI byAiHash). Only the SHA-256 hex of the token is stored. */
export interface AiTokenRow { pk: string; sk: string; shareId: string; hash: string; label?: string; expiresAt?: number | null; revoked?: boolean; lastUsedAt?: number }
export const AI_TOKEN_RE = /^rts_[A-Za-z0-9_-]{43}$/;
export const sha256Hex = (s: string) => createHash('sha256').update(s).digest('hex');

export interface Store {
  findAiToken(hash: string): Promise<AiTokenRow | undefined>;
  touchAi(row: AiTokenRow, now: number): Promise<void>;
  findShare(shareId: string): Promise<ShareRec | undefined>;
  getPointer(pk: string): Promise<Pointer | undefined>;
  /** Atomically takes one passcode attempt. Returns the failSince of its window, or 'locked'. */
  reserveAttempt(rec: ShareRec, now: number): Promise<number | 'locked'>;
  /** Gives a reserved attempt back after a correct passcode (same window only). */
  refundAttempt(rec: ShareRec, since: number): Promise<void>;
  countView(rec: ShareRec, now: number): Promise<void>;
  getJson(key: string): Promise<unknown | undefined>;
  /** Raw bytes of one object; 'too_large' (body not read) when ContentLength exceeds maxBytes, undefined when missing. */
  getBytes(key: string, maxBytes: number): Promise<Uint8Array | 'too_large' | undefined>;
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
export const HASH_RE = /^[0-9a-f]{40}$/;

type Body = { ok: true; [k: string]: unknown } | { ok: false; error: string; message: string; wrong?: boolean; retryAfterSec?: number };
const json = (body: Body): FnUrlResult => ({
  statusCode: 200,
  headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow', 'referrer-policy': 'no-referrer' },
  body: JSON.stringify(body),
});
const fail = (error: string, message: string): FnUrlResult => json({ ok: false, error, message });
const AI_GONE = '見つかりません (URL が間違っているか、取り消されています)。';
const md = (text: string, head = false): FnUrlResult => ({
  statusCode: 200,
  headers: { 'content-type': 'text/markdown; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow', 'referrer-policy': 'no-referrer' },
  body: head ? '' : text,
});
const mdMsg = (message: string, head = false) => md(`# この共有は読めません\n\n${message}\n`, head);
const NOT_FOUND = () => fail('not_found', '見つかりません (リンクが間違っているか、取り消されています)');

export interface Manifest {
  syncId: string; syncedAt: string; days: { date: string; items?: number; truncated?: boolean }[]; photos: string[];
  period?: { from: string; to: string } | null; counts?: { days: number; items: number; photos: number }; dropped?: { days: number; items: number };
}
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
    const ai = /\/share-sync-api\/ai\/([^/]+)\/(llms\.txt|index\.md|day\/(\d{4}-\d{2}-\d{2})\.md)$/.exec(event.rawPath ?? '');
    if (ai) return handleAi(ai[1], ai[3], event.requestContext?.http?.method ?? '');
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
    // Only the current sync serves content. The previous sync (kept in the pointer) may hold items the owner has hidden since,
    // so a day of an earlier sync is never served: that reader gets "stale" and reloads. A photo asked for under the current or
    // the previous syncId is served only when the CURRENT manifest lists its hash (the bytes are content addressed, so this
    // lets a reader mid-session keep its photos without exposing anything that was removed).
    if (route.syncId !== ptr.currentSyncId && !(route.kind === 'photo' && route.syncId === ptr.prevSyncId)) return fail('stale', '共有が更新されました。再読み込みしてください');
    const man = await readManifest(ptr.currentSyncId);
    if (!man) return fail('stale', '共有が更新されました。再読み込みしてください');
    const syncedAt = Date.parse(man.syncedAt);
    if (route.kind === 'day') {
      if (!man.days.some((d) => d.date === route.date)) return NOT_FOUND();
      const day = await store.getJson(`${base}${man.syncId}/days/${route.date}.json`);
      if (day === undefined) return NOT_FOUND();
      return json({ ok: true, syncId: man.syncId, syncedAt, day, ...(session ? { session: session.token, sessionExp: session.exp } : {}) });
    }
    // Photos: only keys the current manifest lists.
    if (!man.photos.includes(route.hash)) return NOT_FOUND();
    const url = await store.presign(`${base}photos/${route.hash}.jpg`, PRESIGN_SECONDS);
    return json({ ok: true, syncId: man.syncId, syncedAt, url, ...(session ? { session: session.token, sessionExp: session.exp } : {}) });
  }

  // ---------- AI用 Markdown / llms.txt: /share-sync-api/ai/<aiToken>/... ----------
  // The AI token in the path is the credential (a secret; it can appear in CloudFront/Lambda request logs). Each request re-checks the
  // token (not revoked, not expired), its parent human share (not revoked, not expired) and the pointer. Reads only the projection.
  async function handleAi(token: string, date: string | undefined, method: string): Promise<FnUrlResult> {
    const head = method === 'HEAD';
    try {
      if (method !== 'GET' && !head) return mdMsg('GET だけ使えます。', head);
      if (!AI_TOKEN_RE.test(token)) return mdMsg(AI_GONE, head);
      const hash = sha256Hex(token);
      const row = await store.findAiToken(hash);
      if (!row || row.hash !== hash || !row.sk.startsWith('ai:')) return mdMsg(AI_GONE, head);
      const now = clock();
      if (row.revoked) return mdMsg('この AI 用 URL は取り消されています。', head);
      if (typeof row.expiresAt === 'number' && row.expiresAt <= now) return mdMsg('この AI 用 URL の有効期限が過ぎています。', head);
      const share = await store.findShare(row.shareId);
      // The parent share decides too: revoking the human share stops its AI tokens. The share must belong to the same owner.
      if (!share || share.pk !== row.pk || !share.sk.startsWith('share:') || share.revoked) return mdMsg('この共有は取り消されています。', head);
      if (typeof share.expiresAt === 'number' && now > share.expiresAt) return mdMsg('この共有の公開期限が過ぎています。', head);
      const ptr = await store.getPointer(row.pk);
      if (!ptr) return mdMsg('まだ同期されていません。作成者がクラウド同期をすると読めるようになります。', head);
      const base = `sync/${row.pk}/${ptr.currentSyncId}/`;
      const man = await store.getJson(`${base}manifest.json`);
      if (!isManifest(man) || man.syncId !== ptr.currentSyncId) return mdMsg('まだ同期されていません。', head);
      const syncedAt = Date.parse(man.syncedAt);
      let text: string;
      if (date === undefined) text = indexMarkdown(share.title ?? '', syncedAt, man);
      else {
        if (!man.days.some((d) => d.date === date)) return mdMsg(AI_GONE, head);
        const day = await store.getJson(`${base}days/${date}.json`);
        if (!day || typeof day !== 'object') return mdMsg(AI_GONE, head);
        text = dayMarkdown(share.title ?? '', syncedAt, day as DayDoc);
      }
      if (!row.lastUsedAt || now - row.lastUsedAt >= 60_000) await store.touchAi(row, now).catch(() => undefined);
      return md(text, head);
    } catch (e) {
      console.error('share-sync ai failed', (e as { name?: string }).name);
      return mdMsg('一時的に読めません。しばらくしてからもう一度試してください (temporarily unavailable, please try again).', head);
    }
  }

  function locked(ms: number): FnUrlResult {
    return json({ ok: false, error: 'locked', message: '失敗が続いたため、しばらく入力できません。時間をおいてやり直してください', retryAfterSec: Math.ceil(ms / 1000) });
  }
}
