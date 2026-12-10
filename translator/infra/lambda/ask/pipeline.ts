// Grounded 質問 pipeline: rewrite -> retrieve (AWS Knowledge MCP + Bedrock KB) -> answer -> verify.
// Shared by the Lambda handler (index.ts) and the benchmark (infra/scripts/ask-bench).
import { BedrockAgentRuntimeClient, RetrieveCommand } from '@aws-sdk/client-bedrock-agent-runtime';
import { BedrockRuntimeClient, ConverseCommand, ConverseStreamCommand, type Message, type TokenUsage } from '@aws-sdk/client-bedrock-runtime';
import { CLARIFY_TEXT, MEET_TIPS, VENUE, VENUE_RESULTS, boothSpecified, dateNote, meetIntent, needsBoothClarification, searchVenue, venueIntent, venueUrlAllowed } from './venue';
import { answerInferenceConfigFor, inputTokensOf, modelProfile } from './model';

export const NO_ANSWER = '分かりません';
export const MCP_ENDPOINT = 'https://knowledge-mcp.global.api.aws';
export const SEARCH_FAILED = 'AWS ドキュメントと AWS 日本語サイトの両方を検索できませんでした。しばらくしてからもう一度お試しください。';

export const LIMITS = {
  questionChars: 500,
  historyTurns: 6,
  historyQChars: 300,
  historyAChars: 800,
  bodyBytes: 16_000,
  mcpTimeoutMs: 8_000,
  kbTimeoutMs: 8_000,
  docsResults: 5,
  kbResults: 4,
  passageChars: 1_800,
};

export interface Turn {
  q: string;
  a: string;
}
export interface AskInput {
  question: string;
  history: Turn[];
}
export type Origin = 'docs' | 'jp-kb' | 'venue';
export interface Passage {
  n: number;
  url: string;
  title: string;
  origin: Origin;
  text: string;
}
export interface SourceRef {
  n: number;
  url: string;
  title: string;
  origin: Origin;
}
export type AskEvent =
  | { type: 'status'; step: 'rewrite' | 'search' | 'answer' | 'verify' }
  | { type: 'rewrite'; query: string; en: string; en2?: string }
  | { type: 'sources'; items: SourceRef[]; used: Origin[]; failed: Origin[] }
  | { type: 'delta'; text: string }
  | { type: 'final'; answer: string; sources: SourceRef[]; removed: number; grounded: boolean; clarify?: boolean }
  | { type: 'error'; message: string };

export interface ModelUsage {
  inputTokens: number;
  outputTokens: number;
  /** Ergo reports most of its prompt here (inputTokens is near 0); already included in inputTokens. */
  cacheReadInputTokens?: number;
  cacheWriteInputTokens?: number;
  /** Last stop reason seen for this model (answer stream messageStop, or Converse stopReason). */
  stopReason?: string;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  calls: number;
  /** Per model ID, for cost estimates. inputTokens includes cache read/write tokens. */
  byModel?: Record<string, ModelUsage>;
}

export interface PipelineOptions {
  /** Small model for query rewriting (and the optional verifier). */
  modelId: string;
  /** Model that writes the cited answer (defaults to modelId). */
  answerModelId?: string;
  knowledgeBaseId: string;
  region: string;
  /** Extra LLM pass (temperature 0) that flags cited sentences the passages do not support. */
  llmVerify?: boolean;
  signal?: AbortSignal;
}

/** Validates the request body at the trust boundary. Returns an error string for 400. */
export function parseInput(raw: unknown): AskInput | string {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'body must be a JSON object';
  const o = raw as Record<string, unknown>;
  const extra = Object.keys(o).filter((k) => k !== 'question' && k !== 'history');
  if (extra.length) return `unexpected field: ${extra[0]}`;
  if (typeof o.question !== 'string') return 'question must be a string';
  const question = o.question.trim();
  if (!question) return 'question is empty';
  if (question.length > LIMITS.questionChars) return `question must be <= ${LIMITS.questionChars} chars`;
  const h = o.history ?? [];
  if (!Array.isArray(h)) return 'history must be an array';
  if (h.length > LIMITS.historyTurns) return `history must have <= ${LIMITS.historyTurns} turns`;
  const history: Turn[] = [];
  for (const t of h) {
    if (!t || typeof t !== 'object' || typeof (t as Turn).q !== 'string' || typeof (t as Turn).a !== 'string') {
      return 'history items must be {q: string, a: string}';
    }
    history.push({ q: (t as Turn).q.slice(0, LIMITS.historyQChars), a: stripCitations((t as Turn).a).slice(0, LIMITS.historyAChars) });
  }
  return { question, history };
}

