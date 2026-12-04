import { run, type Entry } from '../db';
import { getCamShot } from '../history';
import type { PhotoSource } from './locate';

export const THUMB_SIDE = 160;
export const THUMB_LRU = 60;

export interface ThumbRef {
  source: PhotoSource;
  id: string;
}

interface Stats {
  /** Full-size entry/cam image blobs read from IndexedDB for thumbnails. */
  fullBlobReads: number;
  /** Cam thumbs (already <= 240 px) reused instead of the full image. */
  camThumbReads: number;
  created: number;
  revoked: number;
  cached: number;
}
const stats: Stats = { fullBlobReads: 0, camThumbReads: 0, created: 0, revoked: 0, cached: 0 };
if (typeof window !== 'undefined' && new URLSearchParams(location.search).get('qa') === '1') (window as unknown as { __photoMapStats: Stats }).__photoMapStats = stats;

const key = (r: ThumbRef) => `${r.source}:${r.id}`;
/** Map keeps insertion order: first key is the least recently used. */
const cache = new Map<string, string>();
const inflight = new Map<string, Promise<string | null>>();

function touch(k: string, url: string) {
  cache.delete(k);
  cache.set(k, url);
  while (cache.size > THUMB_LRU) {
    const [oldK, oldUrl] = cache.entries().next().value as [string, string];
    cache.delete(oldK);
    URL.revokeObjectURL(oldUrl);
    stats.revoked++;
  }
  stats.cached = cache.size;
}

async function shrink(blob: Blob): Promise<Blob> {
  const bmp = await createImageBitmap(blob);
  try {
    const k = Math.min(1, THUMB_SIDE / Math.max(bmp.width, bmp.height));
    const w = Math.max(1, Math.round(bmp.width * k));
    const h = Math.max(1, Math.round(bmp.height * k));
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    c.getContext('2d')!.drawImage(bmp, 0, 0, w, h);
    return await new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('toBlob'))), 'image/jpeg', 0.7));
  } finally {
    bmp.close();
  }
}

async function make(ref: ThumbRef): Promise<string | null> {
  let src: Blob | undefined;
  if (ref.source === 'cam') {
    const c = await getCamShot(ref.id);
    src = c?.thumb ?? c?.image;
    stats.camThumbReads++;
  } else {
    const e = await run<Entry | undefined>('entries', 'readonly', (s) => s.get(ref.id));
    src = e?.photo;
    stats.fullBlobReads++;
  }
  if (!src) return null;
  const thumb = await shrink(src);
  stats.created++;
  return URL.createObjectURL(thumb);
}

/** Object URL of a small thumbnail for one photo. Reads one blob on a miss, none on a hit. Null if the photo is gone. */
export async function getThumb(ref: ThumbRef): Promise<string | null> {
  const k = key(ref);
  const hit = cache.get(k);
  if (hit) {
    touch(k, hit);
    return hit;
  }
  let p = inflight.get(k);
  if (!p) {
    p = make(ref)
      .then((url) => {
        if (url) touch(k, url);
        return url;
      })
      .catch(() => null)
      .finally(() => inflight.delete(k));
    inflight.set(k, p);
  }
  return p;
}

/** Revokes everything (e.g. when the map view unmounts). */
export function clearThumbs() {
  for (const url of cache.values()) {
    URL.revokeObjectURL(url);
    stats.revoked++;
  }
  cache.clear();
  stats.cached = 0;
}
