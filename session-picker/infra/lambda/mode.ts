// ERGO mode: request parsing, per-request limits, timeouts and notices. Pure (the store is injected) so that
// scripts/mode-check.ts can test it without AWS. See PICKER_DESIGN.md "ERGO モード".

export type Mode = 'default' | 'ergo';
export type ErgoReason = 'cap' | 'busy' | 'ip_limit' | 'error';

/** Allowlist for the top-level `mode` field. Anything else, including model ids, is rejected. */
export function parseMode(raw: unknown): { ok: true; mode: Mode } | { ok: false; errors: string[] } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Object.prototype.hasOwnProperty.call(raw, 'mode')) return { ok: true, mode: 'default' };
  const m = (raw as { mode?: unknown }).mode;
  if (m === undefined || m === 'default') return { ok: true, mode: 'default' };
  if (m === 'ergo') return { ok: true, mode: 'ergo' };
  return { ok: false, errors: ["mode: 'default' または 'ergo' で指定してください"] };
}

export const ERGO_NOTICE: Record<ErgoReason, string> = {
  cap: 'ERGOモードは本日の上限に達したため、通常モードで作りました',
  busy: 'ERGOモードが混み合っているため、通常モードで作りました',
  ip_limit: 'ERGOモードのご利用回数の上限に達したため、通常モードで作りました',
  error: 'ERGOで作れなかったため、通常モードで作りました',
};

/**
 * Notice for a result that is rules-only (`mode:'fallback'`): no model made it, so "通常モードで作りました" would be wrong.
 * `ergoTried` is true when an ERGO call was made and failed (so the time ran out), false when ERGO was never called.
 */
export const ERGO_RULES_NOTICE = {
  tried: '時間内に作れなかったため、ルールだけで作りました',
  untried: 'ERGOモードを使えず、通常モードでも作れなかったため、ルールだけで作りました',
} as const;

export interface ErgoInfo {
  requested: boolean;
  used: boolean;
  capLeft?: number;
  notice?: string;
  /** Additive: true when the result is rules-only. The notice then says so instead of claiming the default model. */
  rulesOnly?: boolean;
}

/** Turns a model-fallback notice into the rules-only one when the final result has no model output. Pure. */
export function withRulesOnly(info: ErgoInfo, ergoTried: boolean): ErgoInfo {
  if (!info.notice) return info;
  return { ...info, notice: ergoTried ? ERGO_RULES_NOTICE.tried : ERGO_RULES_NOTICE.untried, rulesOnly: true };
}

// ---------- timeouts ----------
// Lambda 60 s, CloudFront origin read timeout 60 s (the maximum without a quota increase). The handler works to a
// 58 s budget. ERGO gets 40 s (benchmark: avg 21.8 s, p95 37 s). After an ERGO failure at most 40 s plus the embedding
// (<= 5 s) are spent, so >= 13 s remain; the Nova fallback runs only when > 12 s remain and gets min(default, remaining - 3 s).
// Chain: handler budget 58 s < Lambda/CloudFront 60 s < client 62 s (chat) / 65 s (recommend). The client must never give
// up before the server's last possible answer (about 55 s worst case, 58 s budget), so web/src/api.ts keeps >= 4 s margin
// over HANDLER_BUDGET_MS (checked by scripts/mode-check.ts).
export const HANDLER_BUDGET_MS = 58_000;
export const ERGO_REC_TIMEOUT_MS = 40_000;
export const ERGO_CHAT_TIMEOUT_MS = 40_000;
export const ERGO_EMBED_TIMEOUT_MS = 5_000;
export const DEFAULT_REC_TIMEOUT_MS = 25_000;
export const DEFAULT_CHAT_TIMEOUT_MS = 20_000;
export const FALLBACK_MIN_REMAINING_MS = 12_000;
export const FALLBACK_SAFETY_MS = 3_000;
/** In-flight slot lifetime: a bit above the longest ERGO call (40 s) so a crashed Lambda frees its slot by itself. */
export const SLOT_TTL_S = 70;

