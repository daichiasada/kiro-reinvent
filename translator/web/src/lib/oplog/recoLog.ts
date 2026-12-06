import { interestText } from '../reco';
import type { PlanInput } from '../recoPlan';
import { logOp } from './log';
import type { RecoData } from './types';

const TITLES = 5;

/** Logs one AI day-plan generation (not a swap: swapping re-stores the same plan without calling generatePlan). Never throws. */
export function logReco(pi: PlanInput, r: { ai: boolean; generatedAt: number; adopted: number; model?: string; latencyMs?: number; error?: string }) {
  try {
    const d: RecoData = {
      day: pi.day,
      generatedAt: r.generatedAt,
      interest: interestText(pi.prefs).replace(/^Interested in: /, '').slice(0, 200),
      cands: pi.cands.length,
      titles: pi.cands.slice(0, TITLES).map((c) => (c.event.titleJa ?? c.event.title).slice(0, 80)),
      ai: r.ai,
      adopted: r.adopted,
      model: r.model,
      latencyMs: r.latencyMs,
      error: r.error?.slice(0, 120),
    };
    logOp('reco', d, { at: r.generatedAt });
  } catch { /* ignore */ }
}

/** Logs one 「次のセッションを探す」 run (Issue #28). Shown in the timeline as an おすすめ item. Titles and topics only, never caption text. Never throws. */
export function logNext(r: {
  day: string; captionsAt: number; keynote?: string; topics: string[]; titles: string[]; cands: number; shown: number; ai: boolean; model?: string; latencyMs?: number; error?: string;
}) {
  try {
    const d: RecoData = {
      day: r.day,
      generatedAt: Date.now(),
      interest: r.topics.join('、').slice(0, 200),
      cands: r.cands,
      titles: r.titles.slice(0, TITLES).map((t) => t.slice(0, 80)),
      ai: r.ai,
      adopted: r.shown,
      model: r.model,
      latencyMs: r.latencyMs,
      error: r.error?.slice(0, 120),
      src: 'captions',
      captionsAt: r.captionsAt,
      keynote: r.keynote?.slice(0, 80),
    };
    logOp('reco', d);
  } catch { /* ignore */ }
}
