import { hashEntryLater } from './photoHashStore';
import { ensureCurrentReport, newId, run, saveEntry, updateEntry, type Entry } from './db';
import { clampCrop, isFullCrop, type CropRect } from './cropMath';
import { toJpeg } from './image';
import type { PhotoMeta39 } from './exif';
import { addTurn, normalizeTurn, turnedSize, turnTransform, type Step } from './rotateMath';
import { dropThumb } from './photomap/thumbs';
import { zoomCrop } from './zoomMath';

export { FULL_CROP, clampCrop, dragBox, dragCorner, isFullCrop, type CropRect } from './cropMath';

/** Long side of a photo taken during captions. Larger than the camera tab's 1280: slides must stay readable. */
export const CAPTION_PHOTO_SIDE = 1920;

/** Pure: the caption stored with the photo, from the newest finished subtitle line (or a fixed note). */
export function photoCaption(ja?: string, en?: string): string {
  const line = (ja || en || '').replace(/\s+/g, ' ').trim();
  return line ? `字幕: ${[...line].slice(0, 80).join('')}` : '字幕タブで撮影';
}

/** Current video frame as JPEG, or null when the video has no picture yet (AR off or camera not ready). */
export async function frameJpeg(video: HTMLVideoElement | null, digitalZoom = 1): Promise<Blob | null> {
  if (!video || !video.videoWidth || !video.videoHeight) return null;
  const src = zoomCrop(video.videoWidth, video.videoHeight, digitalZoom);
  const scale = Math.min(1, CAPTION_PHOTO_SIDE / Math.max(src.sw, src.sh));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(src.sw * scale);
  canvas.height = Math.round(src.sh * scale);
  canvas.getContext('2d')!.drawImage(video, src.sx, src.sy, src.sw, src.sh, 0, 0, canvas.width, canvas.height);
  return new Promise<Blob | null>((res) => canvas.toBlob((b) => res(b), 'image/jpeg', 0.88));
}

/** A photo file from the system camera, with the phone's rotation applied. */
export const fileJpeg = (f: File) => toJpeg(f, CAPTION_PHOTO_SIDE, 0.88);

/** Crops a blob to the given ratio rectangle and re-encodes as JPEG, long side capped as usual. Returns the
 * original blob unchanged when the crop is a no-op (saves an encode and keeps the same bytes). */
export async function cropJpeg(src: Blob, rect: CropRect, maxSide = CAPTION_PHOTO_SIDE, quality = 0.88): Promise<Blob> {
  if (isFullCrop(rect)) return toJpeg(src, maxSide, quality);
  const c = clampCrop(rect);
  const bmp = await createImageBitmap(src, { imageOrientation: 'from-image' });
  const sx = Math.round(c.left * bmp.width);
  const sy = Math.round(c.top * bmp.height);
  const sw = Math.max(1, Math.round(c.width * bmp.width));
  const sh = Math.max(1, Math.round(c.height * bmp.height));
  const scale = Math.min(1, maxSide / Math.max(sw, sh));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(sw * scale);
  canvas.height = Math.round(sh * scale);
  canvas.getContext('2d')!.drawImage(bmp, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  bmp.close();
  return new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('画像を切り出せません'))), 'image/jpeg', quality));
}

/** Saves the photo as a memo entry in the current report (created when there is none). Returns the entry id. */
export async function saveCaptionPhoto(photo: Blob, caption: string, at = Date.now(), meta: PhotoMeta39 = {}): Promise<string> {
  const report = await ensureCurrentReport();
  const id = newId();
  await saveEntry({ id, reportId: report.id, at, kind: 'photo', photo, caption, ...meta });
  void hashEntryLater(id);
  return id;
}

/** The picture a later crop starts from: the true original when one is kept (so a crop can be widened), else the photo.
 * When the photo was rotated (Issue #37) this is the original as stored, still unrotated: see `cropSourceTurned`. */
export const cropSource = (e: Pick<Entry, 'photo' | 'photoOriginal'>) => e.photoOriginal ?? e.photo;

/** Turns a picture clockwise by `turn` degrees and re-encodes it as JPEG (EXIF applied first). turn 0 returns it as is. */
export async function rotateJpeg(src: Blob, turn: number, quality = 0.88): Promise<Blob> {
  if (normalizeTurn(turn) === 0) return src;
  const bmp = await createImageBitmap(src, { imageOrientation: 'from-image' });
  const out = turnedSize(bmp.width, bmp.height, turn);
  const canvas = document.createElement('canvas');
  canvas.width = out.w;
  canvas.height = out.h;
  const ctx = canvas.getContext('2d')!;
  const t = turnTransform(bmp.width, bmp.height, turn);
  ctx.translate(t.tx, t.ty);
  ctx.rotate(t.angle);
  ctx.drawImage(bmp, 0, 0);
  bmp.close();
  return new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('画像を回転できません'))), 'image/jpeg', quality));
}

/** What the crop screen starts from: the kept original with the entry's rotation applied (so rotate + crop combine). */
export async function cropSourceTurned(e: Pick<Entry, 'photo' | 'photoOriginal' | 'rotation'>): Promise<Blob> {
  return rotateJpeg(cropSource(e)!, e.rotation ?? 0);
}

