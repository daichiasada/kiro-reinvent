// TEMPORARY tool (re:Orient): one Bedrock call per photo. See translator/PHOTO_ORIENT_TOOL.md. Logs nothing: no photo bytes, no model text.
import { ConverseCommand } from '@aws-sdk/client-bedrock-runtime';
import { getConfig } from '../config';
import { bedrock } from '../lib/aws';
import { toJpeg } from '../lib/image';
import { backoffMs, isThrottle, MAX_RETRIES, ORIENT_PROMPT, parseVerdict, SEND_QUALITY, SEND_SIDE, type Verdict } from './orientLogic';

const DEFAULT_MODEL = 'us.anthropic.claude-haiku-4-5-20251001-v1:0';
const TIMEOUT_MS = 30_000;

const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((res) => {
  const t = setTimeout(res, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); res(); }, { once: true });
});

/** Asks which clockwise turn makes the photo upright. The picture is downscaled with EXIF applied first. Throws when it cannot be judged (network, model). */
export async function askOrientation(blob: Blob, signal?: AbortSignal): Promise<Verdict> {
  const jpeg = await toJpeg(blob, SEND_SIDE, SEND_QUALITY);
  const bytes = new Uint8Array(await jpeg.arrayBuffer());
  for (let attempt = 0; ; attempt++) {
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    try {
      const res = await bedrock().send(
        new ConverseCommand({
          modelId: getConfig().voiceModelId ?? DEFAULT_MODEL,
          system: [{ text: ORIENT_PROMPT }],
          messages: [{ role: 'user', content: [{ image: { format: 'jpeg', source: { bytes } } }, { text: 'How many degrees clockwise to make this upright? JSON only.' }] }],
          inferenceConfig: { maxTokens: 60, temperature: 0 },
        }),
        { abortSignal: signal ? AbortSignal.any([signal, timeout]) : timeout },
      );
      return parseVerdict((res.output?.message?.content ?? []).map((c) => c.text ?? '').join(''));
    } catch (err) {
      if (!isThrottle(err) || attempt >= MAX_RETRIES || signal?.aborted) throw err;
      await sleep(backoffMs(attempt), signal);
    }
  }
}
