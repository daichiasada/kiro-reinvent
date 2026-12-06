import { ConverseCommand } from '@aws-sdk/client-bedrock-runtime';
import { getConfig } from '../config';
import { bedrock } from './aws';
import type { Excerpt } from './nextSessions';
import { SUMMARY_TOOL, parseSummary, summaryRequest } from './captionSummary';
import { withTimeout } from './nextSessionsAi';
import type { CaptionSummary } from './oplog/types';

/**
 * Network side of 「要約」 (Issue #30). One tap makes one Converse call (no retry loop) with the same model (cfg.modelId)
 * and browser credentials as 次のセッションを探す, so no new permission is needed. Nothing is logged or stored here.
 */
export async function askSummary(ex: Excerpt, signal?: AbortSignal): Promise<CaptionSummary> {
  const model = getConfig().modelId;
  const res = await bedrock().send(new ConverseCommand(summaryRequest(ex, model)), { abortSignal: withTimeout(signal) });
  const tool = res.output?.message?.content?.find((c) => c.toolUse?.name === SUMMARY_TOOL)?.toolUse;
  if (!tool) throw new Error(`AI が要約を返しませんでした (${res.stopReason ?? 'unknown'})`);
  const s = parseSummary(tool.input);
  return { ...s, createdAt: Date.now(), model, sampled: ex.usedLines < ex.totalLines };
}
