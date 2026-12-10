import { run } from '../db';
import { listFixes, listOverrides } from '../timeline/locLog';
import { locatePhotos, type LocateResult, type PhotoMeta } from './locate';

/** Wide metadata for the sheet; still no blobs. */
export interface PhotoMetaFull extends PhotoMeta {
  reportId?: string;
  caption?: string;
  width?: number;
  height?: number;
  venue?: string;
}

/**
 * Walks a store with a cursor and keeps only small fields. The record's Blob members are cloned as
 * handles by IndexedDB and are never read here, so no image bytes are loaded.
 */
function scan(store: 'entries' | 'camShots', pick: (v: Record<string, unknown>) => PhotoMetaFull | null): Promise<PhotoMetaFull[]> {
  const out: PhotoMetaFull[] = [];
  return run<IDBCursorWithValue | null>(store, 'readonly', (s) => {
    const req = s.openCursor();
    req.onsuccess = () => {
      const cur = req.result;
      if (!cur) return;
      const m = pick(cur.value as Record<string, unknown>);
      if (m) out.push(m);
      cur.continue();
    };
    return req;
  }).then(() => out);
}

/** Issue #39: optional EXIF fields, kept only when well formed. */
function exifOf(v: Record<string, unknown>): { takenAt?: number; takenPos?: { lat: number; lng: number } } {
  const out: { takenAt?: number; takenPos?: { lat: number; lng: number } } = {};
  if (typeof v.takenAt === 'number' && Number.isFinite(v.takenAt)) out.takenAt = v.takenAt;
  const q = v.takenPos as { lat?: unknown; lng?: unknown } | undefined;
  if (q && typeof q.lat === 'number' && typeof q.lng === 'number') out.takenPos = { lat: q.lat, lng: q.lng };
  return out;
}

export const loadEntryPhotoMetas = () =>
  scan('entries', (v) =>
    v.kind === 'photo'
      ? { source: 'entry', id: String(v.id), at: Number(v.at), ...exifOf(v), reportId: String(v.reportId), caption: typeof v.caption === 'string' ? v.caption : undefined }
      : null,
  );

export const loadCamShotMetas = () =>
  scan('camShots', (v) => ({
    source: 'cam',
    id: String(v.id),
    at: Number(v.at),
    width: Number(v.width),
    height: Number(v.height),
    venue: typeof v.venue === 'string' ? v.venue : undefined,
  }));

/** Loads metadata, fixes and overrides (no blobs) and places the photos. */
export async function loadPhotoPoints(opts?: { nearMs?: number; maxPins?: number }): Promise<LocateResult & { metas: PhotoMetaFull[] }> {
  const [entries, cams, fixes, overrides] = await Promise.all([loadEntryPhotoMetas(), loadCamShotMetas(), listFixes(), listOverrides()]);
  const metas = [...entries, ...cams];
  return { ...locatePhotos(metas, fixes, overrides, opts), metas };
}
