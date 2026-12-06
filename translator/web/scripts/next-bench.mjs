// One real Converse call for 「次のセッションを探す」 on a keynote-like transcript (needs AWS credentials; billed, not part of the build).
// Usage: node scripts/next-bench.mjs <transcript.txt> [modelId] [LA ISO time to search from]
import { rolldown } from 'rolldown';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { BedrockRuntimeClient, ConverseCommand } from '@aws-sdk/client-bedrock-runtime';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(process.env.RECO_TMP ?? tmpdir(), 'nextb-'));
const b = await rolldown({ input: join(root, 'src/lib/nextSessions.ts'), platform: 'node', logLevel: 'silent' });
await b.write({ file: join(dir, 'n.mjs'), format: 'esm', codeSplitting: false });
const N = await import(pathToFileURL(join(dir, 'n.mjs')).href);
const events = JSON.parse(readFileSync(join(root, 'src/data/events.json'), 'utf8')).events;
const [file, model = 'us.amazon.nova-2-lite-v1:0', fromIso = '2026-12-02T10:00:00-08:00'] = process.argv.slice(2);
const lines = readFileSync(file, 'utf8').split('\n').map((en, i) => ({ at: i, en, ja: '' }));
const ex = N.captionExcerpt(lines);
const pool = N.buildPool({ events, plans: new Map(), from: +new Date(fromIso), text: ex.text });
const c = new BedrockRuntimeClient({ region: process.env.AWS_REGION ?? 'us-west-2' });
const t0 = Date.now();
const res = await c.send(new ConverseCommand(N.nextRequest(ex, pool.cands, model, 'Data & AI Keynote')));
const tool = res.output.message.content.find((x) => x.toolUse)?.toolUse;
const v = N.validateNext(N.parseNext(tool.input), ex, pool.cands);
console.log(`model ${model} ${Date.now() - t0} ms, tokens in ${res.usage.inputTokens} out ${res.usage.outputTokens}, excerpt ${ex.chars} chars, cands ${pool.cands.length}`);
console.log('topics:', v.topics.join(' / '));
for (const p of v.picks) console.log(`- ${N.whenText(p.cand.event)} ${p.cand.event.code} [${N.formatOf(p.cand)}] ${p.cand.event.title}\n    ${p.reason}\n    根拠: ${p.evidence ?? '(なし)'}`);
console.log('dropped:', JSON.stringify(v.dropped));
