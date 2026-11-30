import { ensureCurrentReport, newId, saveEntry } from './db';
import { toJpeg } from './image';

/** Long side of a photo taken during captions. Larger than the camera tab's 1280: slides must stay readable. */
export const CAPTION_PHOTO_SIDE = 1920;

/** Pure: the caption stored with the photo, from the newest finished subtitle line (or a fixed note). */
export function photoCaption(ja?: string, en?: string): string {
  const line = (ja || en || '').replace(/\s+/g, ' ').trim();
  return line ? `字幕: ${[...line].slice(0, 80).join('')}` : '字幕タブで撮影';
}

/** Current video frame as JPEG, or null when the video has no picture yet (AR off or camera not ready). */
export async function frameJpeg(video: HTMLVideoElement | null): Promise<Blob | null> {
  if (!video || !video.videoWidth || !video.videoHeight) return null;
  const scale = Math.min(1, CAPTION_PHOTO_SIDE / Math.max(video.videoWidth, video.videoHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  canvas.getContext('2d')!.drawImage(video, 0, 0, canvas.width, canvas.height);
  return new Promise<Blob | null>((res) => canvas.toBlob((b) => res(b), 'image/jpeg', 0.88));
}

/** A photo file from the system camera, with the phone's rotation applied. */
export const fileJpeg = (f: File) => toJpeg(f, CAPTION_PHOTO_SIDE, 0.88);

/** Saves the photo as a memo entry in the current report (created when there is none). Returns the entry id. */
export async function saveCaptionPhoto(photo: Blob, caption: string, at = Date.now()): Promise<string> {
  const report = await ensureCurrentReport();
  const id = newId();
  await saveEntry({ id, reportId: report.id, at, kind: 'photo', photo, caption });
  return id;
}
