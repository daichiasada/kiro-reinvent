import { type AppEvent, dayOf, endMs, startMs } from './events';
import { laTime } from './eventsParse';
import {
  type DayPlan, type Prefs, type ScoreInput, type Scored, type Slot, KIND_LABEL, ROLES, baseCode, compatible, fixedEvents, hashText,
  hop, interestText, overlaps, reasonText, topCandidates, venueShort,
} from './reco';
import { TRACKS, recoMeta } from './recoMeta';

/**
 * Bedrock day plan (pure part: no network, no IndexedDB, so web/scripts/reco-check.mjs can run it in Node).
 * On-device scoring narrows the day to the top CANDIDATES sessions; only those, the profile and the titles of
 * planned/attended/skipped catalog events are sent. The model answers through a forced tool call and every
 * hard rule is re-checked here before anything is shown. Design: RECOMMEND_SOURCES.md.
 */
export const CANDIDATES = 30;
export const HISTORY_CAP = 20;
export const PROMPT_VERSION = 'plan-v1';
export const PLAN_TOOL = 'day_plan';
export const REASON_MAX = 60;
export const SUMMARY_MAX = 160;
const MAX_PICKS = 8;

/** What leaves the device for the AI plan (shown next to the switch and once as a notice). */
export const AI_DISCLOSURE =
  'Bedrock (Nova 2 Lite) に送る内容: 役割・選んだトラック・入力したキーワード・レベル/形式/会場の希望、この日の候補 30 件のタイトル・コード・時間・会場、参加予定と見送ったセッションのタイトル (自分で追加した予定は時間と会場だけ)。メモの内容とメモ由来の語は送りません。';

export function modelLabel(id: string): string {
  if (/nova-2-lite/.test(id)) return 'Nova 2 Lite';
  if (/claude-haiku-4-5/.test(id)) return 'Claude Haiku 4.5';
  return id;
}

const MAX_ALTS = 2;

export interface PlanInput {
  day: string;
  prefs: Prefs;
  /** Best first; the short id sent to the model is `c${index}`. */
  cands: Scored[];
  /** The user's planned/attended events of this day. */
  fixed: AppEvent[];
  history: { planned: string[]; skipped: string[] };
  /**
   * Event ids of this day the user already decided on (参加予定/参加済み/見送り). A cached AI pick in this list is
   * left out without counting as dropped: the user acted on it, the model did not break a rule.
   */
  decided: string[];
}

export function buildPlanInput(inp: ScoreInput, day: string, n = CANDIDATES): PlanInput {
  const byId = new Map(inp.events.map((e) => [e.id, e]));
  const planned: AppEvent[] = [];
  const skipped: AppEvent[] = [];
  const decided: string[] = [];
  for (const p of inp.plans.values()) {
    const e = byId.get(p.eventId);
    if (!e) continue;
    if (dayOf(e) === day) decided.push(p.eventId);
    // User-added events can hold private titles: only bundled catalog/agenda titles are ever sent.
    if (e.source === 'user') continue;
    (p.status === 'skipped' ? skipped : planned).push(e);
  }
  const titles = (l: AppEvent[]) => l.sort((a, b) => startMs(a) - startMs(b)).slice(0, HISTORY_CAP).map((e) => e.title);
  return {
    day,
    prefs: inp.prefs,
    cands: topCandidates(inp, day, n),
    fixed: fixedEvents(inp.events, inp.plans).filter((e) => dayOf(e) === day).sort((a, b) => startMs(a) - startMs(b)),
    history: { planned: titles(planned), skipped: titles(skipped) },
    decided: decided.sort(),
  };
}

// ---------- request ----------
const SYSTEM = `あなたは AWS re:Invent 2026 の参加者の 1 日の予定を組むアシスタントです。候補リストの中からだけ選び、必ず ${PLAN_TOOL} ツールで答えます。
ルール:
- picks は候補 ID (c0 など) で最大 ${MAX_PICKS} 件、時刻順。picks どうし、および「この日の予定」と時間が重ならないこと。
- 会場が違う 2 件を続けるときは、前の終了から次の開始まで 30 分以上あけること (同じ会場なら続けてよい。Wynn と Encore は同じ会場扱い)。
- 同じセッションコードの候補は 1 つだけ。
- 時間が重なる候補で迷ったら、1 つを picks に、残りをその pick の alts に入れる。picks に入れる前に「前の pick の終了時刻 ≦ 次の pick の開始時刻」を確かめる。
- reason は ${REASON_MAX} 文字以内の日本語 1 文。根拠にしてよいのはタイトル、トラック、形式、レベル、時間、会場と、利用者の関心・参加予定・見送りの履歴だけ。セッションの内容、登壇者、効果を推測して書かない。「〜のようです」など断定を避ける。
- alts は各 pick と時間が重なる別の候補を 0〜${MAX_ALTS} 件 (picks に入れた候補は使わない)。reason の決まりは picks と同じ。
- summary はこの日の流れを ${SUMMARY_MAX} 文字以内の日本語で。候補にないセッションや事実を書かない。
- 候補は端末内の評価が高い順に並んでいます。`;

