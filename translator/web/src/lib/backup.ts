import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { getConfig } from '../config';
import { myIdentityId, s3 } from './aws';
import { run, runTx, type StoreName } from './db';
import { recordTrashBackedUp } from './trash';
import { blobStamp, needsUpload, staleKeys } from './backupDiff';
import { addLabIfMissing, addShotIfMissing, dumpHandson, handsonIds, type Lab, type Shot } from './handson/db';
import { putMissingIn } from './idbUtil';
import { dumpOplogDb, restoreOplogDb } from './oplog/db';
import { dumpTimelineDb, restoreTimelineDb } from './timeline/locLog';
import { publishShareSync } from './shareSync/publishAws';

/**
 * Optional cloud backup of everything kept on the phone, so clearing the browser's site data is not the end of it.
 * Private S3 bucket, one prefix per Cognito identity (IAM allows only that prefix). Opt-in, default OFF.
 *
 * Layout: backup/<identityId>/data.json (every row; Blobs replaced by {$blob, type}) and
 * backup/<identityId>/blobs/<store>/<rowId>/<field> (photos). A photo entry also has <field> photoOriginal: the picture
 * from before its first crop (Issue #25), uploaded as its own key so 元に戻す still works after a restore on a new phone.
 * A blob is NOT immutable: a crop or 元に戻す replaces the picture under the same row id. A later backup uploads new blobs
 * and blobs whose stamp (size + the entry's `rev` counter, see backupDiff.ts) differs from the last backup, so even a
 * same-size change is uploaded again. The bucket is versioned, so S3 also keeps the replaced objects for 30 days.
 * Hands-on labs and shots (Issue #16, own IndexedDB `retranslate-handson`) are in the optional data.json key `handson`; their
 * image and thumb are blobs under blobs/handson/<shotId>/<field>. That prefix is NOT the phone-to-PC hand-off prefix
 * handson/inbox/ (lib/handson/handoff.ts), which this file never reads, writes or deletes. An older app ignores the key.
 * data.json is written last, so a half-finished backup never points at a missing photo.
 * Restore only ADDS rows that are missing on this device; it never overwrites or deletes local data.
 */
export const BACKUP_SCHEMA = 'retranslate-backup';
export const BACKUP_VERSION = 1;

const MAIN: { store: StoreName; key: string }[] = [
  { store: 'reports', key: 'id' },
  { store: 'entries', key: 'id' },
  { store: 'events', key: 'id' },
  { store: 'plans', key: 'eventId' },
  { store: 'prefs', key: 'key' },
  { store: 'convSessions', key: 'id' },
  { store: 'camShots', key: 'id' },
  { store: 'askThreads', key: 'id' },
  { store: 'recoAi', key: 'key' },
  // Issue #39 step 8: the trash (optional key: an older backup has none, an older app ignores it). Its photo blobs stay listed (so they are not
  // cleaned up from the cloud) until the row is purged on the phone. Keep 'trash' AFTER 'entries': a move between the two reads then shows the photo in both, never in neither.
  { store: 'trash', key: 'id' },
];
const BLOB_FIELDS: Partial<Record<StoreName, string[]>> = { entries: ['photo', 'photoOriginal'], camShots: ['image', 'thumb'], trash: ['photo', 'photoOriginal'] };
/** Small settings kept in localStorage that are worth carrying over. */
const LOCAL_KEYS = ['currentReportId', 'timelineRec', 'oplogOn', 'oplogCaptionText', 'tlShowOps', 'convSettings'];

const AUTO_KEY = 'cloudBackupAuto';
const LAST_KEY = 'cloudBackupLast';
export const AUTO_INTERVAL_MS = 12 * 3600_000;
/** Largest data.json we will download on restore. */
const MAX_DATA_BYTES = 60_000_000;

