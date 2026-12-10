// Benchmark for the 質問 design choice (results summarized in ASK_ARCHITECTURE.md).
// (A) fixed pipeline = the Lambda code in lambda/ask/pipeline.ts (optionally + LLM verify)
// (B) Converse toolUse agent that calls the MCP tools and the KB itself (Nova 2 Lite, Claude Haiku 4.5)
// usage: AWS_REGION=us-west-2 npx tsx scripts/ask-bench/bench.ts [out.json]
// SHARED=1: current ask (Haiku) vs Ergo on one shared Nova rewrite/retrieval per question.
//   The follow-up uses one canonical history (the Haiku answer) for both models.
// ONLY='A haiku,A ergo' etc. also works; Ergo variants are opt-in and the default variant list is unchanged.
import { writeFileSync } from 'node:fs';
import { BedrockRuntimeClient, ConverseStreamCommand, type ContentBlock, type Message, type Tool } from '@aws-sdk/client-bedrock-runtime';
import {
  ANSWER_PROMPT,
  NO_ANSWER,
  answerFromPassages,
  enforceCitations,
  mcpCall,
  retrieve,
  rewrite,
  runAsk,
  searchDocs,
  searchKb,
  type Passage,
  type PipelineOptions,
  type Rewritten,
  type Turn,
  type Usage,
} from '../../lambda/ask/pipeline';
import { inputTokensOf } from '../../lambda/ask/model';

const REGION = 'us-west-2';
const NOVA = 'us.amazon.nova-2-lite-v1:0';
const HAIKU = 'us.anthropic.claude-haiku-4-5-20251001-v1:0';
const ERGO = 'us.amazon.ergo-1.0';
const KB = 'SQZ9Y909RH';
// USD per 1K tokens (AWS Price List API, us-west-2, 2026-11-22; Haiku/Ergo: list price for the US profile).
// Ergo prices were also verified for the session-picker benchmark (PICKER_DESIGN.md, 2026-12-03).
const PRICE: Record<string, { in: number; out: number }> = {
  [NOVA]: { in: 0.00033, out: 0.00275 },
  [HAIKU]: { in: 0.0011, out: 0.0055 },
  [ERGO]: { in: 0.0011, out: 0.0033 },
};

interface Q {
  id: string;
  question: string;
  history?: Turn[];
}
const LAMBDA_Q = 'Lambda 関数の最大実行時間は?';
const QUESTIONS: Q[] = [
  { id: 'lambda-timeout', question: LAMBDA_Q },
  { id: 's3-consistency', question: 'S3 の整合性モデルは?' },
  { id: 'followup-price', question: 'それの料金は?', history: [] /* filled with the A answer of lambda-timeout */ },
  { id: 'off-topic', question: '今夜のラスベガスで一番人気のピザ屋はどこですか?' },
  { id: 'jp-events', question: 'AWS 主催の日本のイベントやセミナーにはどんなものがありますか?' },
];

interface Result {
  id: string;
  variant: string;
  firstTokenMs: number;
  totalMs: number;
  usage: Usage;
  costUsd: number;
  answer: string;
  sources: string[];
  removed: number;
  grounded: boolean;
  toolCalls?: number;
  rewritten?: string;
  stopReason?: string;
  cacheReadInputTokens?: number;
  cacheWriteInputTokens?: number;
  /** Shared-retrieval mode: both answer models saw exactly this rewrite and these passages. */
  shared?: boolean;
  retrieval?: { query: string; en: string; en2?: string; urls: string[]; used: string[]; failed: string[] };
  error?: string;
}

const cost = (model: string, u: Usage) =>
  u.byModel
    ? Object.entries(u.byModel).reduce((s, [m, t]) => s + (t.inputTokens / 1000) * PRICE[m].in + (t.outputTokens / 1000) * PRICE[m].out, 0)
    : (u.inputTokens / 1000) * PRICE[model].in + (u.outputTokens / 1000) * PRICE[model].out;

const cloneUsage = (u: Usage): Usage => ({
  inputTokens: u.inputTokens,
  outputTokens: u.outputTokens,
  calls: u.calls,
  byModel: Object.fromEntries(Object.entries(u.byModel ?? {}).map(([m, t]) => [m, { ...t }])),
});
const cacheReadOf = (u: Usage) => Object.values(u.byModel ?? {}).reduce((s, t) => s + (t.cacheReadInputTokens ?? 0), 0);
const cacheWriteOf = (u: Usage) => Object.values(u.byModel ?? {}).reduce((s, t) => s + (t.cacheWriteInputTokens ?? 0), 0);

