import type { ProjCaptionLine, ProjConv, ProjDay, ProjItem, ProjManifest, ProjSummary } from './schema';
import type { TimelineItem } from '../timeline/types';

/**
 * 閲覧専用モード (アプリ内の共有表示) のデータ源。READONLY_APP_SHARE.md を参照。
 * 純粋な TypeScript で、AWS SDK、Amplify、IndexedDB、db.ts などの端末内データには触れない。
 * ネットワークは同一オリジンの /share-sync-api/ の GET と、そこで返る署名付き写真 URL だけ。
 * scripts/readonly-guard-check.mjs が、この import 先に禁止モジュールが入らないことを確かめる。
 */
export const SHARED_HASH_RE = /^#\/shared\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const UUID_RE = /^#([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/** `#/shared/<uuid>` から共有 ID を取り出す。合わなければ null。 */
export function parseSharedHash(hash: string): string | null {
  return SHARED_HASH_RE.exec(hash)?.[1].toLowerCase() ?? null;
}

/** 旧 `/ref/#<uuid>` のリンク。共有 ID を返す。`/ref` 以外のパスや、ハッシュが UUID でないものは null。 */
export function legacyRefHash(pathname: string, hash: string): string | null {
  if (!/^\/ref\/?$/.test(pathname) && !/^\/ref\/index\.html$/.test(pathname)) return null;
  return UUID_RE.exec(hash)?.[1].toLowerCase() ?? null;
}

export class ApiError extends Error {
  constructor(public code: string, message: string, public info: { wrong?: boolean; retryAfterSec?: number } = {}) { super(message); }
}

export interface Loaded { syncId: string; syncedAt: number; manifest: ProjManifest }
type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;
export type SharedApi = ReturnType<typeof makeApi>;

/** Calls the sync-share API. The passcode goes in a header (never the URL); later calls use the short session token. */
export function makeApi(shareId: string, fetchFn: FetchFn = (u, i) => fetch(u, i), now: () => number = Date.now) {
  let code = '';
  let session = '';
  let sessionExp = 0;
  const call = async (path: string): Promise<Record<string, unknown>> => {
    const headers: Record<string, string> = {};
    if (session && sessionExp > now()) headers['x-share-session'] = session;
    else if (code) headers['x-share-code'] = encodeURIComponent(code);
    const res = await fetchFn(`/share-sync-api/${shareId}/${path}`, { cache: 'no-store', referrerPolicy: 'no-referrer', credentials: 'omit', headers });
    if (!res.ok) throw new ApiError('http', '読み込めませんでした。しばらくしてから開き直してください。');
    const j = (await res.json()) as Record<string, unknown>;
    if (j.ok !== true) throw new ApiError(String(j.error ?? 'error'), String(j.message ?? '読み込めませんでした'), { wrong: j.wrong === true, retryAfterSec: typeof j.retryAfterSec === 'number' ? j.retryAfterSec : undefined });
    if (typeof j.session === 'string' && typeof j.sessionExp === 'number') { session = j.session; sessionExp = j.sessionExp; }
    return j;
  };
  const withReauth = async (path: string) => {
    try { return await call(path); } catch (e) {
      // The session ended: use the passcode held in memory once.
      if (e instanceof ApiError && e.code === 'passcode' && code) { session = ''; return call(path); }
      throw e;
    }
  };
  return {
    async manifest(passcode?: string): Promise<Loaded> {
      if (passcode !== undefined) { code = passcode; session = ''; }
      const j = await withReauth('manifest');
      return { syncId: String(j.syncId), syncedAt: Number(j.syncedAt), manifest: j.manifest as ProjManifest };
    },
    async day(syncId: string, date: string): Promise<ProjDay> {
      return (await withReauth(`${syncId}/day/${date}`)).day as ProjDay;
    },
    /** A short-lived presigned URL for one photo of that sync. */
    async photoUrl(syncId: string, hash: string): Promise<string> {
      return String((await withReauth(`${syncId}/photo/${encodeURIComponent(hash)}`)).url);
    },
  };
}

/** A projection item as a TimelineItem, so the timeline components can be reused. Nothing is editable.
 * A conversation keeps its `conv` ref (the id the owner's conversation detail looks up), so the same component finds it in the shim. */
export function toTimelineItem(p: ProjItem): TimelineItem {
  return {
    id: p.id, kind: p.kind, start: p.start, end: p.end, placeName: p.placeName, status: p.status, title: p.title, text: p.text,
    refs: p.kind === 'conv' && p.id.startsWith('conv:') ? [{ type: 'conv', id: p.id.slice('conv:'.length) }] : [], attachments: p.attachments, sessionId: p.sessionId, session: p.session, evidence: p.evidence, edited: p.edited, cover: p.cover, linked: p.linked, links: p.links,
  };
}

