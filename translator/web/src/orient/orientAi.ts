// TEMPORARY tool (re:Orient): two Bedrock calls per photo (a 2x2 contact sheet, two tile orders). See translator/PHOTO_ORIENT_TOOL.md. Logs nothing: no photo bytes, no model text.
import { ConverseCommand } from '@aws-sdk/client-bedrock-runtime';
import { getConfig } from '../config';
import { bedrock } from '../lib/aws';
import { toJpeg } from '../lib/image';
import { turnedSize, turnTransform, type Turn } from '../lib/rotateMath';
import { backoffMs, combinePasses, isThrottle, MAX_RETRIES, parseSheetAnswer, PASSES, SEND_QUALITY, SEND_SIDE, SHEET_PROMPT, tilesFor, type Verdict } from './orientLogic';

const DEFAULT_MODEL = 'us.anthropic.claude-haiku-4-5-20251001-v1:0';
const TIMEOUT_MS = 30_000;
const CELL = 400;
const GAP = 8;

export interface OrientResult extends Verdict { passes: (Turn | null)[]; reasons: string[] }

const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((res) => {
  const t = setTimeout(res, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); res(); }, { once: true });
});

/** Draws the 2x2 sheet: each tile is the photo turned clockwise by its turn (same transform sequence as rotateJpeg), fitted and centred in its cell, with a letter badge. */
async function makeSheet(bmp: ImageBitmap, passIndex: number): Promise<Uint8Array> {
  const size = CELL * 2 + GAP;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#111';
  ctx.fillRect(0, 0, size, size);
  tilesFor(passIndex).forEach((tile, i) => {
    const ox = (i % 2) * (CELL + GAP);
    const oy = Math.floor(i / 2) * (CELL + GAP);
    const turned = turnedSize(bmp.width, bmp.height, tile.turn);
    const scale = Math.min(CELL / turned.w, CELL / turned.h);
    const t = turnTransform(bmp.width, bmp.height, tile.turn);
    ctx.save();
    ctx.translate(ox + (CELL - turned.w * scale) / 2, oy + (CELL - turned.h * scale) / 2);
    ctx.scale(scale, scale);
    ctx.translate(t.tx, t.ty);
    ctx.rotate(t.angle);
    ctx.drawImage(bmp, 0, 0);
    ctx.restore();
    ctx.fillStyle = '#000';
    ctx.fillRect(ox, oy, 64, 64);
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 48px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(tile.label, ox + 32, oy + 34);
  });
  const blob = await new Promise<Blob>((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('画像を変換できません'))), 'image/jpeg', 0.8));
  return new Uint8Array(await blob.arrayBuffer());
}

async function askPass(bytes: Uint8Array, passIndex: number, signal?: AbortSignal) {
  for (let attempt = 0; ; attempt++) {
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    try {
      const res = await bedrock().send(
        new ConverseCommand({
          modelId: getConfig().voiceModelId ?? DEFAULT_MODEL,
          system: [{ text: SHEET_PROMPT }],
          messages: [{ role: 'user', content: [{ image: { format: 'jpeg', source: { bytes } } }, { text: 'Which of A, B, C, D shows the photo upright? JSON only.' }] }],
          inferenceConfig: { maxTokens: 120, temperature: 0 },
        }),
        { abortSignal: signal ? AbortSignal.any([signal, timeout]) : timeout },
      );
      return parseSheetAnswer((res.output?.message?.content ?? []).map((c) => c.text ?? '').join(''), passIndex);
    } catch (err) {
      if (!isThrottle(err) || attempt >= MAX_RETRIES || signal?.aborted) throw err;
      await sleep(backoffMs(attempt), signal);
    }
  }
}

/** Decides which clockwise turn makes the photo upright from two contact-sheet passes (different tile orders). Throws when a pass cannot be asked (network, model). */
export async function askOrientation(blob: Blob, signal?: AbortSignal): Promise<OrientResult> {
  const small = await toJpeg(blob, SEND_SIDE, SEND_QUALITY);
  const bmp = await createImageBitmap(small, { imageOrientation: 'from-image' });
  const passes: (Turn | null)[] = [];
  const reasons: string[] = [];
  try {
    for (let p = 0; p < PASSES; p++) {
      const a = await askPass(await makeSheet(bmp, p), p, signal);
      passes.push(a.turn);
      reasons.push(a.reason);
    }
  } finally { bmp.close(); }
  return { ...combinePasses(passes), passes, reasons };
}