/** Timeout for the Nova call after a failed ERGO call, or null when there is no time left (rules-only result then). */
export function fallbackTimeoutMs(remainingMs: number, defaultTimeoutMs: number): number | null {
  if (remainingMs <= FALLBACK_MIN_REMAINING_MS) return null;
  return Math.min(defaultTimeoutMs, remainingMs - FALLBACK_SAFETY_MS);
}

// ---------- gate: per-IP ERGO limits, in-flight slots, daily cap ----------
export interface ErgoStore {
  /** Atomic counter, returns the value after the increment. */
  bump(pk: string, ttlS: number): Promise<number>;
  /** Takes slot `pk` when free or expired. Returns false when it is held. Throws on other errors. */
  acquire(pk: string, nowS: number, ttlS: number): Promise<boolean>;
  release(pk: string): Promise<void>;
}
export interface ErgoLimits {
  dailyCap: number;
  maxConcurrent: number;
  /** Recommendation requests per IP. */
  ip10m: number;
  ipDay: number;
  /** Chat turns per IP (a chat is many calls, each far cheaper than a recommendation). */
  chatIp10m: number;
  chatIpDay: number;
}
export type Gate = { ok: true; capUsed: number; release: () => Promise<void> } | { ok: false; reason: ErgoReason };

const day = (nowS: number) => new Date(nowS * 1000).toISOString().slice(0, 10);

/**
 * Order: per-IP ERGO counters -> in-flight slot -> daily cap counter (`ecap#<utcDay>`). The cap is counted BEFORE the
 * model call. Any store error fails closed: the caller falls back to the default model and never calls ERGO.
 * The slot is taken before the cap so a busy bounce does not burn cap; it is released when the cap is exhausted.
 */
export async function gateErgo(store: ErgoStore, lim: ErgoLimits, kind: 'recommend' | 'chat', ipKey: string, nowS: number, force?: string): Promise<Gate> {
  if (force === 'ergo-cap') return { ok: false, reason: 'cap' };
  if (force) return { ok: false, reason: 'error' };
  const p = kind === 'chat' ? 'ec' : 'e';
  const [l10, lDay] = kind === 'chat' ? [lim.chatIp10m, lim.chatIpDay] : [lim.ip10m, lim.ipDay];
  let slot: string | null = null;
  try {
    const n10 = await store.bump(`${p}i10#${ipKey}#${Math.floor(nowS / 600)}`, 900);
    const nDay = n10 > l10 ? 0 : await store.bump(`${p}id#${ipKey}#${day(nowS)}`, 2 * 86400);
    if (n10 > l10 || nDay > lDay) return { ok: false, reason: 'ip_limit' };
    for (let i = 0; i < lim.maxConcurrent && !slot; i++) if (await store.acquire(`ergo-slot#${i}`, nowS, SLOT_TTL_S)) slot = `ergo-slot#${i}`;
    if (!slot) return { ok: false, reason: 'busy' };
    const used = await store.bump(`ecap#${day(nowS)}`, 3 * 86400);
    if (used > lim.dailyCap) {
      await store.release(slot).catch(() => undefined);
      return { ok: false, reason: 'cap' };
    }
    const held = slot;
    return { ok: true, capUsed: used, release: () => store.release(held).catch(() => undefined) };
  } catch {
    if (slot) await store.release(slot).catch(() => undefined);
    return { ok: false, reason: 'error' };
  }
}

/** Per-call worst-case cost estimate, US$ (see PICKER_DESIGN.md). Used by the check script. */
export const ERGO_PRICE_USD_PER_M = { in: 1.1, out: 3.3 };
export const ERGO_WORST_CASE = { inputTokens: 8000, outputTokens: 16000 };
export const ergoWorstCaseUsd = () => (ERGO_WORST_CASE.inputTokens * ERGO_PRICE_USD_PER_M.in + ERGO_WORST_CASE.outputTokens * ERGO_PRICE_USD_PER_M.out) / 1e6;