/**
 * Removes citation markers from a previous answer. Its [n] point at that turn's sources, while the new prompt numbers
 * its passages from 1 again, so a copied sentence would otherwise pass enforceCitations under the wrong source.
 */
export function stripCitations(s: string): string {
  return normalizeCitations(s).replace(/\s*\[\d+\]/g, '');
}

/** Venue sources must be the exact URL of an ingested venue doc; everything else must pass allowedUrl. */
export function sourceAllowed(origin: Origin, url: string): boolean {
  return origin === 'venue' ? venueUrlAllowed(url) : allowedUrl(url);
}

/** Only AWS documentation and aws.amazon.com pages may be shown as sources. */
export function allowedUrl(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return false;
  if (u.hostname === 'docs.aws.amazon.com') return true;
  return u.hostname === 'aws.amazon.com' && !u.pathname.startsWith('/marketplace');
}

let bedrockClient: BedrockRuntimeClient | undefined;
let agentClient: BedrockAgentRuntimeClient | undefined;
const bedrock = (region: string) => (bedrockClient ??= new BedrockRuntimeClient({ region }));
const agent = (region: string) => (agentClient ??= new BedrockAgentRuntimeClient({ region }));

function addUsage(u: Usage, t: TokenUsage | undefined, model: string, stopReason?: string) {
  u.calls++;
  const input = inputTokensOf(t);
  u.inputTokens += input;
  u.outputTokens += t?.outputTokens ?? 0;
  const m = ((u.byModel ??= {})[model] ??= { inputTokens: 0, outputTokens: 0 });
  m.inputTokens += input;
  m.outputTokens += t?.outputTokens ?? 0;
  m.cacheReadInputTokens = (m.cacheReadInputTokens ?? 0) + (t?.cacheReadInputTokens ?? 0);
  m.cacheWriteInputTokens = (m.cacheWriteInputTokens ?? 0) + (t?.cacheWriteInputTokens ?? 0);
  if (stopReason) m.stopReason = stopReason;
}

function historyText(history: Turn[]): string {
  return history.map((t, i) => `Q${i + 1}: ${t.q}\nA${i + 1}: ${t.a.replace(/\s+/g, ' ')}`).join('\n');
}

const REWRITE_PROMPT = `あなたは AWS ドキュメント検索のクエリ作成係です。質問には答えません。
「これまでの会話」と「最新の質問」から、次の JSON だけを出力してください:
{"ja":"<会話を読まなくても意味が通る日本語の質問文>","en":"<English search phrase for AWS documentation, 3-10 words>","en2":"<a different, shorter English keyword query: service name + 1-3 doc nouns such as quotas, timeout, pricing, consistency>"}
ルール:
- 「それ」「これ」「その機能」などの指示語や省略は、会話に出てきた具体的なサービス名・機能名に置き換える。
- 最新の質問が新しい話題なら、会話は無視する。
- AWS と関係ない質問も、内容を変えずにそのまま書き換える。`;

export interface Rewritten {
  ja: string;
  en: string;
  /** Second, shorter keyword query (search engines rank docs pages differently per phrasing). */
  en2?: string;
}

export async function rewrite(input: AskInput, opts: PipelineOptions, usage: Usage): Promise<Rewritten> {
  const ctx = input.history.length ? `これまでの会話:\n${historyText(input.history.slice(-3))}\n\n` : '';
  try {
    const r = await bedrock(opts.region).send(
      new ConverseCommand({
        modelId: opts.modelId,
        system: [{ text: REWRITE_PROMPT }],
        messages: [{ role: 'user', content: [{ text: `${ctx}最新の質問: ${input.question}` }] }],
        inferenceConfig: { maxTokens: 200, temperature: 0 },
      }),
      { abortSignal: opts.signal },
    );
    addUsage(usage, r.usage, opts.modelId, r.stopReason);
    const text = r.output?.message?.content?.map((c) => c.text ?? '').join('') ?? '';
    const m = text.match(/\{[\s\S]*\}/);
    const j = m ? (JSON.parse(m[0]) as { ja?: unknown; en?: unknown; en2?: unknown }) : {};
    const str = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
    const ja = str(j.ja, 300) ?? input.question;
    const en = str(j.en, 200) ?? input.question;
    const en2 = str(j.en2, 200);
    return { ja, en, en2: en2 && en2.toLowerCase() !== en.toLowerCase() ? en2 : undefined };
  } catch (err) {
    if (opts.signal?.aborted) throw err;
    return { ja: input.question, en: input.question };
  }
}