interface Shared {
  q: Rewritten;
  passages: Passage[];
  used: string[];
  failed: string[];
  usage: Usage;
  prepMs: number;
  retrieval: NonNullable<Result['retrieval']>;
}

/** Rewrite (Nova) and retrieval once per question, so two answer models see exactly the same sources. */
async function shareFor(q: Q): Promise<Shared> {
  const opts: PipelineOptions = { modelId: NOVA, knowledgeBaseId: KB, region: REGION };
  const usage: Usage = { inputTokens: 0, outputTokens: 0, calls: 0 };
  const t0 = Date.now();
  const rewritten = await rewrite({ question: q.question, history: q.history ?? [] }, opts, usage);
  const { passages, used, failed } = await retrieve(rewritten, opts, q.question);
  if (!used.length) throw new Error('shared retrieval failed for both sources');
  return {
    q: rewritten,
    passages,
    used,
    failed,
    usage,
    prepMs: Date.now() - t0,
    retrieval: {
      query: rewritten.ja,
      en: rewritten.en,
      en2: rewritten.en2,
      urls: passages.map((p) => p.url),
      used,
      failed,
    },
  };
}

async function runShared(q: Q, answerModelId: string, shared: Shared): Promise<Result> {
  const opts: PipelineOptions = { modelId: NOVA, answerModelId, knowledgeBaseId: KB, region: REGION };
  const usage = cloneUsage(shared.usage);
  const label = answerModelId === HAIKU ? 'haiku' : answerModelId === ERGO ? 'ergo' : 'nova';
  const t0 = Date.now();
  let first = 0;
  const v = await answerFromPassages({ question: q.question, history: q.history ?? [] }, shared.q, shared.passages, opts, (e) => {
    if (e.type === 'delta' && !first) first = Date.now() - t0;
  }, usage);
  return {
    id: q.id,
    variant: `A ${label}`,
    firstTokenMs: first ? shared.prepMs + first : 0,
    totalMs: shared.prepMs + (Date.now() - t0),
    usage,
    costUsd: cost(NOVA, usage),
    answer: v.answer,
    sources: v.sources.map((s) => s.url),
    removed: v.removed,
    grounded: v.grounded,
    rewritten: `${shared.q.ja} / ${shared.q.en}`,
    stopReason: usage.byModel?.[answerModelId]?.stopReason,
    cacheReadInputTokens: cacheReadOf(usage),
    cacheWriteInputTokens: cacheWriteOf(usage),
    shared: true,
    retrieval: shared.retrieval,
  };
}

async function runA(q: Q, llmVerify: boolean, answerModelId = NOVA): Promise<Result> {
  const opts: PipelineOptions = { modelId: NOVA, answerModelId, knowledgeBaseId: KB, region: REGION, llmVerify };
  const usage: Usage = { inputTokens: 0, outputTokens: 0, calls: 0 };
  const t0 = Date.now();
  let first = 0;
  let rewritten = '';
  const v = await runAsk({ question: q.question, history: q.history ?? [] }, opts, (e) => {
    if (e.type === 'delta' && !first) first = Date.now() - t0;
    if (e.type === 'rewrite') rewritten = `${e.query} / ${e.en}`;
  }, usage);
  const label = answerModelId === NOVA ? 'nova' : answerModelId === HAIKU ? 'haiku' : 'ergo';
  return {
    id: q.id,
    variant: `${llmVerify ? 'A+verify' : 'A'} ${label}`,
    firstTokenMs: first,
    totalMs: Date.now() - t0,
    usage,
    costUsd: cost(NOVA, usage),
    answer: v.answer,
    sources: v.sources.map((s) => s.url),
    removed: v.removed,
    grounded: v.grounded,
    rewritten,
    stopReason: usage.byModel?.[answerModelId]?.stopReason,
    cacheReadInputTokens: cacheReadOf(usage),
    cacheWriteInputTokens: cacheWriteOf(usage),
  };
}

const TOOLS: Tool[] = [
  {
    toolSpec: {
      name: 'search_documentation',
      description: 'Search current AWS documentation (docs.aws.amazon.com, aws.amazon.com). Use English keywords.',
      inputSchema: { json: { type: 'object', properties: { search_phrase: { type: 'string' } }, required: ['search_phrase'] } },
    },
  },
  {
    toolSpec: {
      name: 'read_documentation',
      description: 'Read one AWS documentation page as markdown when search chunks lack the answer.',
      inputSchema: { json: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] } },
    },
  },
  {
    toolSpec: {
      name: 'search_jp_site',
      description: 'Search the Japanese AWS site (aws.amazon.com/jp) knowledge base. Use a Japanese query.',
      inputSchema: { json: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } },
    },
  },
];

