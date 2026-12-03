import { baseCode, compatible, dayOf, endMs, hop, reasonText, startMs } from './select';
import type { DayPlan, DropWhy, PickerInput, PlanItem, Scored, ValidPlan } from './types';

export const REASON_MAX = 80;
export const SUMMARY_MAX = 200;
const MIN_SCORE = 1.0;
const PICK_COST = 0.8;
const CHANGE_PENALTY = 0.5;

// ---------- rule-based plan ----------
/** Weighted interval scheduling over one day's candidates (score minus venue-change cost), then the best `perDay`. */
function bestChain(pool: Scored[], perDay: number): Scored[] {
  const c = pool.toSorted((a, b) => startMs(a.event) - startMs(b.event) || b.score - a.score);
  const best: number[] = [];
  const prev: number[] = [];
  for (let i = 0; i < c.length; i++) {
    let bv = 0;
    let bj = -1;
    for (let j = 0; j < i; j++) {
      if (endMs(c[j].event) > startMs(c[i].event)) continue;
      const h = hop(c[j].event, c[i].event);
      if (!h.ok) continue;
      const v = best[j] - (h.change ? CHANGE_PENALTY : 0) - (h.tight ? 0.2 : 0);
      if (v > bv) { bv = v; bj = j; }
    }
    best[i] = bv + c[i].score - PICK_COST;
    prev[i] = bj;
  }
  let top = -1;
  for (let i = 0; i < c.length; i++) if (best[i] > 0 && (top < 0 || best[i] > best[top])) top = i;
  const chain: Scored[] = [];
  for (let i = top; i >= 0; i = prev[i]) chain.unshift(c[i]);
  // Dropping items from a feasible chain keeps it feasible (gaps only grow).
  const keep = new Set(chain.toSorted((a, b) => b.score - a.score).slice(0, perDay));
  return chain.filter((s) => keep.has(s));
}

/** Rules-only plan (also the fallback when the model fails). Candidates must already be deduped by session code. */
export function buildRulePlan(cands: Scored[], input: PickerInput): DayPlan[] {
  return input.days.map((date) => {
    const day = cands.filter((s) => dayOf(s.event) === date);
    let pool = day.filter((s) => s.score >= MIN_SCORE);
    // No level selected: nothing earns the level bonus, so few sessions reach MIN_SCORE. Lift the day's candidates (order is
    // kept) so that an input with few or no preferences still gets a plan. Inputs with a level are never changed by this.
    if (!pool.length && input.experience.length === 0) pool = day.map((s) => ({ ...s, score: s.score + MIN_SCORE + PICK_COST + 0.5 }));
    const items: PlanItem[] = bestChain(pool, input.perDay).map((s) => ({ event: s.event, reason: reasonText(s) || '条件に合う', source: 'rule' as const }));
    return { date, items };
  });
}

// ---------- model output ----------
const clip = (v: unknown, max: number) => {
  const t = typeof v === 'string' ? v.replace(/\s+/g, ' ').replace(/[\u0000-\u001f\u007f]/g, '').trim() : '';
  return [...t].length > max ? `${[...t].slice(0, max - 1).join('')}…` : t;
};

/**
 * Free text from the model is shown to users, so it must look like a Japanese explanation. Text without any Japanese
 * character, or with code, JSON, markup, URLs or fragments of the system prompt, is replaced (empty string here).
 * This is what keeps an injected "write PWNED" or "put code in the summary" out of the UI.
 */
const JA = /[\u3040-\u30ff\u3400-\u9fff]/;
const SUSPECT = /[{}\[\]<>`\\]|=>|https?:|www\.|\bdef\s|\breturn\b|\bfunction\b|\bimport\b|\bpicks\b|submit_plan|system prompt|システムプロンプト|candidates|profile>/i;
export const safeText = (v: unknown, max: number) => {
  const t = clip(v, max);
  return JA.test(t) && !SUSPECT.test(t) ? t : '';
};

/**
 * Enforces every hard rule on the model's output. Accepts anything (object or JSON string): wrong types and extra
 * fields are ignored, never trusted. Picks are taken in the model's order; one is dropped when its id is not a
 * candidate, its day was not selected, its event or session code was already taken, it overlaps or cannot be reached
 * from an earlier pick, or the day is full. With `refill`, free time is filled from the rule plan (source 'rule').
 */
export function validatePlan(raw: unknown, cands: Scored[], input: PickerInput, refill = true): ValidPlan {
  let o: unknown = raw;
  if (typeof o === 'string') {
    try { o = JSON.parse(o); } catch { o = null; }
  }
  const rec = o && typeof o === 'object' && !Array.isArray(o) ? (o as Record<string, unknown>) : {};
  const rawPicks = Array.isArray(rec.picks) ? rec.picks.slice(0, 60) : [];
  const byId = new Map(cands.map((c) => [c.event.id, c]));
  const days = new Set(input.days);
  const dropped: ValidPlan['dropped'] = [];
  const drop = (id: unknown, why: DropWhy) => dropped.push({ id: String(id).slice(0, 80), why });
  const accepted: PlanItem[] = [];
  const taken = (id: string, base: string) => accepted.some((a) => a.event.id === id || baseCode(a.event) === base);
  const sameDay = (d: string) => accepted.filter((a) => dayOf(a.event) === d).map((a) => a.event);

  for (const p of rawPicks) {
    const x = p && typeof p === 'object' ? (p as Record<string, unknown>) : {};
    const sc = typeof x.id === 'string' ? byId.get(x.id) : undefined;
    if (!sc) { drop(x.id, 'unknown'); continue; }
    const e = sc.event;
    const d = dayOf(e);
    if (!days.has(d)) { drop(e.id, 'not-selected-day'); continue; }
    if (taken(e.id, baseCode(e))) { drop(e.id, 'duplicate'); continue; }
    const mates = sameDay(d);
    if (mates.some((m) => startMs(m) < endMs(e) && startMs(e) < endMs(m))) { drop(e.id, 'overlap'); continue; }
    if (!compatible(e, mates)) { drop(e.id, 'hop'); continue; }
    if (mates.length >= input.perDay) { drop(e.id, 'day-full'); continue; }
    accepted.push({ event: e, reason: safeText(x.reason, REASON_MAX) || reasonText(sc) || '条件に合う', source: 'ai' });
  }

  const plans: DayPlan[] = input.days.map((date) => ({ date, items: accepted.filter((a) => dayOf(a.event) === date) }));
  if (refill) {
    const rule = buildRulePlan(cands, input);
    for (const day of plans) {
      for (const r of rule.find((x) => x.date === day.date)?.items ?? []) {
        if (day.items.length >= input.perDay) break;
        if (day.items.some((a) => a.event.id === r.event.id || baseCode(a.event) === baseCode(r.event))) continue;
        if (accepted.some((a) => baseCode(a.event) === baseCode(r.event))) continue;
        if (compatible(r.event, day.items.map((a) => a.event))) day.items.push(r);
      }
    }
  }
  for (const day of plans) day.items.sort((a, b) => startMs(a.event) - startMs(b.event));
  return { summary: safeText(rec.summary, SUMMARY_MAX), days: plans, dropped };
}