interface BlobRef { $blob: string; type: string }
interface BackupFile {
  schema: typeof BACKUP_SCHEMA;
  version: number;
  createdAt: number;
  main: Record<string, Record<string, unknown>[]>;
  timeline: Partial<Awaited<ReturnType<typeof dumpTimelineDb>>>;
  oplog: Partial<Awaited<ReturnType<typeof dumpOplogDb>>>;
  local: Record<string, string>;
  /** Hands-on tab data (optional: absent in backups made before Issue #16 phase 3). Shots carry {$blob} refs, not Blobs. */
  handson?: { version: number; labs: Lab[]; shots: Record<string, unknown>[] };
  /** key -> bytes of every photo object this backup refers to */
  blobs: Record<string, number>;
  /** key -> `<bytes>:<rev>`; absent in backups made before the fix round (read as rev 0) */
  blobStamps?: Record<string, string>;
}
export interface BackupResult { rows: number; uploaded: number; photos: number; at: number; handsonLabs: number; handsonShots: number }
export interface RestoreResult { added: number; photos: number; handsonLabs: number; handsonShots: number }
export interface Progress { (done: number, total: number): void }

/** Kept originals of cropped photos are not counted as extra photos in the screens. */
const HANDSON_BLOBS = 'blobs/handson/';
const HANDSON_FIELDS = ['image', 'thumb'] as const;
const shown = (k: string) => !k.endsWith('/photoOriginal') && !k.includes(`/${HANDSON_BLOBS}`) && !k.includes('/blobs/trash/');
const isRef = (v: unknown): v is BlobRef => !!v && typeof v === 'object' && typeof (v as BlobRef).$blob === 'string';

export const isBackupConfigured = () => !!getConfig().backupBucket;
export const isAutoBackup = () => localStorage.getItem(AUTO_KEY) === 'on';
export const setAutoBackup = (on: boolean) => localStorage.setItem(AUTO_KEY, on ? 'on' : 'off');
export const lastBackupAt = (): number | null => Number(localStorage.getItem(LAST_KEY)) || null;

async function prefix() {
  return `backup/${await myIdentityId()}/`;
}

async function getBytes(key: string): Promise<Uint8Array | undefined> {
  try {
    const r = await s3().send(new GetObjectCommand({ Bucket: getConfig().backupBucket!, Key: key }));
    return await r.Body!.transformToByteArray();
  } catch (e) {
    const n = (e as { name?: string }).name;
    if (n === 'NoSuchKey' || n === 'NotFound') return undefined;
    throw e;
  }
}

async function getRemote(p: string): Promise<BackupFile | undefined> {
  const bytes = await getBytes(`${p}data.json`);
  if (!bytes) return undefined;
  if (bytes.length > MAX_DATA_BYTES) throw new Error('バックアップが大きすぎて読み込めません');
  const f = JSON.parse(new TextDecoder().decode(bytes)) as BackupFile;
  if (f?.schema !== BACKUP_SCHEMA) throw new Error('バックアップの形式が違います');
  if (f.version > BACKUP_VERSION) throw new Error('新しい版のバックアップです。アプリを更新してください');
  return f;
}

/** Whether a backup exists in the cloud, and when it was made. */
export async function remoteInfo(): Promise<{ createdAt: number; rows: number; photos: number; handsonLabs: number; handsonShots: number } | null> {
  const f = await getRemote(await prefix());
  if (!f) return null;
  const rows = Object.values(f.main).reduce((a, r) => a + r.length, 0) + (f.timeline.fixes?.length ?? 0) + (f.oplog.ops?.length ?? 0);
  const h = f.handson;
  return { createdAt: f.createdAt, rows, photos: Object.keys(f.blobs).filter(shown).length, handsonLabs: Array.isArray(h?.labs) ? h.labs.length : 0, handsonShots: Array.isArray(h?.shots) ? h.shots.length : 0 };
}

