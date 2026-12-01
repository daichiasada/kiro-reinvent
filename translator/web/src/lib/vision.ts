import { ConverseStreamCommand } from '@aws-sdk/client-bedrock-runtime';
import { DetectTextCommand } from '@aws-sdk/client-rekognition';
import { getConfig } from '../config';
import { bedrock, rekognition } from './aws';
import { translateText } from './translate';
import { zoomCrop } from './zoomMath';

export interface Frame {
  bytes: Uint8Array;
  width: number;
  height: number;
  url: string; // object URL for showing a frozen frame
}

/** Captures the current video frame as JPEG, center-cropped by `digitalZoom` (long side ≤ 1280 px keeps Rekognition fast). */
export async function captureFrame(video: HTMLVideoElement, maxSide = 1280, digitalZoom = 1): Promise<Frame> {
  const src = zoomCrop(video.videoWidth, video.videoHeight, digitalZoom);
  const scale = Math.min(1, maxSide / Math.max(src.sw, src.sh));
  const width = Math.round(src.sw * scale);
  const height = Math.round(src.sh * scale);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.getContext('2d')!.drawImage(video, src.sx, src.sy, src.sw, src.sh, 0, 0, width, height);
  const blob = await new Promise<Blob>((res, rej) =>
    canvas.toBlob((b) => (b ? res(b) : rej(new Error('capture failed'))), 'image/jpeg', 0.85),
  );
  return { bytes: new Uint8Array(await blob.arrayBuffer()), width, height, url: URL.createObjectURL(blob) };
}

export interface TextBox {
  id: number;
  text: string;
  translated: string;
  /** Ratios (0–1) of the frame, as returned by Rekognition. */
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Finds English text lines with Amazon Rekognition and translates each with Amazon Translate. */
export async function detectAndTranslate(frame: Frame): Promise<TextBox[]> {
  const res = await rekognition().send(
    new DetectTextCommand({
      Image: { Bytes: frame.bytes },
      Filters: { WordFilter: { MinConfidence: 75, MinBoundingBoxHeight: 0.015 } },
    }),
  );
  const lines = (res.TextDetections ?? []).filter(
    (d) => d.Type === 'LINE' && d.DetectedText && /[A-Za-z]/.test(d.DetectedText) && d.Geometry?.BoundingBox,
  );
  return Promise.all(
    lines.map(async (d, i) => {
      const b = d.Geometry!.BoundingBox!;
      const text = d.DetectedText!;
      return {
        id: i,
        text,
        translated: await translateText(text, 'en-US').catch(() => text),
        left: b.Left ?? 0,
        top: b.Top ?? 0,
        width: b.Width ?? 0,
        height: b.Height ?? 0,
      };
    }),
  );
}

const SYSTEM_PROMPT = `あなたは、ラスベガスで開催される AWS re:Invent に初めて参加する日本人をサポートするアシスタントです。
画像に写っている英語(看板、メニュー、会場の案内、セッションのスライド、レシート、注意書きなど)を読み取り、日本語で説明してください。
- 最初の1行で「これは何か」を一言で。
- 続けて重要な内容を箇条書き(「・」を使う)で簡潔に。メニューなら料理の中身と価格、スライドなら要点と専門用語の補足。
- チップ、支払い、身分証、会場ルールなど米国特有の注意点があれば最後に一言添える。
- Markdown の見出しや太字は使わない。不確かなことは推測と明記する。`;

/** Streams a Japanese explanation of the image from a Bedrock vision model (Nova 2 Lite by default). */
export async function explainImage(frame: Frame, question: string, onText: (delta: string) => void, signal?: AbortSignal) {
  const res = await bedrock().send(
    new ConverseStreamCommand({
      modelId: getConfig().modelId,
      system: [{ text: SYSTEM_PROMPT }],
      messages: [
        {
          role: 'user',
          content: [
            { image: { format: 'jpeg', source: { bytes: frame.bytes } } },
            { text: question.trim() || 'この画像の内容を説明してください。' },
          ],
        },
      ],
      inferenceConfig: { maxTokens: 1024 },
    }),
    { abortSignal: signal },
  );
  for await (const ev of res.stream ?? []) {
    const t = ev.contentBlockDelta?.delta?.text;
    if (t) onText(t);
  }
}
