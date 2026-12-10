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
  /** Objects under a prefix (all pages). `modifiedAt` (ms) is the object's last-modified time; GC spares young objects. */
  list(prefix: string): Promise<{ key: string; modifiedAt?: number }[]>;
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
  /** Clock for the GC grace age (tests). Default Date.now(). */
  now?: number;
}

/** GC never deletes an object younger than this: it may belong to another device's publish that has not switched the pointer yet. */
export const GC_GRACE_MS = 30 * 60_000;

export interface PublishResult { switched: boolean; syncedAt: number; syncId: string; uploadedPhotos: number; uploadedKeys: string[] }

export const syncBase = (identityId: string) => `sync/${identityId}/`;
export const syncPrefix = (identityId: string, syncId: string) => `${syncBase(identityId)}${syncId}/`;
export const photoKey = (identityId: string, hash: string) => `${syncBase(identityId)}${photoPath(hash)}`;

const isManifest = (v: unknown): v is ProjManifest => !!v && typeof v === 'object' && Array.isArray((v as ProjManifest).photos);

/** Photo hashes the current (soon previous) sync already has in the bucket. Empty when there is no sync or it cannot be read. */
export async function uploadedPhotoHashes(io: PublishIO, identityId: string): Promise<Set<string>> {
  const ptr = await io.getPointer();
  const raw = ptr ? await io.getJson(`${syncPrefix(identityId, ptr.currentSyncId)}manifest.json`).catch(() => undefined) : undefined;
  return new Set(isManifest(raw) ? raw.photos : []);
}

/** Publishes one sync. Throws on any upload failure; the pointer is then untouched. */
export async function publishProjection(io: PublishIO, inp: PublishInput): Promise<PublishResult> {
  const { identityId, projection: pr } = inp;
  const m = pr.manifest;
  const sp = syncPrefix(identityId, m.syncId);
  const syncedAt = Date.parse(m.syncedAt);
  if (!Number.isFinite(syncedAt)) throw new Error('syncedAt が正しくありません');

  const ptr = await io.getPointer();
  const have = await uploadedPhotoHashes(io, identityId);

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
  await gc(io, identityId, next, m, inp.now ?? Date.now()).catch(() => undefined);
  return { switched: true, syncedAt, syncId: m.syncId, uploadedPhotos, uploadedKeys };
}

/**
 * After a successful switch: keep only the current syncId and the photos the current manifest lists, and delete the rest, so
 * what the owner removed leaves the bucket at this sync (the Lambda serves nothing from an earlier sync, see lambda/sharesync).
 * Objects younger than GC_GRACE_MS are always kept: another device may have uploaded them for a publish that has not switched
 * the pointer yet (its syncId is neither current nor listed anywhere). Best effort. Only keys under `sync/<identityId>/` are
 * ever deleted, and never anything under the current syncId.
 */
async function gc(io: PublishIO, identityId: string, ptr: SyncPointer, cur: ProjManifest, now: number) {
  const base = syncBase(identityId);
  const keepPhotos = new Set(cur.photos.map((h) => photoKey(identityId, h)));
  const stale: string[] = [];
  for (const { key: k, modifiedAt } of await io.list(base)) {
    if (!k.startsWith(base)) continue;
    if (typeof modifiedAt === 'number' && modifiedAt > now - GC_GRACE_MS) continue;
    const rest = k.slice(base.length);
    if (rest.startsWith('photos/')) { if (!keepPhotos.has(k)) stale.push(k); continue; }
    const id = rest.split('/')[0];
    if (id !== ptr.currentSyncId) stale.push(k);
  }
  if (stale.length) await io.del(stale);
}
