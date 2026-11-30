// Translates every distinct event title to Japanese with Bedrock and writes src/data/titlesJa.json (keyed by event id).
// Usage: node scripts/translate-titles.mjs [--model nova|haiku] [--limit N]   (AWS creds, us-west-2). Resumable via scripts/.titles-cache.json.
import { BedrockRuntimeClient, ConverseCommand } from '@aws-sdk/client-bedrock-runtime';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const MODELS = { nova: 'us.amazon.nova-2-lite-v1:0', haiku: 'us.anthropic.claude-haiku-4-5-20251001-v1:0' };
const modelKey = arg('model', 'nova');
const modelId = MODELS[modelKey];
const limit = Number(arg('limit', '0'));
const BATCH = 40;
const CONC = 4;
const client = new BedrockRuntimeClient({ region: 'us-west-2' });

const events = JSON.parse(readFileSync(join(root, 'src/data/events.json'), 'utf8')).events;
const titles = [...new Set(events.map((e) => e.title))];
const cachePath = join(root, 'scripts/.titles-cache.json');
const cache = existsSync(cachePath) ? JSON.parse(readFileSync(cachePath, 'utf8')) : { model: modelId, map: {}, usage: { in: 0, out: 0 } };

// Terms kept as-is. Each is also asserted in the output when it appears in the source title.
export const GLOSSARY = [
  'Amazon Bedrock AgentCore', 'AgentCore', 'Amazon Bedrock', 'Bedrock', 'Amazon Q Developer', 'Amazon Q Business', 'Amazon Q', 'Kiro', 'Strands', 'MCP',
  'Amazon Nova', 'Nova', 'Amazon SageMaker', 'SageMaker', 'Trainium', 'Inferentia', 'Graviton', 'Lambda', 'Step Functions', 'EventBridge', 'Fargate', 'EKS', 'ECS',
  'Amazon S3', 'S3', 'DynamoDB', 'Aurora', 'RDS', 'Redshift', 'Athena', 'Glue', 'Iceberg', 'OpenSearch', 'Kinesis', 'MSK', 'CloudFront', 'CloudWatch', 'CloudFormation', 'CDK',
  'IAM', 'GuardDuty', 'Security Hub', 'KMS', 'VPC', 'Route 53', 'API Gateway', 'AppSync', 'Cognito', 'Amplify', 'CodeBuild', 'CodePipeline', 'Terraform', 'Kubernetes', 'Docker',
  'EC2', 'EBS', 'EFS', 'FSx', 'Outposts', 'Wavelength', 'Local Zones', 'Well-Architected', 'FinOps', 'DevOps', 'SRE', 'GenAI', 'LLM', 'RAG', 'AWS', 're:Invent',
  'Bedrock Guardrails', 'QuickSight', 'DataZone', 'Lake Formation', 'SageMaker Unified Studio', 'Snowflake', 'Datadog', 'Splunk', 'Databricks', 'NVIDIA', 'PyTorch',
];
const SYSTEM = `あなたは AWS re:Invent の技術セッション題名の翻訳者です。英語の題名を、日本の AWS エンジニア向けに自然で簡潔な日本語に訳します。
規則:
- 次の語は訳さず原文のまま残す (大文字小文字も同じ): ${GLOSSARY.join(', ')}。Chalk Talk (セッション形式) は「チョークトーク」と書く (チャルトトークは誤り)。ほかの AWS サービス名、製品名、機能名、会社名、ツール名 (例: Amazon Q、AgentCore、Lambda、Kiro) も英語のまま残す。
- 技術用語で定着しているものはカタカナにする (例: workshop はワークショップ、serverless はサーバーレス)。
- 題名にない情報を足さない。誇張しない。コロンや区切りは日本語として自然な形に。
- セッションコード、数字、略語 (L200 など) はそのまま。
- 入力は番号付きの行。出力は JSON 配列 1 つだけ (説明やコードフェンスなし)。要素は入力と同じ順・同じ個数の日本語題名の文字列。`;

