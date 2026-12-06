import { ConverseCommand } from '@aws-sdk/client-bedrock-runtime';
import { getConfig } from '../config';
import { bedrock } from './aws';
import { logNext } from './oplog/recoLog';
import { type Excerpt, type NextPool, type ValidNext, NEXT_TOOL, nextRequest, parseNext, validateNext } from './nextSessions';

/**
 * Network side of 「次のセッションを探す」 (Issue #28). One tap makes one Converse call with the forced tool, using the same
 * model (cfg.modelId) and the same browser credentials as the AI day plan, so no new permission is needed. Nothing is stored here.
 */
const TIMEOUT_MS = 45_000;

/** The caller's signal plus a timeout. AbortSignal.any is missing on older Safari: there the caller's signal alone is used. */
export function withTimeout(signal?: AbortSignal): AbortSignal | undefined {
  const timeout = typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(TIMEOUT_MS) : undefined;
  if (!signal) return timeout;
  if (!timeout || typeof AbortSignal.any !== 'function') return signal;
  return AbortSignal.any([signal, timeout]);
}

export interface NextResult {
  valid: ValidNext;
  model: string;
  latencyMs: number;
  usage?: { inputTokens?: number; outputTokens?: number };
}

/** One Converse call. Throws on network/model errors or when nothing usable comes back. */
export async function askNext(ex: Excerpt, pool: NextPool, keynote: string | undefined, signal?: AbortSignal): Promise<NextResult> {
  const model = getConfig().modelId;
  const t0 = performance.now();
  const res = await bedrock().send(new ConverseCommand(nextRequest(ex, pool.cands, model, keynote)), { abortSignal: withTimeout(signal) });
  const tool = res.output?.message?.content?.find((c) => c.toolUse?.name === NEXT_TOOL)?.toolUse;
  if (!tool) throw new Error(`AI がおすすめを返しませんでした (${res.stopReason ?? 'unknown'})`);
  const valid = validateNext(parseNext(tool.input), ex, pool.cands);
  if (!valid.picks.length) throw new Error('AI の答えに使える候補がありませんでした');
  return { valid, model, latencyMs: Math.round(performance.now() - t0), usage: { inputTokens: res.usage?.inputTokens, outputTokens: res.usage?.outputTokens } };
}

export { logNext };