export interface SharedData {
  syncId: string;
  syncedAt: number;
  manifest: ProjManifest;
  items: TimelineItem[];
  summaries: Map<string, ProjSummary>;
  conversations: Map<string, ProjConv>;
  captionText: Map<string, ProjCaptionLine[]>;
  /** 項目 id -> 写真の内容ハッシュ */
  photoHashOf: Map<string, string>;
  /** 上限で一部が落ちている (日の truncated、または manifest の dropped) */
  truncated: boolean;
  dropped: { days: number; items: number };
}

const DAY_CONCURRENCY = 4;
const MAX_RESTARTS = 2;

/** 全日を読む (同時 4 件まで)。読む途中で同期が替わった (stale) ら、manifest から読み直す。 */
export async function loadShared(api: SharedApi, first?: Loaded): Promise<SharedData> {
  let loaded = first ?? (await api.manifest());
  for (let attempt = 0; ; attempt++) {
    try { return await readDays(api, loaded); } catch (e) {
      if (e instanceof ApiError && e.code === 'stale' && attempt < MAX_RESTARTS) { loaded = await api.manifest(); continue; }
      throw e;
    }
  }
}

async function readDays(api: SharedApi, loaded: Loaded): Promise<SharedData> {
  const dates = loaded.manifest.days.map((d) => d.date);
  const days: ProjDay[] = new Array(dates.length);
  let next = 0;
  let failed = false; // 1 件失敗したら、ほかの worker は新しい日を読み始めない
  const worker = async () => {
    while (!failed && next < dates.length) {
      const i = next++;
      try { days[i] = await api.day(loaded.syncId, dates[i]); } catch (e) { failed = true; throw e; }
    }
  };
  // 全 worker が止まるのを待ってから失敗を返す (やり直しと読み込み中の要求が重ならないように)
  const done = await Promise.allSettled(Array.from({ length: Math.min(DAY_CONCURRENCY, dates.length) }, worker));
  const bad = done.find((r): r is PromiseRejectedResult => r.status === 'rejected');
  if (bad) throw bad.reason;
  const out: SharedData = {
    syncId: loaded.syncId, syncedAt: loaded.syncedAt, manifest: loaded.manifest, items: [],
    summaries: new Map(), conversations: new Map(), captionText: new Map(), photoHashOf: new Map(),
    truncated: loaded.manifest.days.some((d) => d.truncated) || days.some((d) => d.truncated),
    dropped: loaded.manifest.dropped ?? { days: 0, items: 0 },
  };
  if (out.dropped.days > 0 || out.dropped.items > 0) out.truncated = true;
  for (const d of days) {
    for (const p of d.items) {
      out.items.push(toTimelineItem(p));
      if (p.photo) out.photoHashOf.set(p.id, p.photo);
    }
    for (const [k, v] of Object.entries(d.summaries ?? {})) out.summaries.set(k, v);
    for (const [k, v] of Object.entries(d.conversations ?? {})) out.conversations.set(k, v);
    for (const [k, v] of Object.entries(d.captionText ?? {})) out.captionText.set(k, v);
  }
  return out;
}

/** 閲覧専用のタイムライン画面に渡すもの: 読み込んだ共有と、写真の取得役。 */
export type SharedTimeline = SharedData & { resolver: PhotoResolver };

export interface PhotoResolver { resolve(hash: string): Promise<string>; dispose(): void }
interface ResolverEnv { fetchFn?: FetchFn; createUrl?: (b: Blob) => string; revokeUrl?: (u: string) => void }

/** 写真の署名付き URL を取り、blob にして object URL を返す。同じハッシュは 1 回だけ取る。dispose で全部 revoke する。 */
export function makePhotoResolver(api: SharedApi, syncId: string | (() => string), env: ResolverEnv = {}): PhotoResolver {
  const fetchFn = env.fetchFn ?? ((u, i) => fetch(u, i));
  const createUrl = env.createUrl ?? ((b) => URL.createObjectURL(b));
  const revokeUrl = env.revokeUrl ?? ((u) => URL.revokeObjectURL(u));
  const cache = new Map<string, Promise<string>>();
  const made: string[] = [];
  let disposed = false;
  return {
    resolve(hash) {
      let p = cache.get(hash);
      if (!p) {
        p = (async () => {
          const url = await api.photoUrl(typeof syncId === 'function' ? syncId() : syncId, hash);
          const res = await fetchFn(url, { cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' });
          if (!res.ok) throw new ApiError('http', '写真を読み込めませんでした');
          const obj = createUrl(await res.blob());
          if (disposed) { revokeUrl(obj); throw new ApiError('disposed', '閉じました'); }
          made.push(obj);
          return obj;
        })();
        p.catch(() => cache.delete(hash)); // 失敗は次の表示でやり直せる
        cache.set(hash, p);
      }
      return p;
    },
    dispose() { disposed = true; for (const u of made.splice(0)) revokeUrl(u); cache.clear(); },
  };
}
