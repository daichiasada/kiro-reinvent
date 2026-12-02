import { DetectTextCommand } from '@aws-sdk/client-rekognition';
import { rekognition } from '../aws';

/**
 * PC screen capture for the ハンズオン tab, using the standard getDisplayMedia API (no extension).
 * See HANDSON_DESIGN.md.
 */
const MAX_SIDE = 1600;
const THUMB_SIDE = 320;

/** Phones and tablets cannot share their screen from a browser; so false there, and when the API is missing. */
export function isScreenCaptureSupported(): boolean {
  if (typeof navigator === 'undefined' || typeof navigator.mediaDevices?.getDisplayMedia !== 'function') return false;
  const uaData = (navigator as Navigator & { userAgentData?: { mobile?: boolean } }).userAgentData;
  if (uaData?.mobile) return false;
  return !/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
}

export interface GrabbedFrame {
  image: Blob;
  thumb: Blob;
  width: number;
  height: number;
}

function drawJpeg(video: HTMLVideoElement, maxSide: number, quality: number): Promise<{ blob: Blob; width: number; height: number }> {
  const scale = Math.min(1, maxSide / Math.max(video.videoWidth, video.videoHeight));
  const width = Math.max(1, Math.round(video.videoWidth * scale));
  const height = Math.max(1, Math.round(video.videoHeight * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.getContext('2d')!.drawImage(video, 0, 0, width, height);
  return new Promise((res, rej) =>
    canvas.toBlob((b) => (b ? res({ blob: b, width, height }) : rej(new Error('画面を画像にできませんでした'))), 'image/jpeg', quality),
  );
}

export interface ScreenCapture {
  grab(): Promise<GrabbedFrame>;
  /** Releases every track of the shared screen. Safe to call twice. */
  stop(): void;
}

/** Asks the browser to share a screen, window or tab. `onEnded` fires when sharing stops (also from the browser's own stop button). */
export async function startScreenCapture(onEnded: () => void): Promise<ScreenCapture> {
  if (!isScreenCaptureSupported()) throw new Error('この端末では画面を共有できません');
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    stream.getTracks().forEach((t) => t.stop());
    video.srcObject = null;
  };
  stream.getVideoTracks().forEach((t) => t.addEventListener('ended', () => { stop(); onEnded(); }));
  try {
    await video.play();
    if (!video.videoWidth) await new Promise<void>((res, rej) => {
      video.onloadedmetadata = () => res();
      setTimeout(() => rej(new Error('画面の映像を取得できませんでした')), 5000);
    });
  } catch (e) {
    stop();
    throw e;
  }
  return {
    stop,
    async grab() {
      if (stopped) throw new Error('画面の共有は終わっています');
      const full = await drawJpeg(video, MAX_SIDE, 0.85);
      const small = await drawJpeg(video, THUMB_SIDE, 0.7);
      return { image: full.blob, thumb: small.blob, width: full.width, height: full.height };
    },
  };
}

/** Pure: the detected LINE texts in reading order (top to bottom by line centre, then left to right). */
export function linesInReadingOrder(
  dets: Array<{ Type?: string; DetectedText?: string; Geometry?: { BoundingBox?: { Top?: number; Left?: number; Height?: number } } }>,
): string {
  return dets
    .filter((d) => d.Type === 'LINE' && d.DetectedText)
    .map((d) => ({ t: d.DetectedText!, y: (d.Geometry?.BoundingBox?.Top ?? 0) + (d.Geometry?.BoundingBox?.Height ?? 0) / 2, x: d.Geometry?.BoundingBox?.Left ?? 0 }))
    .sort((a, b) => a.y - b.y || a.x - b.x)
    .map((l) => l.t)
    .join('\n');
}

/** Reads the text on a captured screen with Rekognition DetectText. Throws on failure; the caller keeps the shot. */
export async function ocrImage(image: Blob): Promise<string> {
  const res = await rekognition().send(
    new DetectTextCommand({
      Image: { Bytes: new Uint8Array(await image.arrayBuffer()) },
      Filters: { WordFilter: { MinConfidence: 70 } },
    }),
  );
  return linesInReadingOrder(res.TextDetections ?? []);
}