const TOOL_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string', description: `この日の流れ (日本語、${SUMMARY_MAX} 文字以内)` },
    picks: {
      type: 'array',
      description: '時刻順のおすすめ',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '候補 ID (例: c3)' },
          reason: { type: 'string', description: `理由 (日本語、${REASON_MAX} 文字以内)` },
          alts: {
            type: 'array',
            description: 'この pick と時間が重なる代わりの候補',
            items: { type: 'object', properties: { id: { type: 'string' }, reason: { type: 'string' } }, required: ['id', 'reason'] },
          },
        },
        required: ['id', 'reason', 'alts'],
      },
    },
  },
  required: ['summary', 'picks'],
};

const line = (e: AppEvent) => `${laTime(startMs(e))}-${laTime(endMs(e))} | ${venueShort(e.venueId)}`;

/** The user message: everything that leaves the device for the plan (also what the disclosure lists). */
export function planPrompt(pi: PlanInput): string {
  const p = pi.prefs;
  const roles = ROLES.filter((r) => p.roles.includes(r.id)).map((r) => r.label);
  const tracks = p.tracks.map((t) => TRACKS[t]?.ja).filter(Boolean);
  const profile = [
    `役割: ${roles.join('、') || '(未選択)'}`,
    `トラック: ${tracks.join('、') || '(未選択)'}`,
    `関心: ${interestText(p) || '(未設定)'}`,
    `レベル: ${p.levelMin}〜${p.levelMax}`,
    `形式: ${p.types.length ? p.types.map((k) => KIND_LABEL[k]).join('、') : 'すべて'}`,
    ...(p.venue ? [`会場の希望: ${venueShort(p.venue)}`] : []),
    ...(p.lowerSponsored ? ['スポンサーセッションは優先しない'] : []),
  ];
  const fixed = pi.fixed.map((e) => `- ${line(e)} | ${e.source === 'user' ? '(自分で追加した予定)' : e.title}`);
  const cands = pi.cands.map((s, i) => {
    const e = s.event;
    const m = recoMeta(e.code);
    return `c${i} | ${line(e)} | ${e.code ?? '-'} | ${m.track.ja} | ${e.label ?? (s.kind ? KIND_LABEL[s.kind] : '')} | ${m.level ? `L${m.level}` : '-'}${s.sponsored ? ' | スポンサー' : ''} | ${e.title}`;
  });
  const list = (l: string[]) => (l.length ? l.map((t) => `- ${t}`).join('\n') : '(なし)');
  return [
    `日付: ${pi.day} (時刻はラスベガス時間)`,
    `利用者の関心:\n${profile.join('\n')}`,
    `参加予定・参加済みの題名:\n${list(pi.history.planned)}`,
    `見送った題名:\n${list(pi.history.skipped)}`,
    `この日の予定 (重ねないこと):\n${fixed.join('\n') || '(なし)'}`,
    `候補 (ID | 時間 | 会場 | コード | トラック | 形式 | レベル | タイトル):\n${cands.join('\n')}`,
  ].join('\n\n');
}

/** Converse input (plain object; recoAi.ts wraps it in ConverseCommand). */
export function planRequest(pi: PlanInput, modelId: string) {
  return {
    modelId,
    system: [{ text: SYSTEM }],
    messages: [{ role: 'user' as const, content: [{ text: planPrompt(pi) }] }],
    toolConfig: {
      tools: [{ toolSpec: { name: PLAN_TOOL, description: '1 日のおすすめプランを返す', inputSchema: { json: TOOL_SCHEMA } } }],
      toolChoice: { tool: { name: PLAN_TOOL } },
    },
    inferenceConfig: { maxTokens: 2000, temperature: 0.2 },
  };
}

// ---------- model output ----------
export interface RawPick {
  /** Event id (mapped from the short candidate id). */
  id: string;
  reason: string;
  alts: { id: string; reason: string; src?: Source }[];
  /** 'rule' when the user swapped in a rule-based alternative (default 'ai'). */
  src?: Source;
}
export interface RawPlan {
  summary: string;
  picks: RawPick[];
  /** Short ids the model returned that were not in the candidate list. */
  unknown: string[];
}