const AGENT_PROMPT = `${ANSWER_PROMPT}
ツールで参照情報を集めてから答えること。ツールの結果は [番号] 付きで返るので、その番号を引用に使う。ツールは最大 3 回まで。`;

async function runB(q: Q, model: string): Promise<Result> {
  const client = new BedrockRuntimeClient({ region: REGION });
  const usage: Usage = { inputTokens: 0, outputTokens: 0, calls: 0 };
  const passages: Passage[] = [];
  const ctx = q.history?.length ? `これまでの会話 (根拠には使わない):\n${q.history.map((t) => `Q: ${t.q}\nA: ${t.a}`).join('\n')}\n\n` : '';
  const messages: Message[] = [{ role: 'user', content: [{ text: `${ctx}質問: ${q.question}` }] }];
  const t0 = Date.now();
  let first = 0;
  let toolCalls = 0;
  let answer = '';
  let stopReason: string | undefined;
  for (let turn = 0; turn < 5; turn++) {
    const res = await client.send(
      new ConverseStreamCommand({
        modelId: model,
        system: [{ text: AGENT_PROMPT }],
        messages,
        toolConfig: { tools: TOOLS },
        inferenceConfig: { maxTokens: 900, temperature: 0.1 },
      }),
    );
    let text = '';
    const uses: { id: string; name: string; input: string }[] = [];
    let cur: { id: string; name: string; input: string } | undefined;
    for await (const ev of res.stream ?? []) {
      const start = ev.contentBlockStart?.start?.toolUse;
      if (start) {
        cur = { id: start.toolUseId!, name: start.name!, input: '' };
        uses.push(cur);
      }
      const d = ev.contentBlockDelta?.delta;
      if (d?.text) {
        text += d.text;
        if (!first && turn > 0) first = Date.now() - t0;
      }
      if (d?.toolUse?.input && cur) cur.input += d.toolUse.input;
      if (ev.metadata?.usage) {
        usage.calls++;
        usage.inputTokens += inputTokensOf(ev.metadata.usage);
        usage.outputTokens += ev.metadata.usage.outputTokens ?? 0;
      }
      if (ev.messageStop?.stopReason) stopReason = ev.messageStop.stopReason;
    }
    if (!uses.length) {
      answer = text;
      if (!first) first = Date.now() - t0;
      break;
    }
    const content: ContentBlock[] = [];
    if (text) content.push({ text });
    for (const u of uses) content.push({ toolUse: { toolUseId: u.id, name: u.name, input: JSON.parse(u.input || '{}') } });
    messages.push({ role: 'assistant', content });
    const results: ContentBlock[] = [];
    for (const u of uses) {
      toolCalls++;
      const args = JSON.parse(u.input || '{}') as Record<string, string>;
      let out = '';
      try {
        const hits =
          u.name === 'search_documentation'
            ? await searchDocs(args.search_phrase ?? q.question)
            : u.name === 'search_jp_site'
              ? await searchKb(args.query ?? q.question, { modelId: model, knowledgeBaseId: KB, region: REGION })
              : await (async () => {
                  const t = await mcpCall('aws___read_documentation', { requests: [{ url: args.url, max_length: 6000 }] });
                  const j = JSON.parse(t) as { content?: { result?: { url: string; content?: string }[] } };
                  return (j.content?.result ?? []).map((r) => ({ url: r.url, title: r.url, context: r.content ?? '' }));
                })();
        out = hits
          .map((h) => {
            const p: Passage = { n: passages.length + 1, url: h.url, title: h.title, origin: u.name === 'search_jp_site' ? 'jp-kb' : 'docs', text: h.context.slice(0, 6000) };
            passages.push(p);
            return `[${p.n}] ${p.title} (${p.url})\n${p.text}`;
          })
          .join('\n\n') || '(no results)';
      } catch (err) {
        out = `error: ${String(err)}`;
      }
      results.push({ toolResult: { toolUseId: u.id, content: [{ text: out }] } });
    }
    messages.push({ role: 'user', content: results });
  }
  const v = enforceCitations(answer, passages);
  return {
    id: q.id,
    variant: `B agent ${model === NOVA ? 'nova' : 'haiku'}`,
    firstTokenMs: first,
    totalMs: Date.now() - t0,
    usage,
    costUsd: cost(model, usage),
    answer: v.answer,
    sources: v.sources.map((s) => s.url),
    removed: v.removed,
    grounded: v.grounded,
    toolCalls,
    stopReason,
    cacheReadInputTokens: 0,
    cacheWriteInputTokens: 0,
  };
}