export async function backupNow(onProgress?: Progress): Promise<BackupResult> {
  if (!isBackupConfigured()) throw new Error('バックアップ先がまだ用意されていません');
  const bucket = getConfig().backupBucket!;
  const p = await prefix();
  const prev = await getRemote(p).catch(() => undefined);
  const had = new Set(Object.keys(prev?.blobs ?? {}));

  const main: BackupFile['main'] = {};
  const blobs: Record<string, number> = {};
  const blobStamps: Record<string, string> = {};
  const toUpload: { key: string; blob: Blob }[] = [];
  let rows = 0;
  // entries and trash are read in ONE transaction: a move or restore cannot land between the two reads and leave a photo in neither.
  const pre: Partial<Record<StoreName, Record<string, unknown>[]>> = {};
  await runTx(['entries', 'trash'], 'readonly', (tx) => {
    for (const n of ['entries', 'trash'] as const) {
      const g = tx.objectStore(n).getAll();
      g.onsuccess = () => { pre[n] = g.result as Record<string, unknown>[]; };
    }
  });
  for (const { store, key } of MAIN) {
    const all = pre[store] ?? (await run<Record<string, unknown>[]>(store, 'readonly', (s) => s.getAll()));
    main[store] = all.map((row) => {
      const out = { ...row };
      for (const f of BLOB_FIELDS[store] ?? []) {
        const v = row[f];
        if (v instanceof Blob) {
          const k = `${p}blobs/${store}/${String(row[key])}/${f}`;
          const stamp = blobStamp(v.size, typeof row.rev === 'number' ? row.rev : undefined);
          blobs[k] = v.size;
          blobStamps[k] = stamp;
          if (needsUpload(k, stamp, prev)) toUpload.push({ key: k, blob: v });
          out[f] = { $blob: k, type: v.type } satisfies BlobRef;
        }
      }
      return out;
    });
    rows += all.length;
  }
  const hd = await dumpHandson();
  const handson: NonNullable<BackupFile['handson']> = {
    version: 1,
    labs: hd.labs,
    shots: hd.shots.map((sh) => {
      const out: Record<string, unknown> = { ...sh };
      for (const f of HANDSON_FIELDS) {
        const v = sh[f];
        if (v instanceof Blob) {
          const k = `${p}${HANDSON_BLOBS}${sh.id}/${f}`;
          const stamp = blobStamp(v.size, undefined);
          blobs[k] = v.size;
          blobStamps[k] = stamp;
          if (needsUpload(k, stamp, prev)) toUpload.push({ key: k, blob: v });
          out[f] = { $blob: k, type: v.type } satisfies BlobRef;
        } else delete out[f];
      }
      return out;
    }),
  };
  rows += handson.labs.length + handson.shots.length;
  const timeline = await dumpTimelineDb();
  const oplog = await dumpOplogDb();
  rows += timeline.fixes.length + timeline.overrides.length + oplog.ops.length + oplog.texts.length;
  const local: Record<string, string> = {};
  for (const k of LOCAL_KEYS) {
    const v = localStorage.getItem(k);
    if (v !== null) local[k] = v;
  }

  let done = 0;
  const total = toUpload.length + 1;
  for (const u of toUpload) {
    await s3().send(new PutObjectCommand({ Bucket: bucket, Key: u.key, Body: new Uint8Array(await u.blob.arrayBuffer()), ContentType: u.blob.type || 'application/octet-stream' }));
    onProgress?.(++done, total);
  }
  const createdAt = Date.now();
  const file: BackupFile = { schema: BACKUP_SCHEMA, version: BACKUP_VERSION, createdAt, main, timeline, oplog, local, blobs, blobStamps, handson };
  await s3().send(new PutObjectCommand({ Bucket: bucket, Key: `${p}data.json`, Body: JSON.stringify(file), ContentType: 'application/json' }));
  onProgress?.(total, total);
  localStorage.setItem(LAST_KEY, String(createdAt));
  recordTrashBackedUp((main.trash ?? []) as { id: string; deletedAt?: unknown }[]); // data.json is written: these trash rows are safe in the cloud

  // Photos you deleted on the phone are removed from the cloud copy too. Best effort.
  for (const k of staleKeys(had, blobs, p)) {
    await s3().send(new DeleteObjectCommand({ Bucket: bucket, Key: k })).catch(() => undefined);
  }
  // 同期するReadOnly共有: publish the share projection as part of this sync. It never fails the backup; the result is kept in
  // shareSyncStatus() and shown in ui/BackupPanel.tsx. Reads nothing from the backup bucket. Not awaited: a slow or large
  // publish must not extend the backup (publishShareSync never rejects; the catch is a guard).
  void publishShareSync().catch(() => undefined);
  return { rows, uploaded: toUpload.length, photos: Object.keys(blobs).filter(shown).length, at: createdAt, handsonLabs: handson.labs.length, handsonShots: handson.shots.length };
}

const isLab = (l: unknown): l is Lab => !!l && typeof (l as Lab).id === 'string' && typeof (l as Lab).title === 'string';

