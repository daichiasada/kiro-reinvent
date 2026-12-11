import { DeleteObjectsCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand } from '@aws-sdk/client-s3';
import { GetCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { getConfig } from '../../config';
import { ddb, myIdentityId, s3 } from '../aws';
import { readSummary } from '../captionSummary';
import { getText } from '../oplog/db';
import { toJpeg } from '../image';
import { EXPORT_PHOTO_SIDE } from '../timeline/export';
import { loadTimeline } from '../timeline/load';
import { keyItemId, photoHashKey } from './hashKey';
import { buildProjection } from './project';
import { isActiveShareRow } from './shareItem';
import { publishProjection, uploadedPhotoHashes, type PublishIO, type SyncPointer } from './publish';
import type { ProjCaptionLine, ProjConv, ProjSummary } from './schema';

/**
 * Glue between the app and publishProjection (AWS). The projection is built from what the owner sees right now
 * (loadTimeline: timeline items with Override.hidden applied) and published right after the cloud backup's data.json is
 * written. It never reads the trash store (trashed photos are not in `entries`) and never touches the BackupBucket.
 */
export const isShareSyncConfigured = () => !!getConfig().shareSyncBucket && !!getConfig().shareSyncTable;

const STATUS_KEY = 'shareSyncStatus';
export interface ShareSyncStatus { ok: boolean; at: number; /** last successful sync (ms) */ syncedAt?: number; error?: string }
export const shareSyncStatus = (): ShareSyncStatus | null => {
  try { return JSON.parse(localStorage.getItem(STATUS_KEY) ?? 'null'); } catch { return null; }
};
export const SHARE_SYNC_STATUS_EVENT = 'shareSyncStatus';
const setStatus = (s: ShareSyncStatus) => {
  try { localStorage.setItem(STATUS_KEY, JSON.stringify(s)); } catch { /* no storage */ }
  // The backup no longer waits for the publish, so screens listen for the result.
  try { window.dispatchEvent(new Event(SHARE_SYNC_STATUS_EVENT)); } catch { /* not a window */ }
};

function awsIO(identityId: string): PublishIO {
  const bucket = getConfig().shareSyncBucket!;
  const table = getConfig().shareSyncTable!;
  return {
    async put(key, body, type) { await s3().send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: type })); },
    async list(prefix) {
      const out: { key: string; modifiedAt?: number }[] = [];
      let token: string | undefined;
      do {
        const r = await s3().send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }));
        for (const o of r.Contents ?? []) if (o.Key) out.push({ key: o.Key, modifiedAt: o.LastModified?.getTime() });
        token = r.IsTruncated ? r.NextContinuationToken : undefined;
      } while (token);
      return out;
    },
    async del(keys) {
      for (let i = 0; i < keys.length; i += 1000) {
        await s3().send(new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: keys.slice(i, i + 1000).map((Key) => ({ Key })), Quiet: true } }));
      }
    },
    async getJson(key) {
      try {
        const r = await s3().send(new GetObjectCommand({ Bucket: bucket, Key: key }));
        return JSON.parse(await r.Body!.transformToString());
      } catch (e) {
        const n = (e as { name?: string }).name;
        if (n === 'NoSuchKey' || n === 'NotFound') return undefined;
        throw e;
      }
    },
    async getPointer() {
      const r = await ddb().send(new GetCommand({ TableName: table, Key: { pk: identityId, sk: 'proj' } }));
      const i = r.Item;
      return i && typeof i.currentSyncId === 'string' && typeof i.syncedAt === 'number'
        ? { currentSyncId: i.currentSyncId, syncedAt: i.syncedAt, ...(typeof i.prevSyncId === 'string' ? { prevSyncId: i.prevSyncId } : {}) } satisfies SyncPointer
        : undefined;
    },
    async switchPointer(next) {
      try {
        await ddb().send(new UpdateCommand({
          TableName: table, Key: { pk: identityId, sk: 'proj' },
          UpdateExpression: 'SET currentSyncId = :c, syncedAt = :t, prevSyncId = :p',
          ConditionExpression: 'attribute_not_exists(pk) OR syncedAt < :t',
          ExpressionAttributeValues: { ':c': next.currentSyncId, ':t': next.syncedAt, ':p': next.prevSyncId ?? null },
        }));
        return true;
      } catch (e) {
        if ((e as { name?: string }).name === 'ConditionalCheckFailedException') return false;
        throw e;
      }
    },
  };
}

/** True when the owner has at least one synced share that is neither revoked nor expired (only then is a projection published). */
export async function hasActiveShare(identityId: string): Promise<boolean> {
  const r = await ddb().send(new QueryCommand({
    TableName: getConfig().shareSyncTable!, KeyConditionExpression: 'pk = :p AND begins_with(sk, :s)',
    ExpressionAttributeValues: { ':p': identityId, ':s': 'share:' },
  }));
  const now = Date.now();
  return (r.Items ?? []).some((i) => isActiveShareRow(i, now));
}

