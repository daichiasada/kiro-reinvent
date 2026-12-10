/**
 * Issue #39 (duplicate photos): fingerprints of a stored photo.
 *  - sha256: exact bytes. Equal = the same file.
 *  - dhash: 64-bit difference hash of a 9x8 grayscale thumbnail (16 hex digits). A re-encode, a re-import or a small
 *    resize of the same picture gives a Hamming distance of a few bits; a different picture gives about 32.
 * The pure functions here run in node too (unit check: scripts/photohash-check.mjs). Nothing here changes photo bytes.
 */
export interface PhotoHash {
  sha256: string;
  dhash: string;
  v: 1;
}

/** Hamming distance of two dHash values (<= this counts as "looks the same"; the owner can tune it). */
export const DHASH_SAME_MAX = 4;
/** Neighbours closer than this (0-255 luma) count as equal, so flat areas (sky, walls) give a stable 0 bit under JPEG noise. */
const FLAT_EPS = 2;

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');

export async function sha256Hex(b: Blob | ArrayBuffer): Promise<string> {
  const buf = b instanceof Blob ? await b.arrayBuffer() : b;
  return hex(await crypto.subtle.digest('SHA-256', buf));
}

/** dHash of a 9 wide x 8 high grayscale grid (row major, 72 values): bit = left pixel brighter than its right neighbour. */
export function dhashFromGray(gray: ArrayLike<number>): string {
  if (gray.length !== 72) throw new Error('dhash needs a 9x8 grid');
  let out = '';
  for (let y = 0; y < 8; y++) {
    let byte = 0;
    for (let x = 0; x < 8; x++) byte = (byte << 1) | (gray[y * 9 + x] > gray[y * 9 + x + 1] + FLAT_EPS ? 1 : 0);
    out += byte.toString(16).padStart(2, '0');
  }
  return out;
}

const POP = Array.from({ length: 16 }, (_, i) => (i & 1) + ((i >> 1) & 1) + ((i >> 2) & 1) + ((i >> 3) & 1));
export function hamming(a: string, b: string): number {
  if (a.length !== b.length) return 64;
  let d = 0;
  for (let i = 0; i < a.length; i++) d += POP[parseInt(a[i], 16) ^ parseInt(b[i], 16)] ?? 4;
  return d;
}

/** Box-averages an RGBA image (w x h) down to the 9x8 luma grid. */
export function grayGrid(rgba: ArrayLike<number>, w: number, h: number): number[] {
  const out: number[] = [];
  for (let gy = 0; gy < 8; gy++) {
    for (let gx = 0; gx < 9; gx++) {
      const x0 = Math.floor((gx * w) / 9), x1 = Math.max(x0 + 1, Math.floor(((gx + 1) * w) / 9));
      const y0 = Math.floor((gy * h) / 8), y1 = Math.max(y0 + 1, Math.floor(((gy + 1) * h) / 8));
      let s = 0, n = 0;
      for (let y = y0; y < y1 && y < h; y++) {
        for (let x = x0; x < x1 && x < w; x++) {
          const i = (y * w + x) * 4;
          s += 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
          n++;
        }
      }
      out.push(n ? s / n : 0);
    }
  }
  return out;
}

/** Whether a row's stored `hash` is a usable current-version value (the backfill selector skips these). */
export function hasHash(h: unknown): h is PhotoHash {
  const x = h as Partial<PhotoHash> | null | undefined;
  return !!x && x.v === 1 && typeof x.sha256 === 'string' && x.sha256.length === 64 && typeof x.dhash === 'string' && x.dhash.length === 16;
}

/** Ids of photo rows that still need a hash. Rows with a photo blob only; text rows and hashed rows are skipped. */
export function needsHash(rows: Iterable<{ id: string; kind?: string; photo?: unknown; hash?: unknown }>): string[] {
  const ids: string[] = [];
  for (const r of rows) if (r.kind === 'photo' && r.photo && !hasHash(r.hash)) ids.push(r.id);
  return ids;
}

const SIDE_W = 72, SIDE_H = 64; // 8x8 pixels per grid cell, averaged in grayGrid

/** dHash of a picture blob (EXIF orientation applied, like the stored photo is displayed). Browser only. */
export async function dhashOfBlob(b: Blob): Promise<string> {
  const bmp = await createImageBitmap(b, { imageOrientation: 'from-image', resizeWidth: SIDE_W, resizeHeight: SIDE_H, resizeQuality: 'high' });
  try {
    const c = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(SIDE_W, SIDE_H) : Object.assign(document.createElement('canvas'), { width: SIDE_W, height: SIDE_H });
    const g = (c as OffscreenCanvas).getContext('2d') as OffscreenCanvasRenderingContext2D;
    g.drawImage(bmp, 0, 0, SIDE_W, SIDE_H);
    const d = g.getImageData(0, 0, SIDE_W, SIDE_H);
    return dhashFromGray(grayGrid(d.data, SIDE_W, SIDE_H));
  } finally {
    bmp.close();
  }
}

/** Both fingerprints of a stored photo. */
export async function hashPhoto(b: Blob): Promise<PhotoHash> {
  const [sha256, dhash] = await Promise.all([sha256Hex(b), dhashOfBlob(b)]);
  return { sha256, dhash, v: 1 };
}
