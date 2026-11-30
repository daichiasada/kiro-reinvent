// Live model comparison (NOT part of the build). Usage: AWS_REGION=us-west-2 node scripts/ai-compare.mjs [out.json]
// Runs the production prompts of src/lib/timeline/aiFacts.ts on ai-fixtures.mjs with two Bedrock models, then prints
// the validator warnings, output size and an estimated cost.
import { rolldown } from 'rolldown';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { BedrockRuntimeClient, ConverseCommand } from '@aws-sdk/client-bedrock-runtime';
import { FIXTURES, inputOf } from './ai-fixtures.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(tmpdir(), 'ai-compare-'));
const lib = join(root, 'src/lib');
writeFileSync(join(dir, 'entry.ts'), [`export * from '${lib}/timeline/aiFacts.ts';`, `export * from '${lib}/timeline/build.ts';`].join('\n'));
const b = await rolldown({ input: join(dir, 'entry.ts'), platform: 'node', logLevel: 'silent' });
await b.write({ file: join(dir, 'a.mjs'), format: 'esm', codeSplitting: false });
const T = await import(pathToFileURL(join(dir, 'a.mjs')).href);

// USD per 1M tokens (us-west-2 on-demand list prices, checked 2026-11).
const MODELS = [
  { id: 'us.amazon.nova-2-lite-v1:0', name: 'Nova 2 Lite', inUsd: 0.33, outUsd: 2.75 },
  { id: 'us.anthropic.claude-haiku-4-5-20251001-v1:0', name: 'Claude Haiku 4.5', inUsd: 1.0, outUsd: 5.0 },
];
const client = new BedrockRuntimeClient({ region: process.env.AWS_REGION ?? 'us-west-2' });
const results = [];
for (const f of FIXTURES) {
  const items = T.buildTimeline({ ...inputOf(T, f), titlesJa: undefined });
  const facts = T.buildFacts(items, f.days);
  for (const m of MODELS) {
    const t0 = Date.now();
    const res = await client.send(new ConverseCommand({
      modelId: m.id,
      system: [{ text: T.REPORT_SYSTEM_PROMPT }],
      messages: [{ role: 'user', content: [{ text: T.reportUserMessage(facts, 're:Invent 2026 出張報告') }] }],
      inferenceConfig: { maxTokens: 4000, temperature: 0.2 },
    }));
    const md = res.output.message.content.map((c) => c.text ?? '').join('');
    const u = res.usage;
    const cost = (u.inputTokens * m.inUsd + u.outputTokens * m.outUsd) / 1e6;
    const warnings = T.validateDraft(md, facts.text, facts.days);
    const desu = (md.match(/(です|ます|ました|でした)[。\n]/g) ?? []).length;
    results.push({ fixture: f.name, model: m.name, ms: Date.now() - t0, inTok: u.inputTokens, outTok: u.outputTokens, usd: +cost.toFixed(5), warnings, desuMasu: desu, chars: md.length, md });
    console.log(`\n===== ${f.name} / ${m.name}: ${Date.now() - t0} ms, in ${u.inputTokens} out ${u.outputTokens}, $${cost.toFixed(4)}, です・ます ${desu}, warnings ${JSON.stringify(warnings.map((w) => w.kind + ':' + w.text))}\n${md}`);
  }
}
if (process.argv[2]) writeFileSync(process.argv[2], JSON.stringify(results, null, 1));
