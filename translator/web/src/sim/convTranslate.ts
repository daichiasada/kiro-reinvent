// Sentence-level translation for the conversation tab (Japanese <-> English) with an LLM and recent
// utterances as context. Pure: prompt building and output cleanup only, no I/O.
import { glossaryPrompt, normalizeEnglish, restoreNames, TERMS } from './glossary';

export type ConvLang = 'ja-JP' | 'en-US';

export interface ConvTurn {
  lang: ConvLang;
  text: string;
  translated: string;
}

const READINGS = TERMS.filter((t) => ['AgentCore', 'Bedrock', 'Kiro', 're:Invent', 'Lambda', 'S3', 'SageMaker', 'DynamoDB'].includes(t.name))
  .map((t) => `${t.reading}=${t.name}`)
  .join('、');

export const CONV_SYSTEM: Record<ConvLang, string> = {
  'en-US': `あなたは AWS re:Invent の会場で、日本人参加者と英語話者の対面の会話を通訳します。英語の発言を、自然で丁寧な日本語の話し言葉に訳します。
- 訳文だけを出力する。説明、引用符、括弧、前置きは付けない。
- 否定、依頼、疑問、数字、時刻、金額、部屋番号を正確に保つ。意味を逆にしない。
- 音声認識の誤りらしい語は、会話の流れから最も自然な意味で訳す。
- ${glossaryPrompt()}`,
  'ja-JP': `You interpret a face-to-face conversation at AWS re:Invent between a Japanese attendee and an English speaker. Translate the Japanese utterance into natural, polite spoken English.
- Output only the translation. No notes, quotes, brackets or preamble.
- Keep negation, requests, questions, numbers, times, prices and room numbers exactly. Never reverse the meaning.
- If a word looks like a speech recognition error, translate the most natural meaning in the flow of the conversation.
- Product names in katakana are written in English: ${READINGS}. Keep Latin names as they are.`,
};

/** User message: up to `max` previous turns of the session, then the utterance to translate. */
export function buildConvMessage(text: string, lang: ConvLang, context: ConvTurn[], max = 3): string {
  const src = lang === 'en-US' ? normalizeEnglish(text) : text;
  const ctx = context
    .slice(-max)
    .map((c) => `${c.lang === 'ja-JP' ? 'JA' : 'EN'}: ${c.text}\n=> ${c.translated}`)
    .join('\n');
  return `${ctx ? `[Previous turns]\n${ctx}\n\n` : ''}[Translate]\n${src}`;
}

/** Time budget for the whole LLM call; after it the Amazon Translate result is used instead. */
export const CONV_LLM_BUDGET_MS = 2500;

const JA_CHAR = /[\u3040-\u30ff\u4e00-\u9fff]/;
const KANA = /[\u3040-\u30ff]/g;

/** False when the LLM output should not be shown (empty, wrong language, runaway length): use the fallback. */
export function usableConvOutput(out: string, src: string, lang: ConvLang): boolean {
  const t = out.trim();
  if (!t) return false;
  if (t.length > Math.max(60, src.length * 5)) return false;
  if (lang === 'en-US') return JA_CHAR.test(t);
  if (!/[A-Za-z]/.test(t)) return false;
  return (t.match(KANA)?.length ?? 0) <= t.length * 0.2;
}

/** Removes wrappers models sometimes add ("訳:", quotes, a trailing note line) and fixes known names. */
export function cleanConvOutput(out: string, lang: ConvLang): string {
  let t = out.trim();
  t = t.replace(/^(?:\[?(?:Translate|Translation|訳|翻訳)\]?\s*[:：]?\s*)/i, '');
  // Keep only the first paragraph: later ones are explanations.
  t = t.split(/\n\s*\n/)[0].trim();
  const q = t.match(/^["「“](.*)["」”]$/s);
  if (q) t = q[1].trim();
  return lang === 'en-US' ? restoreNames(t) : t;
}
