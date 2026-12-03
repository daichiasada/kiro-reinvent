// Compare models on the same inputs with the same prompt as the Lambda.
// Run: cd infra && AWS_REGION=us-west-2 node scripts/run.mjs scripts/bench-models.ts
// Env: BENCH_MODELS="name=id,name=id" (default nova, ergo, haiku), BENCH_RUNS (default 2), BENCH_MAX_TOKENS (default: per-model budget from lambda/model.ts),
//      BENCH_TIMEOUT_MS (default 60000, the Lambda uses 25000),
//      BENCH_OUT (default ../qa/bench-models-results.json).
import { writeFileSync } from 'node:fs';
import { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime';
import { DEFAULT_INPUT, validateInput, validatePlan, type PickerInput } from '../../web/src/core';
import { MAX_OUTPUT_TOKENS, callModel, candidatesFor, embedQuery, embedText, mapShortIds } from '../lambda/engine';
import { modelProfile } from '../lambda/model';

const client = new BedrockRuntimeClient({ region: 'us-west-2', maxAttempts: 2 });
const DEFAULT_MODELS = 'nova=us.amazon.nova-2-lite-v1:0,ergo=us.amazon.ergo-1.0,haiku=us.anthropic.claude-haiku-4-5-20251001-v1:0';
const MODELS = (process.env.BENCH_MODELS ?? DEFAULT_MODELS).split(',').map((p) => {
  const [name, ...rest] = p.split('=');
  return { name: name.trim(), id: rest.join('=').trim() };
});
const RUNS = Number(process.env.BENCH_RUNS ?? 2);
// Unset: each model's budget from lambda/model.ts (what the Lambda uses).
const MAX_TOKENS = process.env.BENCH_MAX_TOKENS ? Number(process.env.BENCH_MAX_TOKENS) : undefined;
const TIMEOUT_MS = Number(process.env.BENCH_TIMEOUT_MS ?? 60000);
const OUT = process.env.BENCH_OUT ?? '../qa/bench-models-results.json';
// USD per 1M tokens (in, out), us-west-2 standard tier, US geo profiles. Update when prices change.
const PRICES: Record<string, [number, number]> = {
  'us.amazon.nova-2-lite-v1:0': [0.33, 2.75],
  'us.amazon.ergo-1.0': [1.1, 3.3],
  'us.anthropic.claude-haiku-4-5-20251001-v1:0': [1.1, 5.5],
};
const usd = (id: string, i: number, o: number) => ((PRICES[id]?.[0] ?? 0) * i + (PRICES[id]?.[1] ?? 0) * o) / 1e6;
const JA = /[\u3040-\u30ff\u4e00-\u9fff]/;

const D = DEFAULT_INPUT;
const raws: Partial<PickerInput>[] = [
  { ...D, tracks: ['SEC'], keywords: 'IAM, ゼロトラスト', goal: ['basics'], englishAnxiety: true },
  { ...D, tracks: ['AIM'], keywords: 'Bedrock, エージェント, RAG', goal: ['latest'], days: ['2026-12-01', '2026-12-02'], perDay: 4 },
  { ...D, tracks: ['CMP', 'STG'], keywords: 'コスト最適化 サーバーレス', formats: ['workshop', 'builders', 'chalk-talk'], venues: ['venetian'], avoid: 'sponsored', perDay: 3 },
  { ...D, tracks: ['ANT', 'DAT'], keywords: 'Athena, Redshift, Iceberg', goal: ['latest'], perDay: 4 },
  { ...D, tracks: ['AIM', 'COP', 'IND'], keywords: 'チームの生成AI活用, コスト, 事例', goal: ['latest'], formats: ['breakout', 'chalk-talk'], perDay: 3, days: ['2026-12-01', '2026-12-02'] },
];

interface Row { model: string; input: number; run: number; ok: boolean; error?: string; stopReason?: string; ms: number; inTok: number; outTok: number; requested: number; picks: number; kept: number; ai: number; rule: number; reasons: number; reasonsJa: number; reasonsLe60: number; usd: number }
const rows: Row[] = [];
for (let ix = 0; ix < raws.length; ix++) {
  const v = validateInput(raws[ix]);
  if (!v.ok || !v.value) throw new Error(v.errors.join(','));
  const input = v.value;
  const q = await embedQuery(client, embedText(input));
  const cands = candidatesFor(input, q.vec);
  console.error(`input ${ix + 1}/${raws.length}: ${input.tracks} (cands ${cands.length})`);
  for (const { name, id } of MODELS) {
    for (let run = 0; run < RUNS; run++) {
      const base = { model: name, input: ix + 1, run: run + 1, requested: input.perDay * input.days.length };
      const t0 = Date.now();
      try {
        const r = await callModel(client, id, input, cands, TIMEOUT_MS, MAX_TOKENS ?? modelProfile(id).maxOutputTokens ?? MAX_OUTPUT_TOKENS);
        const vp = validatePlan(mapShortIds(r.raw, cands), cands, input, true);
        const items = vp.days.flatMap((d) => d.items);
        const ai = items.filter((i) => i.source === 'ai');
        rows.push({ ...base, ok: true, stopReason: r.stopReason, ms: r.ms, inTok: r.inputTokens, outTok: r.outputTokens, picks: (r.raw as { picks?: unknown[] })?.picks?.length ?? 0, kept: items.length, ai: ai.length, rule: items.length - ai.length, reasons: ai.length, reasonsJa: ai.filter((i) => JA.test(i.reason)).length, reasonsLe60: ai.filter((i) => [...i.reason].length <= 60).length, usd: usd(id, r.inputTokens, r.outputTokens) });
      } catch (e) {
        const msg = (e as Error).message;
        const m = /out (\d+)/.exec(msg);
        rows.push({ ...base, ok: false, error: msg.slice(0, 120), stopReason: /stopReason (\w+)/.exec(msg)?.[1], ms: Date.now() - t0, inTok: 0, outTok: Number(m?.[1] ?? 0), picks: 0, kept: 0, ai: 0, rule: 0, reasons: 0, reasonsJa: 0, reasonsLe60: 0, usd: 0 });
      }
    }
  }
}

const avg = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
const summary = MODELS.map(({ name, id }) => {
  const r = rows.filter((x) => x.model === name);
  const okr = r.filter((x) => x.ok);
  const kept = sum(r.map((x) => x.kept));
  const lat = okr.map((x) => x.ms).toSorted((a, b) => a - b);
  return {
    model: name, id, calls: r.length, valid: okr.length,
    truncated: r.filter((x) => x.stopReason === 'max_tokens').length,
    picksVsRequested: `${sum(r.map((x) => x.picks))}/${sum(r.map((x) => x.requested))}`,
    kept, ruleFilled: sum(r.map((x) => x.rule)), ruleRate: kept ? sum(r.map((x) => x.rule)) / kept : 0,
    reasonJaRate: sum(r.map((x) => x.reasons)) ? sum(r.map((x) => x.reasonsJa)) / sum(r.map((x) => x.reasons)) : 0,
    reasonLe60Rate: sum(r.map((x) => x.reasons)) ? sum(r.map((x) => x.reasonsLe60)) / sum(r.map((x) => x.reasons)) : 0,
    within25s: okr.filter((x) => x.ms <= 25000).length,
    avgMs: Math.round(avg(okr.map((x) => x.ms))), p95Ms: lat[Math.min(lat.length - 1, Math.floor(lat.length * 0.95))] ?? 0,
    avgIn: Math.round(avg(okr.map((x) => x.inTok))), avgOut: Math.round(avg(okr.map((x) => x.outTok))), maxOut: Math.max(0, ...r.map((x) => x.outTok)),
    avgUsd: avg(okr.map((x) => x.usd)),
  };
});
const pct = (x: number) => `${(x * 100).toFixed(0)}%`;
console.log(`maxTokens=${MAX_TOKENS ?? 'per model'}, timeoutMs=${TIMEOUT_MS}, runs=${RUNS}, inputs=${raws.length}\n`);
console.log('| model | valid | <=25s | truncated | picks/requested | rule-filled | reason JA | reason <=60 | avg ms | p95 ms | avg in | avg out | max out | USD/req |');
console.log('|---|---|---|---|---|---|---|---|---|---|---|---|---|---|');
for (const s of summary) console.log(`| ${s.model} | ${s.valid}/${s.calls} | ${s.within25s} | ${s.truncated} | ${s.picksVsRequested} | ${s.ruleFilled}/${s.kept} (${pct(s.ruleRate)}) | ${pct(s.reasonJaRate)} | ${pct(s.reasonLe60Rate)} | ${s.avgMs} | ${s.p95Ms} | ${s.avgIn} | ${s.avgOut} | ${s.maxOut} | ${s.avgUsd.toFixed(5)} |`);
for (const r of rows.filter((x) => !x.ok)) console.log(`ERROR ${r.model} input${r.input} run${r.run}: ${r.error}`);
writeFileSync(OUT, JSON.stringify({ date: new Date().toISOString().slice(0, 10), maxTokens: MAX_TOKENS ?? Object.fromEntries(MODELS.map((m) => [m.name, modelProfile(m.id).maxOutputTokens ?? MAX_OUTPUT_TOKENS])), timeoutMs: TIMEOUT_MS, runs: RUNS, prices: PRICES, summary, rows }, null, 1) + '\n');