async function main() {
  const out: Result[] = [];
  const base: [string, (q: Q) => Promise<Result>][] = [
    ['A nova', (q) => runA(q, false)],
    ['A+verify nova', (q) => runA(q, true)],
    ['A haiku', (q) => runA(q, false, HAIKU)],
    ['B agent nova', (q) => runB(q, NOVA)],
    ['B agent haiku', (q) => runB(q, HAIKU)],
  ];
  // Available through ONLY=...; not part of the default run so existing Nova/Haiku benchmark runs stay unchanged.
  const extra: [string, (q: Q) => Promise<Result>][] = [
    ['A ergo', (q) => runA(q, false, ERGO)],
    ['A+verify ergo', (q) => runA(q, true, ERGO)],
  ];
  const only = process.env.ONLY?.split(',');
  const log = (name: string, q: Q, r: Result) => {
    console.log(
      `${name} ${q.id}: first ${r.firstTokenMs} ms, total ${r.totalMs} ms, in ${r.usage.inputTokens} out ${r.usage.outputTokens}, $${r.costUsd.toFixed(5)}, stop ${r.stopReason ?? '-'}, cache ${r.cacheReadInputTokens ?? 0}/${r.cacheWriteInputTokens ?? 0}, sources ${r.sources.length}, removed ${r.removed}, grounded ${r.grounded}${r.rewritten ? `, rewrite "${r.rewritten}"` : ''}`,
    );
    console.log(`   ${r.answer.replace(/\n/g, ' / ').slice(0, 300)}`);
  };
  const errorResult = (id: string, variant: string, err: unknown): Result => ({
    id,
    variant,
    firstTokenMs: 0,
    totalMs: 0,
    usage: { inputTokens: 0, outputTokens: 0, calls: 0 },
    costUsd: 0,
    answer: '',
    sources: [],
    removed: 0,
    grounded: false,
    error: String(err),
  });
  if (process.env.SHARED === '1') {
    // Current ask (Haiku) vs Ergo on exactly the same Nova rewrite and retrieval.
    const models: [string, string][] = [
      ['A haiku', HAIKU],
      ['A ergo', ERGO],
    ];
    // The follow-up uses one canonical history (the current production answer) for both models.
    let canonical = '';
    for (const q0 of QUESTIONS) {
      const q = q0.id === 'followup-price' ? { ...q0, history: [{ q: LAMBDA_Q, a: canonical }] } : q0;
      let shared: Shared;
      try {
        shared = await shareFor(q);
      } catch (err) {
        for (const [name] of models) {
          console.log(`${name} ${q.id}: ERROR ${String(err)}`);
          out.push(errorResult(q.id, name, err));
        }
        continue;
      }
      for (const [name, model] of models) {
        try {
          const r = await runShared(q, model, shared);
          if (q.id === 'lambda-timeout' && model === HAIKU) canonical = r.answer;
          out.push(r);
          log(name, q, r);
        } catch (err) {
          console.log(`${name} ${q.id}: ERROR ${String(err)}`);
          out.push(errorResult(q.id, name, err));
        }
      }
    }
  } else {
    const all = only ? [...base, ...extra] : base;
    const variants = all.filter(([n]) => !only || only.includes(n));
    for (const [name, fn] of variants) {
      let firstAnswer = '';
      for (const q0 of QUESTIONS) {
        const q = q0.id === 'followup-price' ? { ...q0, history: [{ q: LAMBDA_Q, a: firstAnswer }] } : q0;
        try {
          const r = await fn(q);
          if (q.id === 'lambda-timeout') firstAnswer = r.answer;
          out.push(r);
          log(name, q, r);
        } catch (err) {
          console.log(`${name} ${q.id}: ERROR ${String(err)}`);
          out.push(errorResult(q.id, name, err));
        }
      }
    }
  }
  if (process.argv[2]) writeFileSync(process.argv[2], JSON.stringify(out, null, 2));
  void NO_ANSWER;
}

void main();
