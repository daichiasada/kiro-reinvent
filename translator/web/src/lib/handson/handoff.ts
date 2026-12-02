import { GetObjectCommand, ListObjectsV2Command, PutObjectCommand } from '@aws-sdk/client-s3';
import { getConfig } from '../../config';
import { myIdentityId, s3 } from '../aws';
import type { CamShot } from '../history';
import { toJpeg } from '../image';
import { ID_RE, pendingIds } from './handoffKeys';
import { addShotIfMissing, type Shot } from './db';

/**
 * Phone -> PC hand-off of camera photos for a hands-on lab (Issue #16 phase 2). Not real time: it runs only when the
 * user presses a button on either device. Uses the existing backup bucket, under its own sub-prefix:
 *   backup/<identityId>/handson/inbox/<photoId>.jpg   (the photo)
 *   backup/<identityId>/handson/inbox/<photoId>.json  (meta, written last so a meta file always has its photo)
 * The IAM policy already allows backup/<own identity>/*; lib/backup.ts only ever touches data.json and blobs/, so the
 * two never meet. Objects carry the tag handoff=1; a lifecycle rule on that tag expires them (see translator-stack.ts).
 * Additive only: the same photo id is never overwritten on the PC, and deleting something here deletes nothing remote.
 * See HANDSON_DESIGN.md.
 */
export const HANDOFF_SCHEMA = 'retranslate-handson-handoff';
/** Keep in sync with the lifecycle rule in infra/lib/translator-stack.ts. */
export const HANDOFF_TTL_DAYS = 14;
const TAGGING = 'handoff=1';
const MAX_META_BYTES = 200_000;
const MAX_IMAGE_BYTES = 15_000_000;
const DONE_KEY = 'handsonHandoffDone';

interface Meta { schema: typeof HANDOFF_SCHEMA; version: 1; id: string; at: number; ocrText: string }
export interface SendResult { sent: number }
export interface PullResult { added: number; already: number; failed: number }

export const isHandoffConfigured = () => !!getConfig().backupBucket;

async function inbox() {
  return `backup/${await myIdentityId()}/handson/inbox/`;
}

/** Ids already brought into a lab on this device (kept even if the shot is deleted, so it does not come back). */
function doneIds(): Set<string> {
  try {
    const v = JSON.parse(localStorage.getItem(DONE_KEY) ?? '[]');
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}
function markDone(id: string) {
  const s = doneIds().add(id);
  localStorage.setItem(DONE_KEY, JSON.stringify([...s].slice(-2000)));
}

/** English lines the camera tab already read from the photo, as plain text. */
export const photoText = (c: Pick<CamShot, 'boxes'>): string => (c.boxes ?? []).map((b) => b.text).filter(Boolean).join('\n');

export async function sendPhotos(photos: CamShot[], onProgress?: (done: number, total: number) => void): Promise<SendResult> {
  if (!isHandoffConfigured()) throw new Error('受け渡し先がまだ用意されていません');
  const bucket = getConfig().backupBucket!;
  const p = await inbox();
  let done = 0;
  for (const c of photos) {
    if (!ID_RE.test(c.id)) continue;
    await s3().send(new PutObjectCommand({ Bucket: bucket, Key: `${p}${c.id}.jpg`, Body: new Uint8Array(await c.image.arrayBuffer()), ContentType: 'image/jpeg', Tagging: TAGGING }));
    const meta: Meta = { schema: HANDOFF_SCHEMA, version: 1, id: c.id, at: c.at, ocrText: photoText(c) };
    await s3().send(new PutObjectCommand({ Bucket: bucket, Key: `${p}${c.id}.json`, Body: JSON.stringify(meta), ContentType: 'application/json', Tagging: TAGGING }));
    onProgress?.(++done, photos.length);
  }
  return { sent: done };
}

async function listKeys(bucket: string, prefix: string): Promise<string[]> {
  const keys: string[] = [];
  let token: string | undefined;
  do {
    const r = await s3().send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }));
    for (const o of r.Contents ?? []) if (o.Key) keys.push(o.Key);
    token = r.IsTruncated ? r.NextContinuationToken : undefined;
  } while (token);
  return keys;
}

/** Brings phone photos that this device has not imported yet into the lab, as source 'phone' shots. */
export async function pullInto(labId: string): Promise<PullResult> {
  if (!isHandoffConfigured()) throw new Error('受け渡し先がまだ用意されていません');
  const bucket = getConfig().backupBucket!;
  const p = await inbox();
  const done = doneIds();
  const all = pendingIds(await listKeys(bucket, p), p, new Set());
  const todo = all.filter((id) => !done.has(id));
  const res: PullResult = { added: 0, already: all.length - todo.length, failed: 0 };
  for (const id of todo) {
    try {
      const m = await s3().send(new GetObjectCommand({ Bucket: bucket, Key: `${p}${id}.json` }));
      const metaBytes = await m.Body!.transformToByteArray();
      if (metaBytes.length > MAX_META_BYTES) throw new Error('meta too large');
      const meta = JSON.parse(new TextDecoder().decode(metaBytes)) as Partial<Meta>;
      if (meta.schema !== HANDOFF_SCHEMA || meta.id !== id) throw new Error('bad meta');
      const im = await s3().send(new GetObjectCommand({ Bucket: bucket, Key: `${p}${id}.jpg` }));
      const bytes = await im.Body!.transformToByteArray();
      if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) throw new Error('bad image');
      const image = new Blob([bytes as BlobPart], { type: 'image/jpeg' });
      const shot: Shot = {
        id, labId, at: typeof meta.at === 'number' ? meta.at : Date.now(), image, thumb: await toJpeg(image, 320, 0.8),
        ocrText: typeof meta.ocrText === 'string' ? meta.ocrText.slice(0, 5000) : '', source: 'phone',
      };
      if (await addShotIfMissing(shot)) res.added++; else res.already++;
      markDone(id);
    } catch {
      res.failed++;
    }
  }
  return res;
}
