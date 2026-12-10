import { dayFilePath, photoPath, type ProjManifest, type Projection } from './schema';

/**
 * 共有用データの公開 (同期するReadOnly共有)。IO は注入するので、AWS なしで検証できる (scripts/sharesync-publish-check.mjs)。
 *
 * 順序: 写真 -> 日別ファイル -> manifest -> ポインタ。ポインタ (currentSyncId, syncedAt) は最後に条件付きで 1 回だけ動かす。
 * 読む側はポインタが指す syncId だけを読むので、途中で失敗しても前回の共有用データは変わらない。
 * この IO はバックアップ用バケットを一切扱わない。キーはすべて `sync/<identityId>/` の下。
 */
export interface SyncPointer { currentSyncId: string; prevSyncId?: string; syncedAt: number }

export interface PublishIO {
  put(key: string, body: string | Uint8Array, contentType: string): Promise<void>;
  /** Keys under a prefix (all pages). */
  list(prefix: string): Promise<string[]>;
  del(keys: string[]): Promise<void>;
  getJson(key: string): Promise<unknown | undefined>;
  getPointer(): Promise<SyncPointer | undefined>;
  /** One conditional UpdateItem: succeeds only when there is no pointer yet or its syncedAt is older. Returns false when the condition failed. */
  switchPointer(next: SyncPointer): Promise<boolean>;
}

export interface PublishInput {
  identityId: string;
  projection: Projection;
  /** hash -> resized JPEG bytes. Called only for photos the previous sync did not already upload. */
  photos: ReadonlyMap<string, () => Promise<Uint8Array>>;
}

export interface PublishResult { switched: boolean; syncedAt: number; syncId: string; uploadedPhotos: number; uploadedKeys: string[] }

export const syncBase = (identityId: string) => `sync/${identityId}/`;
export const syncPrefix = (identityId: string, syncId: string) => `${syncBase(identityId)}${syncId}/`;
export const photoKey = (identityId: string, hash: string) => `${syncBase(identityId)}${photoPath(hash)}`;

const isManifest = (v: unknown): v is ProjManifest => !!v && typeof v === 'object' && Array.isArray((v as ProjManifest).photos);

/** Publishes one sync. Throws on any upload failure; the pointer is then untouched. */
export async function publishProjection(io: PublishIO, inp: PublishInput): Promise<PublishResult> {
  const { identityId, projection: pr } = inp;
  const m = pr.manifest;
  const sp = syncPrefix(identityId, m.syncId);
  const syncedAt = Date.parse(m.syncedAt);
  if (!Number.isFinite(syncedAt)) throw new Error('syncedAt が正しくありません');

  const ptr = await io.getPointer();
  const prevRaw = ptr ? await io.getJson(`${syncPrefix(identityId, ptr.currentSyncId)}manifest.json`).catch(() => undefined) : undefined;
  const have = new Set(isManifest(prevRaw) ? prevRaw.photos : []);

  const uploadedKeys: string[] = [];
  const put = async (key: string, body: string | Uint8Array, type: string) => { await io.put(key, body, type); uploadedKeys.push(key); };

  let uploadedPhotos = 0;
  for (const h of m.photos) {
    if (have.has(h)) continue;
    const get = inp.photos.get(h);
    if (!get) throw new Error(`写真 ${h} のデータがありません`);
    await put(photoKey(identityId, h), await get(), 'image/jpeg');
    uploadedPhotos++;
  }
  for (const d of m.days) await put(`${sp}${dayFilePath(d.date)}`, JSON.stringify(pr.days[d.date]), 'application/json');
  await put(`${sp}manifest.json`, JSON.stringify(m), 'application/json');

  const next: SyncPointer = { currentSyncId: m.syncId, syncedAt, ...(ptr ? { prevSyncId: ptr.currentSyncId } : {}) };
  const switched = await io.switchPointer(next);
  if (!switched) {
    // A newer sync already won (another device). Remove what this run wrote, best effort.
    await io.del(uploadedKeys.filter((k) => k.startsWith(sp))).catch(() => undefined);
    return { switched: false, syncedAt, syncId: m.syncId, uploadedPhotos, uploadedKeys };
  }
  await gc(io, identityId, next, m, isManifest(prevRaw) ? prevRaw : undefined).catch(() => undefined);
  return { switched: true, syncedAt, syncId: m.syncId, uploadedPhotos, uploadedKeys };
}

/**
 * After a successful switch: keep the current and the previous syncId (a reader that started just before the switch still
 * finds its files), delete older syncId prefixes and photos that neither manifest lists. Best effort. Only keys under
 * `sync/<identityId>/` are ever deleted, and never anything under the current or previous syncId.
 */
async function gc(io: PublishIO, identityId: string, ptr: SyncPointer, cur: ProjManifest, prev?: ProjManifest) {
  const base = syncBase(identityId);
  const keepSync = new Set([ptr.currentSyncId, ptr.prevSyncId].filter((x): x is string => !!x));
  const keepPhotos = new Set([...cur.photos, ...(prev?.photos ?? [])].map((h) => photoKey(identityId, h)));
  const stale: string[] = [];
  for (const k of await io.list(base)) {
    if (!k.startsWith(base)) continue;
    const rest = k.slice(base.length);
    if (rest.startsWith('photos/')) { if (!keepPhotos.has(k)) stale.push(k); continue; }
    const id = rest.split('/')[0];
    if (!keepSync.has(id)) stale.push(k);
  }
  if (stale.length) await io.del(stale);
}
