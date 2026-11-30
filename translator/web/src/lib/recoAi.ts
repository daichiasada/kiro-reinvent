import { ConverseCommand } from '@aws-sdk/client-bedrock-runtime';
import { getConfig } from '../config';
import { bedrock } from './aws';
import { run } from './db';
import { logReco } from './oplog/recoLog';
import { type PlanInput, type RawPlan, PLAN_TOOL, parsePlan, planRequest } from './recoPlan';

/**
 * Network and cache side of the Bedrock day plan (pure logic in recoPlan.ts).
 * The browser calls Converse with the Cognito credentials; the authenticated role already allows the
 * cfg.modelId inference profile (BedrockExplainImage statement), so no new permission is needed.
 */

export const modelId = () => getConfig().modelId;

export interface CachedPlan {
  key: string;
  day: string;
  model: string;
  generatedAt: number;
  raw: RawPlan;
  cands: number;
  usage?: { inputTokens?: number; outputTokens?: number };
  latencyMs?: number;
}

export const CACHE_MAX = 20;

export const getCachedPlan = (key: string) => run<CachedPlan | undefined>('recoAi', 'readonly', (s) => s.get(key));

/** Stores one plan and keeps only the newest CACHE_MAX entries. */
export async function putCachedPlan(p: CachedPlan): Promise<void> {
  await run('recoAi', 'readwrite', (s) => {
    s.put(p);
    const all = s.getAll();
    all.onsuccess = () => {
      const old = (all.result as CachedPlan[]).filter((x) => x.key !== p.key).sort((a, b) => b.generatedAt - a.generatedAt).slice(CACHE_MAX - 1);
      for (const o of old) s.delete(o.key);
    };
  });
}

/** One Converse call with the plan tool forced; returns the parsed (not yet validated) output. */
export async function generatePlan(pi: PlanInput, signal?: AbortSignal): Promise<Omit<CachedPlan, 'key'>> {
  try {
    const out = await requestPlan(pi, signal);
    logReco(pi, { ai: true, generatedAt: out.generatedAt, adopted: out.raw.picks.length, model: out.model, latencyMs: out.latencyMs });
    return out;
  } catch (err) {
    // A cancelled request (the user changed the inputs) is not a generation; a failure means the rules-only plan was shown.
    if (!signal?.aborted) logReco(pi, { ai: false, generatedAt: Date.now(), adopted: 0, error: err instanceof Error ? err.message : String(err) });
    throw err;
  }
}

async function requestPlan(pi: PlanInput, signal?: AbortSignal): Promise<Omit<CachedPlan, 'key'>> {
  const id = modelId();
  const t0 = performance.now();
  const res = await bedrock().send(new ConverseCommand(planRequest(pi, id)), { abortSignal: signal });
  const tool = res.output?.message?.content?.find((c) => c.toolUse?.name === PLAN_TOOL)?.toolUse;
  if (!tool) throw new Error(`AI がプランを返しませんでした (${res.stopReason ?? 'unknown'})`);
  const raw = parsePlan(tool.input, pi);
  return {
    day: pi.day, model: id, generatedAt: Date.now(), raw, cands: pi.cands.length,
    usage: { inputTokens: res.usage?.inputTokens, outputTokens: res.usage?.outputTokens },
    latencyMs: Math.round(performance.now() - t0),
  };
}
