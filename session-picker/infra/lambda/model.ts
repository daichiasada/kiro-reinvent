// Per-model Converse settings. Every model not listed here keeps the defaults the stack was tuned with (Nova 2 Lite).

/** Amazon Ergo (amazon.ergo-1.0, us./global. profiles): always reasons before the tool call, and the reasoning tokens
 * count as output tokens. Measured 2026-12-03 (PICKER_DESIGN.md): 8k to 15k output tokens per recommendation, so 1500
 * always ends with stopReason max_tokens and no tool call. It also rejects the temperature field. */
const ERGO = /(^|\.)amazon\.ergo/;

export interface ModelProfile {
  /** false: omit temperature (the model returns a ValidationException otherwise). */
  temperature: boolean;
  /** Output budget for the recommendation call, or undefined for the caller's default. */
  maxOutputTokens?: number;
  /** Output budget for the chat call, or undefined for the caller's default. */
  chatMaxTokens?: number;
  /** Appended to the system prompt. */
  promptHint: string;
}

const DEFAULT: ModelProfile = { temperature: true, promptHint: '' };
const ERGO_PROFILE: ModelProfile = {
  temperature: false,
  maxOutputTokens: 16000,
  chatMaxTokens: 4000,
  promptHint: '\nThink briefly: a few sentences of reasoning at most, then call the tool. Do not re-check every rule; the server validates times and venues again.',
};

export const modelProfile = (modelId: string): ModelProfile => (ERGO.test(modelId) ? ERGO_PROFILE : DEFAULT);

/** Converse inferenceConfig for a model. Omits temperature where the model does not support it. */
export function inferenceConfigFor(modelId: string, maxTokens: number, temperature: number) {
  return modelProfile(modelId).temperature ? { maxTokens, temperature } : { maxTokens };
}

/** Billed input tokens. Some models (Ergo) cache the prompt automatically and report it as cache read/write tokens
 * with inputTokens near 0. Counted at the input price as an upper bound. */
export const inputTokensOf = (u?: { inputTokens?: number; cacheReadInputTokens?: number; cacheWriteInputTokens?: number }) =>
  (u?.inputTokens ?? 0) + (u?.cacheReadInputTokens ?? 0) + (u?.cacheWriteInputTokens ?? 0);