interface McpHit {
  url: string;
  title: string;
  context: string;
}

/** Calls one AWS Knowledge MCP tool over JSON-RPC (stateless POST; JSON or SSE response). */
export async function mcpCall(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<string> {
  const timeout = AbortSignal.timeout(LIMITS.mcpTimeoutMs);
  const res = await fetch(MCP_ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!res.ok) throw new Error(`MCP HTTP ${res.status}`);
  let raw = await res.text();
  if (/^(event|data):/m.test(raw.slice(0, 20))) {
    raw = raw
      .split('\n')
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5))
      .join('\n');
  }
  const j = JSON.parse(raw) as { result?: { isError?: boolean; content?: { text?: string }[] }; error?: { message?: string } };
  if (j.error) throw new Error(`MCP error: ${j.error.message ?? 'unknown'}`);
  if (j.result?.isError) throw new Error(`MCP tool error: ${j.result.content?.[0]?.text?.slice(0, 200) ?? ''}`);
  return j.result?.content?.map((c) => c.text ?? '').join('') ?? '';
}

export async function searchDocs(phrase: string, signal?: AbortSignal): Promise<McpHit[]> {
  const text = await mcpCall('aws___search_documentation', { search_phrase: phrase, limit: LIMITS.docsResults + 3 }, signal);
  const j = JSON.parse(text) as { content?: { result?: { url?: string; title?: string; context?: string }[] } };
  const hits: McpHit[] = [];
  const seen = new Set<string>();
  for (const r of j.content?.result ?? []) {
    if (!r.url || !r.context || !allowedUrl(r.url)) continue;
    // SDK references repeat the same text across languages; keep one copy.
    const key = r.context.slice(0, 200);
    if (seen.has(r.url) || seen.has(key)) continue;
    seen.add(r.url);
    seen.add(key);
    hits.push({ url: r.url, title: r.title || r.url, context: r.context });
    if (hits.length >= LIMITS.docsResults) break;
  }
  return hits;
}

