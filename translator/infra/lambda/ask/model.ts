// Per-model Converse settings for the ask answer call.
// Every model not listed here keeps the request the stack was tuned with (Nova 2 Lite / Claude Haiku 4.5).
// Adapted from reinvent-picker/infra/lambda/model.ts (same repo family; copied rather than imported across projects).

/** Amazon Ergo (amazon.ergo-1.0, us./global. profiles): always reasons before answering and the reasoning tokens
 * count as output tokens. It rejects the temperature field. Measured in the session picker (PICKER_DESIGN.md): an
 * output budget of 1,500 always ends with stopReason max_tokens, so the answer budget is raised for Ergo only. */
const ERGO = /(^|\.)amazon\.ergo/;

export interface ModelProfile {
  /** false: omit temperature (the model returns a ValidationException otherwise). */
  temperature: boolean;
  /** Output budget for the answer call, or undefined for the caller's default. */
  maxOutputTokens?: number;
  /** Output budget for a short chat-style call, if one is added. */
  chatMaxTokens?: number;
  /** Appended to the system prompt. */
  promptHint: string;
}

const DEFAULT: ModelProfile = { temperature: true, promptHint: '' };
const ERGO_PROFILE: ModelProfile = {
  temperature: false,
  maxOutputTokens: 16000,
  chatMaxTokens: 4000,
  promptHint: '\nThink briefly: a few sentences of reasoning at most, then answer. Do not re-check every rule; the answer is verified afterwards.',
};

export const modelProfile = (modelId: string): ModelProfile => (ERGO.test(modelId) ? ERGO_PROFILE : DEFAULT);

/** Converse inferenceConfig for a model. Omits temperature where the model does not support it. */
export function inferenceConfigFor(modelId: string, maxTokens: number, temperature: number) {
  return modelProfile(modelId).temperature ? { maxTokens, temperature } : { maxTokens };
}

/** The ask answer request's inferenceConfig. Non-Ergo models keep exactly the existing values. */
export function answerInferenceConfigFor(modelId: string) {
  return inferenceConfigFor(modelId, modelProfile(modelId).temperature ? 900 : (modelProfile(modelId).maxOutputTokens ?? 900), 0.1);
}

/** Billed input tokens. Some models (Ergo) cache the prompt automatically and report it as cache read/write tokens
 * with inputTokens near 0. Counted at the input price as an upper bound. */
export const inputTokensOf = (u?: { inputTokens?: number; cacheReadInputTokens?: number; cacheWriteInputTokens?: number }) =>
  (u?.inputTokens ?? 0) + (u?.cacheReadInputTokens ?? 0) + (u?.cacheWriteInputTokens ?? 0);