const HASH_CACHE_KEY = 'shareSyncPhotoHashes';
const readHashCache = (): Record<string, string> => {
  try { const v = JSON.parse(localStorage.getItem(HASH_CACHE_KEY) ?? '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; }
};
const writeHashCache = (c: Record<string, string>) => { try { localStorage.setItem(HASH_CACHE_KEY, JSON.stringify(c)); } catch { /* no storage: re-hash next time */ } };

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');

/**
 * Builds and publishes the projection. Never throws: the result is stored (shareSyncStatus) so the screens can show
 * 「共有は更新されていません (最終同期 ...)」 when it fails. Returns null when nothing had to be done.
 */
export async function publishShareSync(opts: { force?: boolean } = {}): Promise<ShareSyncStatus | null> {
  if (!isShareSyncConfigured()) return null;
  const prevOk = shareSyncStatus()?.syncedAt;
  try {
    const identityId = await myIdentityId();
    if (!opts.force && !(await hasActiveShare(identityId))) return null;
    const t = await loadTimeline();
    const now = Date.now();
    const summaries = new Map<string, ProjSummary>();
    const captionText = new Map<string, ProjCaptionLine[]>();
    // Summaries and full texts only for caption runs that are not hidden (buildProjection also drops the rest).
    for (const it of t.items) {
      if (it.kind !== 'captions' || it.hidden || !it.id.startsWith('op:')) continue;
      const row = await getText(it.id.slice('op:'.length)).catch(() => undefined);
      if (!row) continue;
      const sm = readSummary(row.summary);
      if (sm) summaries.set(it.id, { overview: sm.overview, points: sm.points, notes: sm.notes });
      if (row.lines.length) captionText.set(it.id, row.lines.map((l) => ({ at: l.at, en: l.en, ja: l.ja })));
    }
    const convs = new Map<string, ProjConv>();
    for (const [id, c] of t.convs) {
      convs.set(id, { id, startedAt: c.startedAt, endedAt: c.endedAt, ...(c.title ? { title: c.title } : {}), items: c.items.map((l) => ({ at: l.at, lang: l.lang, original: l.original, translated: l.translated })) });
    }
    const syncId = `${now.toString(36)}-${crypto.randomUUID().slice(0, 8)}`;
    // Pass 1 finds which photo items survive buildProjection (hidden parents, trash and the like are dropped there), so photos of
    // excluded items are never encoded. The item id stands in for the hash only to read the manifest.
    const base = { syncId, syncedAt: new Date(now).toISOString(), items: t.items, summaries, convs, captionText };
    const first = buildProjection({ ...base, photos: new Map(t.items.filter((it) => t.blobs.has(it.id) && !it.hidden).map((it) => [it.id, it.id])) });
    const wanted = new Set(first.manifest.photos);
    // Hash per source photo is cached (keyed by item id, entry rev and byte size), so an unchanged photo is not re-encoded on every sync.
    // Only photos the bucket does not have yet are encoded again later, one at a time, to be uploaded.
    const io = awsIO(identityId);
    const have = await uploadedPhotoHashes(io, identityId);
    const cache = readHashCache();
    const photos = new Map<string, string>();
    const bytes = new Map<string, () => Promise<Uint8Array>>();
    const encode = async (blob: Blob) => new Uint8Array(await (await toJpeg(blob, EXPORT_PHOTO_SIDE, 0.8)).arrayBuffer());
    for (const it of t.items) {
      const b = t.blobs.get(it.id);
      if (!b || it.hidden || !wanted.has(it.id)) continue;
      const rev = it.id.startsWith('entry:') ? t.entries.get(it.id.slice('entry:'.length))?.rev ?? 0 : 0;
      const ck = photoHashKey(it.id, rev, b.full.size);
      let h = cache[ck];
      if (!h) {
        const jpg = await encode(b.full);
        h = hex(await crypto.subtle.digest('SHA-256', jpg)).slice(0, 40);
        cache[ck] = h;
      }
      photos.set(it.id, h);
      if (!have.has(h) && !bytes.has(h)) bytes.set(h, () => encode(b.full));
    }
    writeHashCache(Object.fromEntries(Object.entries(cache).filter(([k]) => wanted.has(keyItemId(k)))));
    const projection = buildProjection({ ...base, photos });
    const used = new Map([...bytes].filter(([h]) => projection.manifest.photos.includes(h)));
    const r = await publishProjection(io, { identityId, projection, photos: used });
    const st: ShareSyncStatus = { ok: r.switched, at: now, syncedAt: r.switched ? r.syncedAt : prevOk, ...(r.switched ? {} : { error: '別の端末がより新しい同期をすでに反映しています' }) };
    setStatus(st);
    return st;
  } catch (e) {
    const st: ShareSyncStatus = { ok: false, at: Date.now(), syncedAt: prevOk, error: e instanceof Error ? e.message : '共有を更新できませんでした' };
    setStatus(st);
    return st;
  }
}
