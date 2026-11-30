// Compares models for the Bedrock day plan (src/lib/recoPlan.ts) on real calls: validity, tokens, latency.
// Usage: AWS_REGION=us-west-2 node scripts/reco-plan-bench.mjs [modelId ...]   (needs AWS creds with bedrock:InvokeModel)
// Prints one JSON line per call and a summary per model. Results are recorded in RECOMMEND_SOURCES.md.
import { rolldown } from 'rolldown';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { BedrockRuntimeClient, ConverseCommand } from '@aws-sdk/client-bedrock-runtime';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(process.env.RECO_TMP ?? tmpdir(), 'plan-'));
const b = await rolldown({ input: join(root, 'src/lib/recoPlan.ts'), platform: 'node', logLevel: 'silent' });
await b.write({ file: join(dir, 'plan.mjs'), format: 'esm' });
const P = await import(pathToFileURL(join(dir, 'plan.mjs')).href);
const rb = await rolldown({ input: join(root, 'src/lib/reco.ts'), platform: 'node', logLevel: 'silent' });
await rb.write({ file: join(dir, 'reco.mjs'), format: 'esm' });
const R = await import(pathToFileURL(join(dir, 'reco.mjs')).href);

const events = JSON.parse(readFileSync(join(root, 'src/data/events.json'), 'utf8')).events;
const models = process.argv.slice(2).length ? process.argv.slice(2) : ['us.amazon.nova-2-lite-v1:0', 'us.anthropic.claude-haiku-4-5-20251001-v1:0'];
const DAYS = ['2026-12-01', '2026-12-02', '2026-12-03'];
const prefs = { ...R.DEFAULT_PREFS, onboarded: true, roles: ['sec'], keywords: 'IAM', levelMin: 200, levelMax: 400 };
const client = new BedrockRuntimeClient({ region: process.env.AWS_REGION ?? 'us-west-2' });

// One planned session on 12/2 so the plan has to work around it.
const plans = new Map();
const seed = R.planDay({ prefs, events, plans }, '2026-12-02').slots[1]?.pick.event;
if (seed) plans.set(seed.id, { eventId: seed.id, status: 'planned' });

const rows = [];
for (const modelId of models) {
  for (const day of DAYS) {
    const inp = { prefs, events, plans };
    const pi = P.buildPlanInput(inp, day);
    const rule = R.planDay(inp, day);
    const t0 = Date.now();
    let row = { modelId, day, cands: pi.cands.length };
    try {
      const res = await client.send(new ConverseCommand(P.planRequest(pi, modelId)));
      const tool = res.output?.message?.content?.find((c) => c.toolUse)?.toolUse;
      const raw = P.parsePlan(tool?.input, pi);
      const v = P.validatePlan(raw, pi, rule);
      row = { ...row, ms: Date.now() - t0, serverMs: res.metrics?.latencyMs, in: res.usage?.inputTokens, out: res.usage?.outputTokens, stop: res.stopReason, picksType: typeof tool?.input?.picks, ...(raw.picks.length ? {} : { rawHead: JSON.stringify(tool?.input) }),
        returned: raw.picks.length + raw.unknown.length, kept: v.aiCount, dropped: v.dropped.map((d) => d.why), shown: v.picks.length,
        altsAi: v.picks.reduce((n, p) => n + p.alts.filter((a) => a.source === 'ai').length, 0), summary: v.summary.slice(0, 80), reason0: v.picks.find((p) => p.source === 'ai')?.reason };
    } catch (e) {
      row = { ...row, ms: Date.now() - t0, error: e.name + ': ' + e.message };
    }
    rows.push(row);
    console.log(JSON.stringify(row));
  }
}
for (const m of models) {
  const r = rows.filter((x) => x.modelId === m && !x.error);
  const sum = (k) => r.reduce((n, x) => n + (x[k] ?? 0), 0);
  console.log(`${m}: ok ${r.length}/${DAYS.length}, kept ${sum('kept')}/${sum('returned')} picks, avg ${Math.round(sum('ms') / (r.length || 1))} ms, avg in ${Math.round(sum('in') / (r.length || 1))} / out ${Math.round(sum('out') / (r.length || 1))} tokens`);
}