/** Pixel size of a picture (EXIF applied). */
export async function photoSize(b: Blob): Promise<{ w: number; h: number }> {
  const bmp = await createImageBitmap(b, { imageOrientation: 'from-image' });
  const r = { w: bmp.width, h: bmp.height };
  bmp.close();
  return r;
}

/** What a rotation wrote, so a batch can be undone exactly. */
export interface RotationUndo { id: string; before: Pick<Entry, 'photo' | 'photoOriginal' | 'rotation' | 'rev'>; writtenRev: number }

/** Issue #37: rotates the picture of a saved photo entry by a step (right 90 / left 90 / 180). Non-destructive: the picture
 * from before the FIRST edit (crop or rotation) is kept once in `photoOriginal` and is never overwritten, so 元に戻す gives
 * back the exact original bytes. The rotated JPEG is made OUTSIDE the transaction (an IndexedDB transaction cannot wait on
 * an encode), so the write re-checks `rev` inside its own readwrite transaction and throws, writing nothing, when the
 * photo changed meanwhile (a crop, a restore, another tab). `rev` is bumped so the backup uploads the new picture even when
 * its byte size is unchanged. */
export async function rotateCaptionPhoto(id: string, step: Step): Promise<RotationUndo> {
  const cur = await run<Entry | undefined>('entries', 'readonly', (s) => s.get(id));
  if (!cur || cur.kind !== 'photo' || !cur.photo) throw new Error('写真が見つかりません');
  const baseRev = cur.rev ?? 0;
  const rotated = await rotateJpeg(cur.photo, step);
  let undo: RotationUndo | undefined;
  const ok = await updateEntry(id, (e) => {
    if (e.kind !== 'photo' || !e.photo) throw new Error('写真が見つかりません');
    if ((e.rev ?? 0) !== baseRev) throw new Error('写真が別の操作で変更されました。もう一度お試しください');
    const rev = baseRev + 1;
    undo = { id, before: { photo: e.photo, photoOriginal: e.photoOriginal, rotation: e.rotation, rev: e.rev }, writtenRev: rev };
    const { hash: _h, ...rest } = e; // the old hash describes the old picture
    return { ...rest, photo: rotated, photoOriginal: e.photoOriginal ?? e.photo, rotation: addTurn(e.rotation, step), rev };
  });
  if (!ok || !undo) throw new Error('写真が見つかりません');
  dropThumb(id);
  void hashEntryLater(id);
  return undo;
}

/** Batch undo for one photo: writes back exactly what was there before the rotation (same blobs, so original bytes stay exact).
 * Skipped (returns false) when the photo was changed after the rotation or no longer exists. */
export async function undoRotation(u: RotationUndo): Promise<boolean> {
  let done = false;
  await updateEntry(u.id, (e) => {
    if (e.kind !== 'photo' || (e.rev ?? 0) !== u.writtenRev) return e;
    done = true;
    const { photoOriginal: _o, rotation: _r, hash: _h, ...rest } = e;
    const next: Entry = { ...rest, photo: u.before.photo, rev: u.writtenRev + 1 };
    if (u.before.photoOriginal) next.photoOriginal = u.before.photoOriginal;
    if (u.before.rotation) next.rotation = u.before.rotation;
    return next;
  });
  dropThumb(u.id);
  if (done) void hashEntryLater(u.id);
  return done;
}

/** Reads the current photo entry for the crop screen (never a blob held by the UI from before an earlier crop). */
export async function loadPhotoEntry(id: string): Promise<Entry | undefined> {
  const e = await run<Entry | undefined>('entries', 'readonly', (s) => s.get(id));
  return e && e.kind === 'photo' && e.photo ? e : undefined;
}

/** Issue #25: replaces the picture of a saved photo entry (after cropping it later). The id, time, caption and report
 * stay as they are. The picture from before the FIRST crop is kept in `photoOriginal` and never overwritten by a later
 * crop. Get and put run in one readwrite transaction (the entry is re-read inside it), so a caption edit or delete in
 * between is not overwritten; a missing entry throws without writing, and a failed put leaves the entry as it was. */
export async function replaceCaptionPhoto(id: string, photo: Blob): Promise<void> {
  const ok = await updateEntry(id, (e) => {
    if (e.kind !== 'photo' || !e.photo) throw new Error('写真が見つかりません');
    const { hash: _h, ...rest } = e;
    return { ...rest, photo, photoOriginal: e.photoOriginal ?? e.photo, rev: (e.rev ?? 0) + 1 };
  });
  if (!ok) throw new Error('写真が見つかりません');
  dropThumb(id);
  void hashEntryLater(id);
}

/** 元に戻す: puts the kept original back as the displayed photo in one atomic write. The original is then the photo
 * itself, so `photoOriginal` is dropped (no duplicate bytes); the next crop keeps it again. Returns the restored blob,
 * or undefined when there was no original (nothing is written). */
export async function restoreCaptionPhoto(id: string): Promise<Blob | undefined> {
  let restored: Blob | undefined;
  const ok = await updateEntry(id, (e) => {
    if (e.kind !== 'photo' || !e.photoOriginal) return e;
    restored = e.photoOriginal;
    const { photoOriginal: _gone, rotation: _turn, hash: _h, ...rest } = e;
    return { ...rest, photo: restored, rev: (e.rev ?? 0) + 1 };
  });
  if (!ok) throw new Error('写真が見つかりません');
  dropThumb(id);
  if (restored) void hashEntryLater(id);
  return restored;
}