/** Adds the hands-on labs and shots this device does not have. Never overwrites. A backup without `handson` adds nothing. */
async function restoreHandson(h: BackupFile['handson']): Promise<{ labs: number; shots: number }> {
  if (!h || !Array.isArray(h.labs) || !Array.isArray(h.shots)) return { labs: 0, shots: 0 };
  const have = await handsonIds();
  const own = `${await prefix()}${HANDSON_BLOBS}`;
  let labs = 0;
  for (const l of h.labs) if (isLab(l) && !have.labs.has(l.id) && (await addLabIfMissing(l))) labs++;
  const missing = h.shots.filter((r) => typeof r?.id === 'string' && typeof r.labId === 'string' && !have.shots.has(r.id as string));
  let shots = 0;
  for (const r of missing) {
    const row: Record<string, unknown> = { ...r };
    for (const f of HANDSON_FIELDS) {
      const ref = r[f];
      if (!isRef(ref) || !ref.$blob.startsWith(own)) throw new Error('バックアップの内容が正しくありません');
      const bytes = await getBytes(ref.$blob);
      if (!bytes) throw new Error('バックアップの写真が見つかりません');
      row[f] = new Blob([bytes as BlobPart], { type: ref.type });
    }
    if (await addShotIfMissing(row as unknown as Shot)) shots++;
  }
  return { labs, shots };
}

export async function restoreNow(onProgress?: Progress): Promise<RestoreResult> {
  if (!isBackupConfigured()) throw new Error('バックアップ先がまだ用意されていません');
  const f = await getRemote(await prefix());
  if (!f) throw new Error('クラウドにバックアップがありません');

  // Photos are downloaded only for rows this phone does not have yet.
  const need: { store: StoreName; key: string; rows: Record<string, unknown>[] }[] = [];
  let photos = 0;
  for (const { store, key } of MAIN) {
    const rows = f.main[store];
    if (!Array.isArray(rows) || !rows.length) continue;
    const have = new Set(await run<IDBValidKey[]>(store, 'readonly', (s) => s.getAllKeys()));
    let missing = rows.filter((r) => !have.has(r[key] as IDBValidKey));
    if (store === 'trash') {
      // A trashed photo that is already back in the memo (restored here, then an older backup is restored) is not put in the trash again.
      const inMemo = new Set(await run<IDBValidKey[]>('entries', 'readonly', (s) => s.getAllKeys()));
      missing = missing.filter((r) => !inMemo.has(r.id as IDBValidKey));
    }
    if (missing.length) need.push({ store, key, rows: missing });
    for (const r of missing) for (const fld of BLOB_FIELDS[store] ?? []) if (isRef(r[fld])) photos++;
  }
  let done = 0;
  let added = 0;
  for (const { store, key, rows } of need) {
    for (const r of rows) {
      for (const fld of BLOB_FIELDS[store] ?? []) {
        const ref = r[fld];
        if (!isRef(ref)) continue;
        // A backup only ever points inside the caller's own prefix.
        if (!ref.$blob.startsWith(await prefix())) throw new Error('バックアップの内容が正しくありません');
        const bytes = await getBytes(ref.$blob);
        if (!bytes) throw new Error('バックアップの写真が見つかりません');
        r[fld] = new Blob([bytes as BlobPart], { type: ref.type });
        onProgress?.(++done, photos);
      }
    }
    let c = { added: 0 };
    await run(store, 'readwrite', (s) => void (c = putMissingIn(s, rows, key)));
    added += c.added;
  }
  const hr = await restoreHandson(f.handson);
  added += hr.labs + hr.shots;
  added += await restoreTimelineDb(f.timeline ?? {});
  added += await restoreOplogDb(f.oplog ?? {});
  for (const [k, v] of Object.entries(f.local ?? {})) {
    if (LOCAL_KEYS.includes(k) && localStorage.getItem(k) === null && typeof v === 'string') localStorage.setItem(k, v);
  }
  return { added, photos, handsonLabs: hr.labs, handsonShots: hr.shots };
}

/** Runs a backup when the user turned auto-backup on and the last one is old. Never throws. */
export async function maybeAutoBackup(): Promise<void> {
  try {
    if (!isBackupConfigured() || !isAutoBackup()) return;
    if (Date.now() - (lastBackupAt() ?? 0) < AUTO_INTERVAL_MS) return;
    await backupNow();
  } catch { /* the next start tries again */ }
}
