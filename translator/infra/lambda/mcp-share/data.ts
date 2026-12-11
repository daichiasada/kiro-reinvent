// Reads the projection (manifest + day files) of the current sync. Never reads the backup bucket: the only keys are
// sync/<owner>/<syncId>/manifest.json and sync/<owner>/<syncId>/days/<date>.json, with the owner taken from the token row.
import { HASH_RE, type Manifest } from '../sharesync/index';
import type { DayDoc } from '../sharesync/markdown';
import type { Deps } from './auth';

export const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
export interface Projection { syncId: string; syncedAt: number; manifest: Manifest; day(date: string): Promise<DayDoc | undefined>; photo(hash: string): Promise<Uint8Array | 'too_large' | undefined> }
export const MAX_IMAGE_BYTES = 1_000_000;
const isJpeg = (b: Uint8Array) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;

const isManifest = (v: unknown): v is Manifest => !!v && typeof v === 'object' && typeof (v as Manifest).syncId === 'string' && typeof (v as Manifest).syncedAt === 'string' && Array.isArray((v as Manifest).days) && Array.isArray((v as Manifest).photos);

/** The current projection of an owner, or undefined when nothing has been synced yet. */
export async function loadProjection(deps: Pick<Deps, 'getPointer' | 'getJson' | 'getBytes'>, pk: string): Promise<Projection | undefined> {
  const ptr = await deps.getPointer(pk);
  if (!ptr) return undefined;
  const base = `sync/${pk}/${ptr.currentSyncId}/`;
  const man = await deps.getJson(`${base}manifest.json`);
  if (!isManifest(man) || man.syncId !== ptr.currentSyncId) return undefined;
  const cache = new Map<string, DayDoc | undefined>();
  return {
    syncId: man.syncId, syncedAt: Date.parse(man.syncedAt), manifest: man,
    async day(date) {
      if (!DAY_RE.test(date) || !man.days.some((d) => d.date === date)) return undefined;
      if (!cache.has(date)) {
        const v = await deps.getJson(`${base}days/${date}.json`);
        cache.set(date, v && typeof v === 'object' ? (v as DayDoc) : undefined);
      }
      return cache.get(date);
    },
    // Only the resized JPEG of a hash the current manifest lists; never an original, never a backup key.
    async photo(hash) {
      if (!HASH_RE.test(hash) || !man.photos.includes(hash)) return undefined;
      const b = await deps.getBytes(`sync/${pk}/photos/${hash}.jpg`, MAX_IMAGE_BYTES);
      if (b === undefined || b === 'too_large') return b;
      return isJpeg(b) ? b : undefined;
    },
  };
}
