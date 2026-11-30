// Compare Nova 2 Lite and Claude Haiku 4.5 on three sample inputs (same prompt as the Lambda). Run: npx tsx scripts/bench-models.ts
import { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime';
import { DEFAULT_INPUT, validateInput, type PickerInput } from '../../web/src/core';
import { callModel, candidatesFor, embedQuery, embedText, mapShortIds } from '../lambda/engine';
import { validatePlan } from '../../web/src/core';

const client = new BedrockRuntimeClient({ region: 'us-west-2' });
const MODELS = { nova: 'us.amazon.nova-2-lite-v1:0', haiku: 'us.anthropic.claude-haiku-4-5-20251001-v1:0' };
const raws: Partial<PickerInput>[] = [
  { ...DEFAULT_INPUT, tracks: ['SEC'], keywords: 'IAM, ゼロトラスト', goal: 'basics', englishAnxiety: true },
  { ...DEFAULT_INPUT, tracks: ['AIM'], keywords: 'Bedrock, エージェント, RAG', goal: 'latest', days: ['2026-12-01', '2026-12-02'], perDay: 4 },
  { ...DEFAULT_INPUT, tracks: ['CMP', 'STG'], keywords: 'コスト最適化 サーバーレス', formats: ['workshop', 'builders', 'chalk-talk'], venues: ['venetian'], avoid: 'sponsored', perDay: 3 },
];
for (const raw of raws) {
  const v = validateInput(raw);
  if (!v.ok || !v.value) throw new Error(v.errors.join(','));
  const input = v.value;
  const q = await embedQuery(client, embedText(input));
  const cands = candidatesFor(input, q.vec);
  console.log(`\n=== ${input.keywords} / ${input.tracks} (cands ${cands.length}, embed tokens ${q.tokens})`);
  for (const [name, id] of Object.entries(MODELS)) {
    try {
      const r = await callModel(client, id, input, cands, 60000);
      const mapped = mapShortIds(r.raw, cands);
      const vp = validatePlan(mapped, cands, input, false);
      const picks = (r.raw as { picks?: unknown[] })?.picks?.length ?? 0;
      const kept = vp.days.reduce((n, d) => n + d.items.length, 0);
      console.log(`${name}: ${r.ms}ms in=${r.inputTokens} out=${r.outputTokens} picks=${picks} kept=${kept} dropped=${vp.dropped.map((d) => d.why).join(',') || '-'}`);
      console.log(`  summary: ${vp.summary}`);
      for (const d of vp.days) for (const it of d.items.slice(0, 3)) console.log(`  ${it.event.start.slice(5, 16)} ${it.event.title.slice(0, 50)} :: ${it.reason}`);
    } catch (e) {
      console.log(`${name}: ERROR ${(e as Error).message}`);
    }
  }
}
