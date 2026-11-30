// Proper nouns for re:Invent speech. Pure data and string functions (no I/O), shared by the
// Amazon Translate path (lib/translate.ts), the LLM prompt and Polly SSML.

export interface Term {
  /** Canonical spelling, kept as is on screen and in the translation. */
  name: string;
  /** How Transcribe tends to write it (case-insensitive). */
  heard: RegExp;
  /** Katakana reading used for Polly (Polly spells out or mispronounces Latin names). */
  reading: string;
  /** Japanese renderings the translator may produce instead of the name; rewritten back to `name`. */
  jaVariants?: string[];
}

export const TERMS: Term[] = [
  { name: 're:Invent', heard: /\b(?:aws\s+)?re\s?:?\s?invent\b/gi, reading: 'リインベント', jaVariants: ['再発明', 'リインヴェント'] },
  { name: 'AgentCore', heard: /\bagent\s?(?:core|corp?)\b/gi, reading: 'エージェントコア', jaVariants: ['エージェントコア', 'エージェント・コア'] },
  { name: 'Bedrock', heard: /\bbed\s?rock\b/gi, reading: 'ベッドロック', jaVariants: ['ベッドロック'] },
  { name: 'Kiro', heard: /\b(?:kiro|kyro|keero|kero|quiro|keyro)\b/gi, reading: 'キーロ', jaVariants: ['キーロ'] },
  { name: 'Lambda', heard: /\blambda\b/gi, reading: 'ラムダ', jaVariants: ['ラムダ'] },
  { name: 'S3', heard: /\b(?:s3|s\s?three|amazon s3)\b/gi, reading: 'エススリー', jaVariants: ['エス3', 'エススリー'] },
  { name: 'EC2', heard: /\b(?:ec2|e\s?c\s?two)\b/gi, reading: 'イーシーツー' },
  { name: 'DynamoDB', heard: /\bdynamo\s?db\b/gi, reading: 'ダイナモディービー' },
  { name: 'SageMaker', heard: /\bsage\s?maker\b/gi, reading: 'セージメーカー' },
  { name: 'CloudFront', heard: /\bcloud\s?front\b/gi, reading: 'クラウドフロント' },
  { name: 'CloudFormation', heard: /\bcloud\s?formation\b/gi, reading: 'クラウドフォーメーション' },
  { name: 'Nova', heard: /\bnova\b/gi, reading: 'ノバ' },
  { name: 'Polly', heard: /\bpolly\b/gi, reading: 'ポリー' },
  { name: 'Transcribe', heard: /\btranscribe\b/gi, reading: 'トランスクライブ' },
  { name: 'Amazon', heard: /\bamazon\b/gi, reading: 'アマゾン' },
  { name: 'AWS', heard: /\b(?:aws|a\s?w\s?s)\b/gi, reading: 'エーダブリューエス' },
  { name: 'API', heard: /\bapi\b/gi, reading: 'エーピーアイ' },
  { name: 'GPU', heard: /\bgpu\b/gi, reading: 'ジーピーユー' },
  { name: 'LLM', heard: /\bllm\b/gi, reading: 'エルエルエム' },
  { name: 'IAM', heard: /\biam\b/gi, reading: 'アイエーエム' },
];

/** Fixes how Transcribe wrote known names ("Agent Core" -> "AgentCore", "reinvent" -> "re:Invent"). */
export function normalizeEnglish(text: string): string {
  let t = text;
  for (const term of TERMS) t = t.replace(term.heard, term.name);
  return t;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const NAMES_RE = new RegExp(`(?<![A-Za-z0-9])(${[...TERMS].sort((a, b) => b.name.length - a.name.length).map((t) => escapeRe(t.name)).join('|')})(?![A-Za-z0-9])`, 'g');

/** Source for the Amazon Translate protection regex: names that must stay in Latin letters. */
export const PROTECTED_RE = /\b(re:Invent|AWS|Amazon [A-Z][\w-]*|Kiro|Bedrock|AgentCore|Lambda|SageMaker|S3|EC2|DynamoDB|CloudFront|CloudFormation)\b/g;

/** Rewrites Japanese renderings of known names back to the canonical Latin spelling. */
export function restoreNames(ja: string): string {
  let t = ja;
  for (const term of TERMS) {
    for (const v of term.jaVariants ?? []) {
      // Katakana readings are only rewritten for the names the speaker should see in Latin.
      if (/^[\u30a0-\u30ff・]+$/.test(v) && !['AgentCore', 'Bedrock', 'Kiro', 'Lambda', 'S3'].includes(term.name)) continue;
      t = t.split(v).join(term.name);
    }
  }
  return t;
}

/** Prompt fragment listing names the LLM must copy verbatim. */
export function glossaryPrompt(): string {
  const names = TERMS.map((t) => t.name).join(', ');
  return `次の固有名詞・製品名は翻訳せず、英字の表記のまま出力すること: ${names}。`;
}

const xmlEscape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Escapes text for SSML and gives Latin names a katakana reading with <sub>. */
export function ssmlBody(text: string): string {
  let out = '';
  let last = 0;
  for (const m of text.matchAll(NAMES_RE)) {
    const term = TERMS.find((t) => t.name === m[1])!;
    out += xmlEscape(text.slice(last, m.index)) + `<sub alias="${term.reading}">${xmlEscape(m[1])}</sub>`;
    last = m.index + m[0].length;
  }
  return out + xmlEscape(text.slice(last));
}

/** Full SSML document for Polly with a speaking rate in percent (neural voices accept 20%-200%). */
export function toSsml(text: string, ratePercent: number): string {
  return `<speak><prosody rate="${Math.round(ratePercent)}%">${ssmlBody(text)}</prosody></speak>`;
}