async function translate(batch) {
  const user = batch.map((t, i) => `${i + 1}. ${t}`).join('\n');
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const r = await client.send(new ConverseCommand({
        modelId,
        system: [{ text: SYSTEM }],
        messages: [{ role: 'user', content: [{ text: user }] }],
        inferenceConfig: { maxTokens: 4000, temperature: 0 },
      }));
      cache.usage.in += r.usage?.inputTokens ?? 0;
      cache.usage.out += r.usage?.outputTokens ?? 0;
      const text = r.output.message.content.map((c) => c.text ?? '').join('').trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
      const arr = JSON.parse(text);
      if (!Array.isArray(arr) || arr.length !== batch.length || arr.some((x) => typeof x !== 'string' || !x.trim())) throw new Error(`bad shape (${Array.isArray(arr) ? arr.length : typeof arr} of ${batch.length})`);
      return arr.map((x) => x.trim());
    } catch (e) {
      const wait = 1000 * 2 ** attempt;
      console.log(`  retry ${attempt + 1}: ${e.name === 'Error' ? e.message : e.name}`);
      await new Promise((r) => setTimeout(r, wait));
    }
  }
  // last resort: one by one
  if (batch.length > 1) { const out = []; for (const t of batch) out.push(...(await translate([t]))); return out; }
  throw new Error(`failed: ${batch[0]}`);
}

/** Glossary terms of the source title that are missing in the translation (case-sensitive). */
export function missingTerms(src, ja) {
  const s = ` ${src} `;
  return GLOSSARY.filter((g) => new RegExp(`(?<![A-Za-z0-9])${g.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9])`).test(s) && !ja.includes(g));
}

const todo = titles.filter((t) => !cache.map[t]).slice(0, limit || undefined);
console.log(`${titles.length} distinct titles, ${todo.length} to translate with ${modelId}`);
const batches = [];
for (let i = 0; i < todo.length; i += BATCH) batches.push(todo.slice(i, i + BATCH));
let next = 0;
let done = 0;
await Promise.all(Array.from({ length: CONC }, async () => {
  while (next < batches.length) {
    const b = batches[next++];
    const ja = await translate(b);
    b.forEach((t, i) => { cache.map[t] = ja[i]; });
    done += b.length;
    writeFileSync(cachePath, JSON.stringify(cache));
    console.log(`  ${done}/${todo.length}`);
  }
}));

// second pass: batches where a glossary term got translated are redone one by one
/** Scripts other than Latin/Japanese (the model occasionally emits Hangul or Cyrillic mid-word). */
export const foreignScript = (ja) => /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af\u0400-\u04ff\u0e00-\u0e7f\u0600-\u06ff]/.test(ja);
const untranslated = (t, ja) => t.split(/\s+/).length > 3 && !/[\u3040-\u30ff\u4e00-\u9fff]/.test(ja);
const isBad = (t) => cache.map[t] && (missingTerms(t, cache.map[t]).length > 0 || foreignScript(cache.map[t]) || untranslated(t, cache.map[t]));
const bad = titles.filter(isBad);
console.log(`violations after pass 1 (glossary, foreign script, untranslated): ${bad.length}`);
for (const t of bad) {
  for (let k = 0; k < 3; k++) {
    const [ja] = await translate([t]);
    if (missingTerms(t, ja).length === 0 && !foreignScript(ja) && !untranslated(t, ja)) { cache.map[t] = ja; break; }
  }
}
writeFileSync(cachePath, JSON.stringify(cache));
if (!limit) {
  const out = {};
  for (const e of events) out[e.id] = cache.map[e.title];
  const missing = events.filter((e) => !out[e.id]).length;
  if (missing) throw new Error(`${missing} events without translation`);
  writeFileSync(join(root, 'src/data/titlesJa.json'), JSON.stringify(out));
  console.log(`wrote titlesJa.json (${Object.keys(out).length} ids), remaining violations: ${titles.filter(isBad).length}`);
}
console.log(`tokens in=${cache.usage.in} out=${cache.usage.out}`);
