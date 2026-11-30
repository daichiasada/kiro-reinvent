// Lambda Function URL (AuthType AWS_IAM, InvokeMode RESPONSE_STREAM) for the 質問 tab.
// Streams newline-delimited JSON events (see ASK_ARCHITECTURE.md). CORS is handled by the
// Function URL configuration, so the handler never sets CORS headers itself.
import type { Writable } from 'node:stream';
import { LIMITS, parseInput, runAsk, type AskEvent } from './pipeline';

interface UrlEvent {
  body?: string;
  isBase64Encoded?: boolean;
  requestContext?: { http?: { method?: string } };
}
interface HttpStreamFactory {
  from(stream: Writable, meta: { statusCode: number; headers?: Record<string, string> }): Writable;
}
declare const awslambda: {
  streamifyResponse(handler: (event: UrlEvent, stream: Writable) => Promise<void>): unknown;
  HttpResponseStream: HttpStreamFactory;
};

const MODEL_ID = process.env.MODEL_ID ?? '';
const ANSWER_MODEL_ID = process.env.ANSWER_MODEL_ID || undefined;
const KB_ID = process.env.KNOWLEDGE_BASE_ID ?? '';
const REGION = process.env.AWS_REGION ?? 'us-west-2';

function finish(stream: Writable): Promise<void> {
  return new Promise((resolve) => {
    stream.end(() => resolve());
  });
}

async function reject(stream: Writable, statusCode: number, message: string) {
  const out = awslambda.HttpResponseStream.from(stream, { statusCode, headers: { 'content-type': 'application/json' } });
  out.write(JSON.stringify({ type: 'error', message }));
  await finish(out);
}

export const handler = awslambda.streamifyResponse(async (event, stream) => {
  if (event.requestContext?.http?.method !== 'POST') return reject(stream, 405, 'POST only');
  const rawBody = event.isBase64Encoded ? Buffer.from(event.body ?? '', 'base64').toString('utf8') : (event.body ?? '');
  if (Buffer.byteLength(rawBody) > LIMITS.bodyBytes) return reject(stream, 413, 'body too large');
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return reject(stream, 400, 'body must be JSON');
  }
  const input = parseInput(parsed);
  if (typeof input === 'string') return reject(stream, 400, input);

  const out = awslambda.HttpResponseStream.from(stream, {
    statusCode: 200,
    headers: { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' },
  });
  const emit = (e: AskEvent) => out.write(`${JSON.stringify(e)}\n`);
  const usage = { inputTokens: 0, outputTokens: 0, calls: 0 };
  const t0 = Date.now();
  try {
    const v = await runAsk(input, { modelId: MODEL_ID, answerModelId: ANSWER_MODEL_ID, knowledgeBaseId: KB_ID, region: REGION }, emit, usage);
    // Metrics only: no question or answer text in the logs.
    console.log(JSON.stringify({ ms: Date.now() - t0, ...usage, grounded: v.grounded, sources: v.sources.length, removed: v.removed }));
  } catch (err) {
    console.error('ask failed', err instanceof Error ? err.name : 'unknown', err instanceof Error ? err.message : '');
    emit({ type: 'error', message: '回答の作成中にエラーが発生しました。もう一度お試しください。' });
  }
  await finish(out);
});