function titleOf(text: string, url: string): string {
  const first = text
    .split('\n')
    .map((l) => l.replace(/^#+\s*/, '').trim())
    .find((l) => l.length > 2);
  if (first && first.length <= 60) return first;
  try {
    return new URL(url).pathname.replace(/\/$/, '') || url;
  } catch {
    return url;
  }
}

export async function searchKb(query: string, opts: PipelineOptions): Promise<McpHit[]> {
  const timeout = AbortSignal.timeout(LIMITS.kbTimeoutMs);
  const r = await agent(opts.region).send(
    new RetrieveCommand({
      knowledgeBaseId: opts.knowledgeBaseId,
      retrievalQuery: { text: query },
      // Managed knowledge bases take managedSearchConfiguration (vectorSearchConfiguration is rejected).
      retrievalConfiguration: { managedSearchConfiguration: { numberOfResults: LIMITS.kbResults, rerankingModelType: 'MANAGED' } } as never,
    }),
    { abortSignal: opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout },
  );
  const hits: McpHit[] = [];
  for (const h of r.retrievalResults ?? []) {
    const url = h.location?.webLocation?.url ?? '';
    const text = h.content?.text;
    if (!text || !url.startsWith('https://aws.amazon.com/jp/') || !allowedUrl(url)) continue;
    hits.push({ url, title: titleOf(text, url), context: text });
  }
  return hits;
}

/** Runs both docs queries in parallel and interleaves their hits (dedupe by URL). Fails only if both fail. */
async function searchDocsBoth(q: Rewritten, signal?: AbortSignal): Promise<McpHit[]> {
  const runs = await Promise.allSettled([q.en, q.en2].filter((x): x is string => !!x).map((p) => searchDocs(p, signal)));
  const ok = runs.filter((r): r is PromiseFulfilledResult<McpHit[]> => r.status === 'fulfilled').map((r) => r.value);
  if (!ok.length) throw (runs[0] as PromiseRejectedResult).reason;
  const out: McpHit[] = [];
  for (let i = 0; out.length < LIMITS.docsResults + 1 && ok.some((l) => i < l.length); i++) {
    for (const l of ok) {
      const h = l[i];
      if (h && !out.some((x) => x.url === h.url) && out.length < LIMITS.docsResults + 1) out.push(h);
    }
  }
  return out;
}

/** Venue passages for the question (local, no network). `only` means the question is about the venues, so docs/KB are skipped. */
const TRAVEL_WORDS = /歩(け|い|く)|徒歩|移動|行き方|行ける|何分|距離|\bwalk|how long|get (to|from)/i;

export function venuePassages(question: string, q: Rewritten): { hits: ReturnType<typeof searchVenue>; only: boolean } {
  const hits = searchVenue([question, q.ja, q.en, q.en2 ?? '']);
  if (!hits.length) return { hits: [], only: false };
  // Without venue keywords the bundled docs only add noise to technical questions (generic words match by chance).
  if (!venueIntent(question, q.ja)) return { hits: [], only: false };
  const picked = hits.filter((h) => h.score >= hits[0].score * 0.2).slice(0, VENUE_RESULTS);
  // Moving between venues: the per-venue docs outscore the transport doc when two venues are named, so pin it.
  const between = VENUE.docs.find((d) => d.id === 'between-venues');
  if (between && TRAVEL_WORDS.test(question) && !picked.some((h) => h.doc.id === between.id)) picked.push({ doc: between, score: 0 });
  return { hits: picked, only: true };
}

export async function retrieve(q: Rewritten, opts: PipelineOptions, question = q.ja): Promise<{ passages: Passage[]; used: Origin[]; failed: Origin[] }> {
  const venue = venuePassages(question, q);
  const [docs, kb] = venue.only
    ? [undefined, undefined]
    : await Promise.allSettled([searchDocsBoth(q, opts.signal), searchKb(q.ja, opts)]);
  if (opts.signal?.aborted) throw new Error('aborted');
  const passages: Passage[] = [];
  const used: Origin[] = [];
  const failed: Origin[] = [];
  const add = (hits: McpHit[], origin: Origin) => {
    for (const h of hits) {
      if (passages.some((p) => p.url === h.url && p.text === h.context)) continue;
      passages.push({ n: passages.length + 1, url: h.url, title: h.title.slice(0, 120), origin, text: h.context.slice(0, LIMITS.passageChars) });
    }
  };
  if (venue.hits.length) {
    used.push('venue');
    add(
      venue.hits.map(({ doc }) => ({ url: doc.url, title: `${doc.title} (${VENUE.retrieved} 取得)`, context: doc.text })),
      'venue',
    );
  }
  if (docs) {
    if (docs.status === 'fulfilled') {
      used.push('docs');
      add(docs.value, 'docs');
    } else {
      failed.push('docs');
      console.warn('docs search failed', String(docs.reason));
    }
  }
  if (kb) {
    if (kb.status === 'fulfilled') {
      used.push('jp-kb');
      add(kb.value, 'jp-kb');
    } else {
      failed.push('jp-kb');
      console.warn('kb retrieve failed', String(kb.reason));
    }
  }
  return { passages, used, failed };
}

export const ANSWER_PROMPT = `あなたは AWS re:Invent に参加する日本人エンジニアのための質問応答アシスタントです。
「参照情報」の番号付き文章だけを根拠に、日本語で簡潔に答えてください。
ルール:
- 参照情報に書かれていないことは書かない。推測や一般知識で補わない。
- すべての文と箇条書きの末尾に、その文の内容がそのまま書かれている参照情報の番号を [1] や [2][3] の形で付ける (多くても 3 つ)。関係のない番号は付けない。番号のない文は表示されない。
- 同じ内容をくり返さない。
- 見出し、前置き、まとめだけの文は書かない。3〜6 文または箇条書きで答える。
- 参照情報に答えがない、または質問が AWS と関係ない場合は、必ず「${NO_ANSWER}。」で始めて、参照情報からは答えられないことを一文だけ書く (番号は付けない)。
- URL は書かない。数値・価格・日付は参照情報の表現のまま書く。参照情報どうしで値が違う場合は、新しい情報を優先し、違いがあることも番号付きで書く。
- 「これまでの会話」は質問の意図を理解するためだけに使い、根拠にはしない。`;

/** Added to the prompt only when venue passages are present. */
export const VENUE_RULES = `
会場・イベント情報の追加ルール:
- 個々のブースの場所 (ホール内の位置、近くの目印、方角) は、参照情報に書かれていない限り書かない。推測しない。ブース番号や企業名の位置が公開されていない場合は、参照情報の表現どおり「公開されていない」ことを番号付きで書く。
- 待ち合わせの質問では、参照情報にある範囲 (会場、Expo の場所とゾーン、開場時間、公式アプリのマップ) だけを書く。待ち合わせの一般的な助言は書かない (別途表示される)。
- 上の「${NO_ANSWER}。」で始めるルールは、参照情報に質問と関係する内容が 1 つもないときだけ使う。会場情報では、ブースの位置が分からなくても、Expo の会場・ゾーン・公式アプリのマップなど参照情報にある内容を答える。その場合は回答を「${NO_ANSWER}」で始めず、1 文目に「ブース番号と位置の対応は公開されていません [番号]」のように書く。
- 会場間の徒歩や移動の質問では、特定の 2 会場の徒歩の所要時間が参照情報になくても「分かりません」で始めない。1 文目に「会場ごとの徒歩の所要時間は公式ページに載っていません [番号]」と書き、続けて参照情報にある会場間の目安 (30〜45 分の余裕、無料のシャトル、モノレール) を答える。
- 日時と場所は参照情報の表現のまま書く。`;

export function passagesText(passages: Passage[]): string {
  return passages.map((p) => `[${p.n}] ${p.title} (${p.url})\n${p.text}`).join('\n\n');
}

export function answerMessages(input: AskInput, q: Rewritten, passages: Passage[]): Message[] {
  const ctx = input.history.length ? `これまでの会話 (根拠には使わない):\n${historyText(input.history.slice(-3))}\n\n` : '';
  const qText = q.ja && q.ja !== input.question ? `${input.question}\n(意図: ${q.ja})` : input.question;
  return [
    {
      role: 'user',
      content: [
        {
          text: `${ctx}参照情報:\n${passagesText(passages)}\n\n質問: ${qText}\n\n(すべての文末に [番号] を付けること。答えが参照情報にない場合は「${NO_ANSWER}。」から書き始めること)`,
        },
      ],
    },
  ];
}

export interface Unit {
  text: string;
  line: number;
  cites: number[];
}

/** Normalizes citation styles the model sometimes uses: 【1】, [1, 2], [1、2], [1-3]. */
export function normalizeCitations(s: string): string {
  return s
    .replace(/【\s*(\d+)\s*】/g, '[$1]')
    .replace(/\[(\d+)\s*[-–〜~]\s*(\d+)\]/g, (_, a: string, b: string) => {
      const lo = Number(a);
      const hi = Math.min(Number(b), lo + 10);
      return Array.from({ length: Math.max(0, hi - lo + 1) }, (_x, i) => `[${lo + i}]`).join('');
    })
    .replace(/\[(\d+(?:\s*[,、，]\s*\d+)+)\]/g, (_, list: string) =>
      list
        .split(/[,、，]/)
        .map((x) => `[${x.trim()}]`)
        .join(''),
    );
}

/** Splits an answer into sentence/bullet units, keeping trailing citation markers with their sentence. */
export function splitUnits(answer: string): Unit[] {
  const units: Unit[] = [];
  normalizeCitations(answer)
    .split('\n')
    .forEach((line, i) => {
      const re = /[^。！？!?]+(?:[。！？!?]+|$)(?:\s*\[\d+\])*/g;
      for (const m of line.matchAll(re)) {
        const text = m[0];
        if (!text.trim()) continue;
        const cites = [...text.matchAll(/\[(\d+)\]/g)].map((c) => Number(c[1]));
        units.push({ text, line: i, cites });
      }
    });
  return units;
}

/** Text with real content (not just bullet markers, punctuation or citations). */
function meaningful(s: string): boolean {
  return s.replace(/\[\d+\]/g, '').replace(/[\s\-*・#>:：。、.]/g, '').length >= 4;
}

export interface Verified {
  answer: string;
  sources: SourceRef[];
  removed: number;
  grounded: boolean;
}

export function noAnswerText(venue = false): string {
  if (venue) return `${NO_ANSWER}。取り込んだ会場・イベントの資料から、この質問に答えられる内容は見つかりませんでした。`;
  return `${NO_ANSWER}。AWS ドキュメントと aws.amazon.com/jp から、この質問に答えられる内容は見つかりませんでした。`;
}

/**
 * Keeps only units that cite at least one existing passage, renumbers the citations 1..k in
 * order of appearance and returns only the cited sources. `reject` holds unit indexes an
 * optional verifier flagged as unsupported.
 */
export function enforceCitations(answer: string, passages: Passage[], reject: Set<number> = new Set()): Verified {
  const trimmed = answer.trim();
  if (!trimmed || trimmed.startsWith(NO_ANSWER) || !passages.length) {
    return { answer: noAnswerText(passages.some((p) => p.origin === 'venue')), sources: [], removed: 0, grounded: false };
  }
  const byN = new Map(passages.filter((p) => sourceAllowed(p.origin, p.url)).map((p) => [p.n, p]));
  const units = splitUnits(trimmed);
  const kept: Unit[] = [];
  let removed = 0;
  units.forEach((u, i) => {
    const valid = u.cites.filter((n) => byN.has(n));
    if (!valid.length || reject.has(i)) {
      if (meaningful(u.text)) removed++;
      return;
    }
    if (!meaningful(u.text)) return;
    kept.push({ ...u, cites: valid });
  });
  if (!kept.length) return { answer: noAnswerText(passages.some((p) => p.origin === 'venue')), sources: [], removed, grounded: false };

  const renum = new Map<number, number>();
  for (const u of kept) for (const n of u.cites) if (!renum.has(n)) renum.set(n, renum.size + 1);
  const lines = new Map<number, string>();
  for (const u of kept) {
    const seen = new Set<number>();
    const text = u.text.replace(/\s*\[(\d+)\]/g, (_, d: string) => {
      const k = renum.get(Number(d));
      if (!k || seen.has(k)) return '';
      seen.add(k);
      return `[${k}]`;
    });
    lines.set(u.line, (lines.get(u.line) ?? '') + text);
  }
  const out = [...lines.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, l]) => l.trimEnd())
    .join('\n')
    .trim();
  const sources: SourceRef[] = [...renum.entries()].map(([n, k]) => {
    const p = byN.get(n)!;
    return { n: k, url: p.url, title: p.title, origin: p.origin };
  });
  return { answer: out, sources, removed, grounded: true };
}

const VERIFY_PROMPT = `あなたは事実確認係です。「文」のそれぞれについて、末尾の番号が示す参照情報に、その内容がはっきり書かれているかを判定します。
数値・制限・価格・日付が参照情報と違う文、参照情報にない内容を含む文は「裏付けなし」です。
次の JSON だけを出力してください: {"unsupported":[裏付けのない文の番号]}`;

/** Optional second pass (temperature 0) that flags cited sentences the passages do not support. */
export async function llmCheck(answer: string, passages: Passage[], opts: PipelineOptions, usage: Usage): Promise<Set<number>> {
  const units = splitUnits(answer.trim());
  const list = units.map((u, i) => `(${i}) ${u.text.trim()}`).join('\n');
  try {
    const r = await bedrock(opts.region).send(
      new ConverseCommand({
        modelId: opts.modelId,
        system: [{ text: VERIFY_PROMPT }],
        messages: [{ role: 'user', content: [{ text: `参照情報:\n${passagesText(passages)}\n\n文:\n${list}` }] }],
        inferenceConfig: { maxTokens: 200, temperature: 0 },
      }),
      { abortSignal: opts.signal },
    );
    addUsage(usage, r.usage, opts.modelId, r.stopReason);
    const text = r.output?.message?.content?.map((c) => c.text ?? '').join('') ?? '';
    const m = text.match(/\{[\s\S]*\}/);
    const j = m ? (JSON.parse(m[0]) as { unsupported?: unknown }) : {};
    return new Set(Array.isArray(j.unsupported) ? j.unsupported.filter((n): n is number => typeof n === 'number') : []);
  } catch (err) {
    if (opts.signal?.aborted) throw err;
    return new Set();
  }
}

/** Appends the fixed notes to a grounded answer that cites venue docs: meet-up tips (meet-up questions; `question` may carry recent questions, see meetContext) and the retrieval date. */
export function withVenueNotes(v: Verified, question: string): Verified {
  if (!v.grounded || !v.sources.some((s) => s.origin === 'venue')) return v;
  const notes = [meetIntent(question) ? MEET_TIPS : '', dateNote(VENUE.retrieved)].filter(Boolean);
  return { ...v, answer: `${v.answer}\n\n${notes.join('\n\n')}` };
}

/** The question, plus the recent questions when it is a bare booth reply ("ブース 1234 です") to a meet-up question. */
function meetContext(input: AskInput): string {
  return boothSpecified(input.question) ? [input.question, ...input.history.slice(-2).map((h) => h.q)].join('\n') : input.question;
}

/**
 * Answer + verify from passages that were already rewritten/retrieved. Extracted from runAsk so the benchmark can
 * run two answer models on exactly the same rewrite and retrieval. Non-Ergo requests are unchanged: the system
 * prompt is used as-is and inferenceConfig stays { maxTokens: 900, temperature: 0.1 }.
 */
export async function answerFromPassages(
  input: AskInput,
  q: Rewritten,
  passages: Passage[],
  opts: PipelineOptions,
  emit: (e: AskEvent) => void,
  usage: Usage,
): Promise<Verified> {
  emit({ type: 'status', step: 'answer' });
  const answerModelId = opts.answerModelId ?? opts.modelId;
  const base = passages.some((p) => p.origin === 'venue') ? ANSWER_PROMPT + VENUE_RULES : ANSWER_PROMPT;
  const res = await bedrock(opts.region).send(
    new ConverseStreamCommand({
      modelId: answerModelId,
      system: [{ text: base + modelProfile(answerModelId).promptHint }],
      messages: answerMessages(input, q, passages),
      inferenceConfig: answerInferenceConfigFor(answerModelId),
    }),
    { abortSignal: opts.signal },
  );
  let answer = '';
  let streamUsage: TokenUsage | undefined;
  let stopReason: string | undefined;
  for await (const ev of res.stream ?? []) {
    const t = ev.contentBlockDelta?.delta?.text;
    if (t) {
      answer += t;
      emit({ type: 'delta', text: t });
    }
    if (ev.messageStop?.stopReason) stopReason = ev.messageStop.stopReason;
    if (ev.metadata?.usage) streamUsage = ev.metadata.usage;
  }
  if (streamUsage) addUsage(usage, streamUsage, answerModelId, stopReason);

  emit({ type: 'status', step: 'verify' });
  // Venue answers are always verified: the citation check alone cannot tell whether a passage supports the sentence.
  const verify = opts.llmVerify || passages.some((p) => p.origin === 'venue');
  const reject = verify && !answer.trim().startsWith(NO_ANSWER) ? await llmCheck(answer, passages, opts, usage) : new Set<number>();
  return withVenueNotes(enforceCitations(answer, passages, reject), meetContext(input));
}

/** Runs the full pipeline, emitting NDJSON-ready events. */
export async function runAsk(input: AskInput, opts: PipelineOptions, emit: (e: AskEvent) => void, usage: Usage = { inputTokens: 0, outputTokens: 0, calls: 0 }): Promise<Verified> {
  if (needsBoothClarification(input.question, input.history)) {
    // Fixed question back: no model call, no factual claim, no sources (and nothing for enforceCitations to delete).
    const v: Verified = { answer: CLARIFY_TEXT, sources: [], removed: 0, grounded: false };
    emit({ type: 'final', ...v, clarify: true });
    return v;
  }
  emit({ type: 'status', step: 'rewrite' });
  const q = await rewrite(input, opts, usage);
  emit({ type: 'rewrite', query: q.ja, en: q.en, en2: q.en2 });

  emit({ type: 'status', step: 'search' });
  const { passages, used, failed } = await retrieve(q, opts, input.question);
  if (!used.length) {
    // Both searches failed: an outage, not "no answer". The client shows an error and keeps it out of memory and history.
    emit({ type: 'error', message: SEARCH_FAILED });
    return { answer: '', sources: [], removed: 0, grounded: false };
  }
  emit({ type: 'sources', items: passages.map(({ n, url, title, origin }) => ({ n, url, title, origin })), used, failed });
  if (!passages.length) {
    const v: Verified = { answer: noAnswerText(), sources: [], removed: 0, grounded: false };
    emit({ type: 'final', ...v });
    return v;
  }

  const v = await answerFromPassages(input, q, passages, opts, emit, usage);
  emit({ type: 'final', ...v });
  return v;
}
