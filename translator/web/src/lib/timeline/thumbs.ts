/**
 * Small thumbnails for the timeline grid (Issue #33). A timeline can hold hundreds of photos and a photo entry stores the
 * full-size blob, so the grid must never hand a full image to an <img>: the browser would decode every pixel of it.
 * Here each blob is shrunk once (createImageBitmap with a target size decodes at the reduced size) and cached by blob.
 * Blobs the caller says are already thumbnails (camera thumbs are at most 240 px) are used as they are; size in bytes proves nothing about pixels. At most MAX_JOBS shrinks run at once.
 * Pure presentation: nothing is stored, exported or shared from here.
 */
export const TIMELINE_THUMB_SIDE = 240;
const MAX_JOBS = 3;

interface Stats {
  /** Blobs shrunk with createImageBitmap. */
  shrunk: number;
  /** Small blobs used without decoding them here. */
  reused: number;
  /** Highest number of shrinks running at the same time. */
  maxConcurrent: number;
  /** Object URLs created / revoked by useThumbUrl. */
  urlsCreated: number;
  urlsRevoked: number;
}
export const stats: Stats = { shrunk: 0, reused: 0, maxConcurrent: 0, urlsCreated: 0, urlsRevoked: 0 };
if (typeof window !== 'undefined' && new URLSearchParams(location.search).get('qa') === '1') (window as unknown as { __tlThumbStats: Stats }).__tlThumbStats = stats;

const done = new WeakMap<Blob, Promise<Blob>>();
const queue: (() => void)[] = [];
let running = 0;

function slot(): Promise<void> {
  return new Promise((res) => {
    const go = () => { running++; stats.maxConcurrent = Math.max(stats.maxConcurrent, running); res(); };
    if (running < MAX_JOBS) go(); else queue.push(go);
  });
}
function release() {
  running--;
  queue.shift()?.();
}

async function shrink(blob: Blob): Promise<Blob> {
  const bmp = await createImageBitmap(blob, { resizeWidth: TIMELINE_THUMB_SIDE, resizeQuality: 'low', imageOrientation: 'from-image' });
  try {
    const k = Math.min(1, TIMELINE_THUMB_SIDE / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(bmp.width * k));
    c.height = Math.max(1, Math.round(bmp.height * k));
    c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
    return await new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('toBlob'))), 'image/jpeg', 0.7));
  } finally {
    bmp.close();
  }
}

/** The blob to show in the grid: the same blob if `small` (already a thumbnail), else a shrunk copy (made once per blob, queued). */
export function thumbBlob(blob: Blob, small = false): Promise<Blob> {
  if (small) { stats.reused++; return Promise.resolve(blob); }
  let p = done.get(blob);
  if (!p) {
    p = slot().then(async () => {
      try {
        const t = await shrink(blob);
        stats.shrunk++;
        return t;
      } catch {
        return blob; // cannot shrink (unsupported type): fall back to showing it as it is
      } finally {
        release();
      }
    });
    done.set(blob, p);
  }
  return p;
}
