import { ConverseCommand } from '@aws-sdk/client-bedrock-runtime';
import { TranslateTextCommand } from '@aws-sdk/client-translate';
import { bedrock, translate } from './aws';
import { getConfig } from '../config';
import { normalizeEnglish, PROTECTED_RE } from '../sim/glossary';
import { buildConvMessage, cleanConvOutput, CONV_LLM_BUDGET_MS, CONV_SYSTEM, usableConvOutput, type ConvTurn } from '../sim/convTranslate';
import type { Lang } from './transcribe';

const short = (l: Lang) => (l === 'ja-JP' ? 'ja' : 'en');
export const other = (l: Lang): Lang => (l === 'ja-JP' ? 'en-US' : 'ja-JP');

// Transcribe writes the event name as "reinvent", which Translate renders as
// 再発明 ("reinvention"). sim/glossary normalizes known names, then they are kept
// untranslated with translate="no" spans, which Amazon Translate respects.
const PROTECTED = PROTECTED_RE;

function protect(text: string, from: Lang) {
  if (from !== 'en-US') return text;
  return normalizeEnglish(text).replace(PROTECTED, '<span translate="no">$1</span>');
}
const unprotect = (s: string) => s.replace(/<span translate="no">\s*(.*?)\s*<\/span>/g, '$1');

const cache = new Map<string, string>();

/** Translates between Japanese and English with Amazon Translate (small LRU cache). */
export async function translateText(text: string, from: Lang): Promise<string> {
  const key = `${from}|${text}`;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;

  const res = await translate().send(
    new TranslateTextCommand({
      Text: protect(text, from),
      SourceLanguageCode: short(from),
      TargetLanguageCode: short(other(from)),
    }),
  );
  const out = unprotect(res.TranslatedText ?? '');
  cache.set(key, out);
  if (cache.size > 500) cache.delete(cache.keys().next().value!);
  return out;
}

export const CONV_MODEL_DEFAULT = 'us.anthropic.claude-haiku-4-5-20251001-v1:0';
const llmCache = new Map<string, string>();

/**
 * Translates a finished conversation utterance with Claude Haiku 4.5 and the last turns of the session as
 * context (qa/eval: meaning score 4.66 vs 4.07 for Amazon Translate on recognized speech, TRANSLATION_QUALITY.md).
 * Falls back to Amazon Translate on an error, an unusable answer or after CONV_LLM_BUDGET_MS.
 */
export async function translateUtterance(text: string, from: Lang, context: ConvTurn[]): Promise<string> {
  const key = `${from}|${text}`;
  const hit = llmCache.get(key);
  if (hit !== undefined) return hit;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), CONV_LLM_BUDGET_MS);
  try {
    const res = await bedrock().send(
      new ConverseCommand({
        modelId: getConfig().convModelId ?? CONV_MODEL_DEFAULT,
        system: [{ text: CONV_SYSTEM[from] }],
        messages: [{ role: 'user', content: [{ text: buildConvMessage(text, from, context) }] }],
        inferenceConfig: { maxTokens: 300, temperature: 0.2 },
      }),
      { abortSignal: ac.signal },
    );
    const out = cleanConvOutput(res.output?.message?.content?.[0]?.text ?? '', from);
    if (!usableConvOutput(out, text, from)) throw new Error('unusable translation');
    llmCache.set(key, out);
    if (llmCache.size > 200) llmCache.delete(llmCache.keys().next().value!);
    return out;
  } catch (err) {
    console.warn('conversation LLM translation failed, using Amazon Translate', err);
    return translateText(text, from);
  } finally {
    clearTimeout(timer);
  }
}