const clean = (v: unknown, max: number) => {
  const t = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '';
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};
/** Some models return nested arrays as JSON strings. */
const arr = (v: unknown): unknown[] => {
  if (typeof v === 'string') {
    try { v = JSON.parse(v); } catch { return []; }
  }
  return Array.isArray(v) ? v : [];
};

/** Maps the tool input (short ids) to event ids. Structure only: rule checks are in validatePlan. */
export function parsePlan(toolInput: unknown, pi: PlanInput): RawPlan {
  const o = (typeof toolInput === 'string' ? JSON.parse(toolInput) : toolInput) as Record<string, unknown> | null;
  if (!o || typeof o !== 'object') throw new Error('AI の応答を解釈できませんでした');
  const unknown: string[] = [];
  const idOf = (v: unknown): string | undefined => {
    const m = /^c(\d+)$/.exec(String(v ?? '').trim());
    const sc = m ? pi.cands[Number(m[1])] : undefined;
    if (!sc) unknown.push(String(v));
    return sc?.event.id;
  };
  const picks: RawPick[] = [];
  for (const p of arr(o.picks).slice(0, 20)) {
    const x = (p ?? {}) as Record<string, unknown>;
    const id = idOf(x.id);
    if (!id) continue;
    const alts = arr(x.alts).slice(0, 5).flatMap((a) => {
      const y = (a ?? {}) as Record<string, unknown>;
      const aid = idOf(y.id);
      return aid ? [{ id: aid, reason: clean(y.reason, REASON_MAX) }] : [];
    });
    picks.push({ id, reason: clean(x.reason, REASON_MAX), alts });
  }
  return { summary: clean(o.summary, SUMMARY_MAX), picks, unknown };
}

// ---------- validation ----------
export type Source = 'ai' | 'rule';
export interface ShownAlt {
  sc: Scored;
  source: Source;
  reason: string;
}
export interface ShownPick extends ShownAlt {
  alts: ShownAlt[];
  from?: Slot['from'];
}
export type DropWhy = 'unknown' | 'duplicate' | 'plan-conflict' | 'overlap' | 'hop';
export interface ValidPlan {
  summary: string;
  picks: ShownPick[];
  /** Picks that came from the model and survived the checks. */
  aiCount: number;
  /** Model mistakes only: ids outside the list it was given, duplicates, overlaps, unreachable hops, plan conflicts. */
  dropped: { id: string; why: DropWhy }[];
  /** AI picks the user already decided on (参加する/見送る): used up, not a mistake. */
  used: number;
  /**
   * AI picks that were valid candidates when the plan was made but are no longer in the current candidate list
   * (re-scoring after 参加する moved them past the top CANDIDATES, or they were planned on another day). Not a mistake.
   */
  stale: string[];
}

/**
 * How the shown AI plan stands: 'ok' = at least one AI pick is shown; 'used-up' = no AI pick is left because of
 * device-side changes (the user decided on them, or they left the candidate list), which is neither a failure nor a
 * reason to call Bedrock again; 'invalid' = nothing the model returned could be shown (a real failure).
 */
export type PlanState = 'ok' | 'used-up' | 'invalid';
export function planState(v: ValidPlan): PlanState {
  if (v.aiCount > 0) return 'ok';
  return v.used > 0 || v.stale.length > 0 ? 'used-up' : 'invalid';
}

export const ruleReason = (sc: Scored) => sc.reasons.slice(0, 2).map(reasonText).filter(Boolean).join('・');

/**
 * Enforces the hard rules on a model plan against the current state: only candidates of this day, no duplicates
 * (event or session code), nothing overlapping or unreachable from the user's plans or the other picks (hop()).
 * Time left free is refilled from the rule plan (source 'rule'). Alternatives must overlap their pick and stay
 * feasible with everything else, so a one-tap swap keeps the plan valid; a pick without a valid AI alternative gets
 * the best rule candidate instead.
 */
