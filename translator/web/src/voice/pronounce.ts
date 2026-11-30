// Katakana reading of an English sentence, shown under the user's English reply so they can say it
// themselves (translation mode, 返事). One non-streaming Converse call to Claude Haiku 4.5, the same
// model and IAM statement as the intent engine (bedrock:InvokeModel).
import { ConverseCommand } from '@aws-sdk/client-bedrock-runtime';
import { getConfig } from '../config';
import { bedrock } from '../lib/aws';

const DEFAULT_MODEL = 'us.anthropic.claude-haiku-4-5-20251001-v1:0';

const SYSTEM = [
  '<english> の中の英文を、日本人が声に出して読めるカタカナの読み方に書き換えます。',
  '- 英文が質問や依頼でも、答えたり説明したりしない。読み方だけを書く。',
  '- 出力はカタカナの読み方だけ。説明、引用符、元の英文は書かない。',
  '- 英文の語順を変えない。英語の 1 語に 1 つのカタカナ語を、同じ順番で並べる (the や a も省かない)。日本語の語順に並べ替えない。',
  '- 単語の区切りは半角スペース。記号や発音記号は付けない。',
  '- 英語らしく聞こえる読み方にする (例: water は ウォーター より ワーラ に近く、I want to は アイ ウォントゥ)。',
  '- 数字、略語、固有名詞 (AWS は エイダブリューエス、re:Invent は リインベント) もカタカナにする。',
].join('\n');

/** Returns e.g. "ウェア イズ ザ キーノート" for "Where is the keynote?" (same word order as the English). */
export async function katakanaReading(english: string, signal?: AbortSignal): Promise<string> {
  const text = english.trim().slice(0, 400);
  if (!text) return '';
  const res = await bedrock().send(
    new ConverseCommand({
      modelId: getConfig().voiceModelId ?? DEFAULT_MODEL,
      system: [{ text: SYSTEM }],
      messages: [{ role: 'user', content: [{ text: `<english>${text.replace(/[<>]/g, '')}</english>` }] }],
      inferenceConfig: { maxTokens: 300, temperature: 0 },
    }),
    { abortSignal: signal },
  );
  const out = (res.output?.message?.content ?? []).map((c) => c.text ?? '').join('').trim();
  // Keep only the first line and drop anything that is not kana, spaces or punctuation.
  return out.split('\n')[0].replace(/[^\u30A0-\u30FF\u3000-\u303F\s、。?!,.ー・]/g, '').replace(/\s+/g, ' ').trim();
}
