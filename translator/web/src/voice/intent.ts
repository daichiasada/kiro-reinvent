// re:Voice intent engine: one Japanese utterance -> one validated VoiceAction via Bedrock Converse
// tool use (Claude Haiku 4.5, toolChoice any). The utterance is never logged.
import { ConverseCommand } from '@aws-sdk/client-bedrock-runtime';
import { bedrock } from '../lib/aws';
import { getConfig } from '../config';
import { buildRequest, toolUseOf, validateAction, type IntentContext, type VoiceAction } from './intentRules';

export type { IntentContext, VoiceAction, VenueId } from './intentRules';
export { DESTRUCTIVE, quickLocal, validateAction } from './intentRules';

const DEFAULT_MODEL = 'us.anthropic.claude-haiku-4-5-20251001-v1:0';

export async function interpret(utterance: string, context: IntentContext, signal?: AbortSignal): Promise<VoiceAction> {
  if (!utterance.trim()) return { kind: 'none' };
  const modelId = getConfig().voiceModelId ?? DEFAULT_MODEL;
  const res = await bedrock().send(new ConverseCommand(buildRequest(utterance, context, modelId)), { abortSignal: signal });
  return validateAction(toolUseOf(res.output?.message?.content));
}