export function validatePlan(raw: RawPlan, pi: PlanInput, rule: DayPlan): ValidPlan {
  const byId = new Map(pi.cands.map((c) => [c.event.id, c]));
  const dropped: ValidPlan['dropped'] = raw.unknown.map((id) => ({ id, why: 'unknown' as const }));
  const picks: ShownPick[] = [];
  /** Model picks dropped only for overlapping another pick: still the model's choice, offered as alternatives below. */
  const spare: RawPick[] = [];
  const taken = (e: AppEvent) => picks.some((p) => p.sc.event.id === e.id || baseCode(p.sc.event) === baseCode(e));
  const decided = new Set(pi.decided);
  let used = 0;
  const stale: string[] = [];
  for (const p of raw.picks) {
    // Accepted picks show as fixed plans, skipped ones are replaced by the refill below.
    if (decided.has(p.id)) { used++; continue; }
    const sc = byId.get(p.id);
    // parsePlan only keeps ids that were in the candidate list sent to the model, so a missing one left the list
    // on the device side (the cache key ignores candidates). The rule refill covers its time.
    if (!sc) { stale.push(p.id); continue; }
    const others = picks.map((x) => x.sc.event);
    const why: DropWhy | null = taken(sc.event) ? 'duplicate'
      : !compatible(sc.event, pi.fixed) ? 'plan-conflict'
      : others.some((o) => overlaps(o, sc.event)) ? 'overlap'
      : !compatible(sc.event, others) ? 'hop'
      : null;
    if (why) {
      dropped.push({ id: p.id, why });
      if (why === 'overlap') spare.push(p);
      continue;
    }
    picks.push({ sc, source: p.src ?? 'ai', reason: p.reason || ruleReason(sc), alts: [] });
  }
  const aiCount = picks.filter((p) => p.source === 'ai').length;
  for (const s of rule.slots) {
    if (taken(s.pick.event)) continue;
    if (compatible(s.pick.event, [...pi.fixed, ...picks.map((x) => x.sc.event)])) picks.push({ sc: s.pick, source: 'rule', reason: ruleReason(s.pick), alts: [] });
  }
  picks.sort((a, b) => startMs(a.sc.event) - startMs(b.sc.event));

  const rawAlts = new Map(raw.picks.map((p) => [p.id, p.alts]));
  const chain = [...pi.fixed, ...picks.map((p) => p.sc.event)].sort((a, b) => startMs(a) - startMs(b));
  for (const p of picks) {
    const e = p.sc.event;
    const others = chain.filter((o) => o.id !== e.id);
    const ok = (c: AppEvent) => !taken(c) && overlaps(c, e) && compatible(c, others);
    const seen = new Set<string>();
    const fromSpare = spare.filter((x) => byId.has(x.id) && overlaps(byId.get(x.id)!.event, e)).map((x) => ({ id: x.id, reason: x.reason, src: x.src }));
    for (const a of [...(rawAlts.get(e.id) ?? []), ...fromSpare]) {
      const sc = byId.get(a.id);
      if (!sc || seen.has(baseCode(sc.event)) || !ok(sc.event) || p.alts.length >= MAX_ALTS) continue;
      seen.add(baseCode(sc.event));
      p.alts.push({ sc, source: a.src ?? 'ai', reason: a.reason || ruleReason(sc) });
    }
    if (!p.alts.length) {
      const sc = pi.cands.find((c) => ok(c.event));
      if (sc) p.alts.push({ sc, source: 'rule', reason: ruleReason(sc) });
    }
    const prev = others.filter((o) => endMs(o) <= startMs(e)).sort((a, b) => endMs(b) - endMs(a))[0];
    if (prev) {
      const h = hop(prev, e);
      p.from = { title: prev.title, gapMin: h.gapMin, change: h.change, tight: h.tight };
    }
  }
  return { summary: raw.summary, picks, aiCount, dropped, used, stale };
}

/** Swap pick `pickId` with its alternative `altId` in the stored model output (the swapped-out pick becomes an alternative). */
export function swapRaw(raw: RawPlan, pick: ShownAlt, alt: ShownAlt): RawPlan {
  const pickId = pick.sc.event.id;
  const altId = alt.sc.event.id;
  const back = { id: pickId, reason: pick.reason, src: pick.source };
  let found = false;
  const picks = raw.picks.filter((p) => p.id !== altId).map((p) => {
    if (p.id !== pickId) return p;
    found = true;
    return { id: altId, reason: alt.reason, src: alt.source, alts: [back, ...p.alts.filter((a) => a.id !== altId)] };
  });
  if (!found) picks.push({ id: altId, reason: alt.reason, src: alt.source, alts: [back] }); // the pick was a rule refill
  return { ...raw, picks };
}

/**
 * Cache key: same day, same profile, same model and prompt => same plan. Plan changes (参加する/見送る) and the
 * candidate list are deliberately not part of it: the cached plan is re-validated against the current state on every
 * render (validatePlan), so accepting a pick keeps the rest of the day stable. A new plan is made only on 作り直す
 * or when the profile changes; a plan whose AI picks are used up stays cached (planState 'used-up').
 */
export function planKey(pi: PlanInput, modelId: string): string {
  const p = pi.prefs;
  const prefs = [p.roles, p.tracks, p.keywords, p.levelMin, p.levelMax, p.types, p.venue, p.lowerSponsored, p.useMemo];
  return `${pi.day}:${hashText(JSON.stringify([PROMPT_VERSION, modelId, pi.day, interestText(p), prefs]))}`;
}
