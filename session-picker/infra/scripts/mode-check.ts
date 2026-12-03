// ERGO mode checks, no AWS calls: cd infra && node scripts/run.mjs scripts/mode-check.ts
import { readFileSync } from 'node:fs';
import { inputHash, validateInput } from '../../web/src/core';
import { handleChat } from '../lambda/chat';
import {
  DEFAULT_REC_TIMEOUT_MS, ERGO_CHAT_TIMEOUT_MS, ERGO_NOTICE, ERGO_REC_TIMEOUT_MS, ERGO_EMBED_TIMEOUT_MS, FALLBACK_MIN_REMAINING_MS, HANDLER_BUDGET_MS, SLOT_TTL_S,
  DEFAULT_CHAT_TIMEOUT_MS, ergoWorstCaseUsd, ERGO_RULES_NOTICE, withRulesOnly, fallbackTimeoutMs, gateErgo, parseMode, type ErgoLimits, type ErgoStore,
} from '../lambda/mode';

let failed = 0;
const ok = (c: boolean, m: string) => { if (!c) { failed++; console.error('FAIL', m); } else console.log('ok  ', m); };

// ---- parseMode
const pm = (b: unknown) => parseMode(b);
ok(pm({}).ok && (pm({}) as { mode: string }).mode === 'default', 'absent mode = default');
ok((pm({ mode: 'default' }) as { mode: string }).mode === 'default', "'default'");
ok((pm({ mode: 'ergo' }) as { mode: string }).mode === 'ergo', "'ergo'");
for (const bad of ['banana', 'us.amazon.ergo-1.0', 'ERGO', 'Ergo', ' ergo', '', null, 1, true, ['ergo'], { a: 1 }]) ok(!pm({ mode: bad }).ok, `rejects ${JSON.stringify(bad)}`);
ok(pm(null).ok && pm([]).ok && pm('x').ok, 'non-object bodies are left to validateInput');
ok(pm(JSON.parse('{"__proto__":{"mode":"ergo"}}')).ok && (pm(JSON.parse('{"__proto__":{"mode":"ergo"}}')) as { mode: string }).mode === 'default', 'prototype pollution style body = default');

// ---- hash independence
const base = { goal: ['handson'], tracks: ['AIM'] };
const a = validateInput(base), b = validateInput({ ...base, mode: 'ergo' }), c = validateInput({ ...base, mode: 'default' });
ok(!!a.ok && !!b.ok && !!c.ok, 'validateInput accepts a body with mode');
ok(inputHash(a.value!) === inputHash(b.value!) && inputHash(a.value!) === inputHash(c.value!), 'inputHash ignores mode');
ok(!('mode' in (b.value as object)), 'mode is not part of the validated input');

// ---- gate with an in-memory store
const mem = () => {
  const n = new Map<string, number>(), slots = new Map<string, number>();
  const s: ErgoStore & { n: typeof n; slots: typeof slots; failBump: boolean } = {
    n, slots, failBump: false,
    async bump(pk) { if (s.failBump) throw new Error('ddb'); n.set(pk, (n.get(pk) ?? 0) + 1); return n.get(pk)!; },
    async acquire(pk, now, ttl) { if ((slots.get(pk) ?? 0) >= now) return false; slots.set(pk, now + ttl); return true; },
    async release(pk) { slots.set(pk, 0); },
  };
  return s;
};
const lim: ErgoLimits = { dailyCap: 3, maxConcurrent: 2, ip10m: 2, ipDay: 5, chatIp10m: 6, chatIpDay: 20 };
const T = 1_800_000_000;
{
  const s = mem();
  const g1 = await gateErgo(s, { ...lim, ip10m: 99, ipDay: 99 }, 'recommend', 'ipA', T);
  ok(g1.ok, 'first call allowed');
  const g2 = await gateErgo(s, { ...lim, ip10m: 99, ipDay: 99 }, 'recommend', 'ipB', T);
  ok(g2.ok, 'second concurrent call allowed (2 slots)');
  const g3 = await gateErgo(s, { ...lim, ip10m: 99, ipDay: 99 }, 'recommend', 'ipC', T);
  ok(!g3.ok && g3.reason === 'busy', 'third concurrent call is busy');
  ok([...s.n.keys()].filter((k) => k.startsWith('ecap#')).every((k) => s.n.get(k) === 2), 'busy bounce does not burn the cap');
  if (g1.ok) await g1.release();
  const g4 = await gateErgo(s, { ...lim, ip10m: 99, ipDay: 99 }, 'recommend', 'ipD', T);
  ok(g4.ok, 'slot is reusable after release');
  if (g2.ok) await g2.release();
  if (g4.ok) await g4.release();
  const g5 = await gateErgo(s, { ...lim, ip10m: 99, ipDay: 99 }, 'recommend', 'ipE', T);
  ok(!g5.ok && g5.reason === 'cap', 'cap 3 exhausted on the 4th counted call');
  ok(s.slots.get('ergo-slot#0') === 0 || (s.slots.get('ergo-slot#0') ?? 0) < T, 'slot released when the cap is exhausted');
  const g6 = await gateErgo(s, { ...lim, ip10m: 99, ipDay: 99 }, 'recommend', 'ipF', T + 86400);
  ok(g6.ok, 'cap counter is per UTC day');
}
{
  const s = mem();
  const r = [];
  for (let i = 0; i < 3; i++) { const g = await gateErgo(s, { ...lim, dailyCap: 99 }, 'recommend', 'ip1', T); r.push(g); if (g.ok) await g.release(); }
  ok(r[0].ok && r[1].ok && !r[2].ok && (r[2] as { reason: string }).reason === 'ip_limit', 'per-IP 10 min limit (2) falls back, not an error');
  const cap = [...s.n.entries()].find(([k]) => k.startsWith('ecap#'))?.[1];
  ok(cap === 2, 'IP-limited call does not count against the ERGO cap');
  const g = await gateErgo(s, { ...lim, dailyCap: 99 }, 'recommend', 'ip1', T + 700);
  ok(g.ok, 'next 10 min window allowed');
  if (g.ok) await g.release();
  const d: boolean[] = [];
  for (let i = 0; i < 5; i++) { const x = await gateErgo(s, { ...lim, dailyCap: 99 }, 'recommend', 'ip1', T + 1400 + i * 700); d.push(x.ok); if (x.ok) await x.release(); }
  ok(d.filter(Boolean).length === 2, 'per-IP daily limit (5 total) reached');
}
{
  const s = mem();
  s.failBump = true;
  const g = await gateErgo(s, lim, 'recommend', 'ip', T);
  ok(!g.ok && g.reason === 'error', 'counter error fails closed (no ERGO call)');
  const s2 = mem();
  ok(!(await gateErgo(s2, lim, 'recommend', 'ip', T, 'ergo-cap') as { ok: boolean }).ok && s2.n.size === 0, "force 'ergo-cap' simulates exhaustion without touching counters");
  // stuck slot: a crashed Lambda never released it
  s2.slots.set('ergo-slot#0', T + SLOT_TTL_S);
  s2.slots.set('ergo-slot#1', T + SLOT_TTL_S);
  const stuck = await gateErgo(s2, { ...lim, ip10m: 99, ipDay: 99 }, 'recommend', 'ip', T + 10);
  ok(!stuck.ok && stuck.reason === 'busy', 'stuck slots block while live');
  const healed = await gateErgo(s2, { ...lim, ip10m: 99, ipDay: 99 }, 'recommend', 'ip', T + SLOT_TTL_S + 1);
  ok(healed.ok, 'stuck slots self-heal after SLOT_TTL_S');
  const sc = mem();
  const gc = await gateErgo(sc, lim, 'chat', 'ip', T);
  ok(gc.ok && [...sc.n.keys()].some((k) => k.startsWith('eci10#')), 'chat uses its own per-IP counters');
}

// ---- notices
ok(ERGO_NOTICE.cap === 'ERGOモードは本日の上限に達したため、通常モードで作りました', 'cap notice');
ok(ERGO_NOTICE.busy === 'ERGOモードが混み合っているため、通常モードで作りました', 'busy notice');
ok(ERGO_NOTICE.error === 'ERGOで作れなかったため、通常モードで作りました', 'error notice');
ok(new Set(Object.values(ERGO_NOTICE)).size === 4, 'four distinct notices');

// ---- timeout arithmetic (ms). Lambda 60 s, handler budget 58 s.
ok(DEFAULT_REC_TIMEOUT_MS === 25000, 'default model timeout stays 25 s');
ok(HANDLER_BUDGET_MS <= 60000 - 2000, 'handler budget leaves 2 s of the 60 s Lambda/CloudFront limit');
const remainingAfterErgoFail = HANDLER_BUDGET_MS - ERGO_EMBED_TIMEOUT_MS - ERGO_REC_TIMEOUT_MS;
ok(remainingAfterErgoFail > FALLBACK_MIN_REMAINING_MS, `worst case embed 5 s + ERGO 40 s leaves ${remainingAfterErgoFail} ms, above ${FALLBACK_MIN_REMAINING_MS}`);
ok(fallbackTimeoutMs(remainingAfterErgoFail, DEFAULT_REC_TIMEOUT_MS) === remainingAfterErgoFail - 3000, 'fallback timeout = remaining - 3 s');
ok(fallbackTimeoutMs(40000, DEFAULT_REC_TIMEOUT_MS) === 25000, 'plenty of time: default 25 s');
ok(fallbackTimeoutMs(12000, DEFAULT_REC_TIMEOUT_MS) === null && fallbackTimeoutMs(5000, 20000) === null, 'no fallback model call when <= 12 s remain');
ok(HANDLER_BUDGET_MS - ERGO_CHAT_TIMEOUT_MS > FALLBACK_MIN_REMAINING_MS, 'chat: ERGO 40 s leaves time for the Nova fallback');
// Worst case of the server's last answer: chat = ERGO 40 s + Nova min(20, 18 - 3) s; recommend = embed 5 + ERGO 40 + Nova 10 s.
const chatWorst = ERGO_CHAT_TIMEOUT_MS + (fallbackTimeoutMs(HANDLER_BUDGET_MS - ERGO_CHAT_TIMEOUT_MS, DEFAULT_CHAT_TIMEOUT_MS) ?? 0);
const recWorst = ERGO_EMBED_TIMEOUT_MS + ERGO_REC_TIMEOUT_MS + (fallbackTimeoutMs(remainingAfterErgoFail, DEFAULT_REC_TIMEOUT_MS) ?? 0);
ok(chatWorst === 55000 && recWorst === 55000, `server worst case answers by ${chatWorst} / ${recWorst} ms, within the 58 s budget`);
// The client (web/src/api.ts) must not give up before the server's guaranteed response time, and the chain must be ordered.
const apiSrc = readFileSync(new URL('../../web/src/api.ts', import.meta.url), 'utf8');
const clientMs = (n: string) => Number(new RegExp(`${n} = ([0-9_]+)`).exec(apiSrc)?.[1].replace(/_/g, ''));
const clientChat = clientMs('ERGO_CHAT_TIMEOUT_MS');
const clientRec = clientMs('ERGO_TIMEOUT_MS');
ok(clientChat >= HANDLER_BUDGET_MS + 4000 && clientRec >= HANDLER_BUDGET_MS + 4000, `client ceilings ${clientChat} / ${clientRec} ms are >= 4 s above the ${HANDLER_BUDGET_MS} ms handler budget`);
ok(HANDLER_BUDGET_MS < 60000 && 60000 < clientChat && clientChat <= clientRec, 'chain: handler budget < Lambda/CloudFront 60 s < client chat <= client recommend');

// ---- rules-only notices
ok(ERGO_RULES_NOTICE.tried === '時間内に作れなかったため、ルールだけで作りました', 'rules-only notice (ERGO was tried)');
ok(!ERGO_RULES_NOTICE.tried.includes('通常モードで作りました') && !ERGO_RULES_NOTICE.untried.includes('通常モードで作りました'), 'rules-only notices never claim the default model made the result');
ok(withRulesOnly({ requested: true, used: false }, true).notice === undefined, 'no notice stays no notice');
{
  const w = withRulesOnly({ requested: true, used: false, notice: ERGO_NOTICE.error }, true);
  ok(w.rulesOnly === true && w.notice === ERGO_RULES_NOTICE.tried && w.requested && !w.used, 'withRulesOnly: additive flag, new wording');
  ok(withRulesOnly({ requested: true, used: false, notice: ERGO_NOTICE.cap }, false).notice === ERGO_RULES_NOTICE.untried, 'rules-only without an ERGO call');
}

// ---- cost arithmetic
const worst = ergoWorstCaseUsd();
ok(Math.abs(worst - 0.0616) < 0.0005, `worst case per call US$${worst.toFixed(4)} (8k in x 1.10 + 16k out x 3.30 per 1M)`);
const perDayYen = worst * 150 * 150;
ok(perDayYen < 3000, `150 calls/day worst case ${perDayYen.toFixed(0)} yen at 150 yen/US$ (< 3,000)`);
ok(Math.floor(3000 / 150 / worst) >= 150, `3,000 yen/day allows up to ${Math.floor(3000 / 150 / worst)} calls`);

// ---- chat with fakes
const reqBody = (mode?: string) => ({ ...(mode ? { mode } : {}), state: { input: {}, summary: '', turns: [], turnCount: 0 }, message: 'Lambda を学びたい' });
const goodRaw = { reply: 'どんな目的ですか？', ready: false, quickReplies: ['基礎'], summary: 'Lambda' };
const logs: Record<string, unknown>[] = [];
const mk = (over: Record<string, unknown>) => {
  const used: string[] = [];
  const deps = {
    bedrock: {} as never, modelId: 'nova', takeCap: async () => true, log: (o: Record<string, unknown>) => logs.push(o),
    callModel: (async (_c: unknown, id: string) => { used.push(id); if (id === 'ergo' && over.ergoFails) throw new Error('timeout'); return { raw: goodRaw, inputTokens: 1, outputTokens: 1 }; }) as never,
    ...over,
  };
  return { deps, used };
};
{
  const { deps, used } = mk({});
  const o = await handleChat(reqBody(), deps as never);
  ok(o.status === 200 && used.join() === 'nova' && !('ergo' in (o.body as object)), 'chat default path unchanged, no ergo field');
}
{
  let released = 0;
  const { deps, used } = mk({ ergo: { modelId: 'ergo', gate: async () => ({ ok: true, capUsed: 1, release: async () => { released++; } }), remainingMs: () => 40000 } });
  const o = await handleChat(reqBody('ergo'), deps as never);
  const b = o.body as { model: string; ergo: { used: boolean }; mode: string };
  ok(used.join() === 'ergo' && b.model === 'ergo' && b.ergo.used && b.mode === 'ai' && released === 1, 'chat ergo ok, slot released');
}
{
  let released = 0, capTaken = 0;
  const { deps, used } = mk({ ergoFails: true, takeCap: async () => { capTaken++; return true; }, ergo: { modelId: 'ergo', gate: async () => ({ ok: true, capUsed: 1, release: async () => { released++; } }), remainingMs: () => 17000 } });
  const o = await handleChat(reqBody('ergo'), deps as never);
  const b = o.body as { model: string; ergo: { used: boolean; notice: string }; mode: string };
  ok(used.join() === 'ergo,nova' && b.model === 'default' && !b.ergo.used && b.ergo.notice === ERGO_NOTICE.error && b.mode === 'ai' && released === 1 && capTaken === 1, 'chat ergo failure falls back to Nova with notice and counts the default cap');
}
{
  const { deps, used } = mk({ ergoFails: true, ergo: { modelId: 'ergo', gate: async () => ({ ok: true, capUsed: 1, release: async () => undefined }), remainingMs: () => 9000 } });
  const o = await handleChat(reqBody('ergo'), deps as never);
  const b = o.body as { mode: string; ergo: { notice: string } };
  ok(used.join() === 'ergo' && b.mode === 'fallback' && b.ergo.notice === ERGO_RULES_NOTICE.tried && (b.ergo as { rulesOnly?: boolean }).rulesOnly === true, 'chat: no time left, rules reply with the rules-only notice');
}
{
  const { deps, used } = mk({ ergo: { modelId: 'ergo', gate: async () => ({ ok: false, reason: 'cap' }), remainingMs: () => 58000 } });
  const o = await handleChat(reqBody('ergo'), deps as never);
  const b = o.body as { model: string; ergo: { notice: string } };
  ok(o.status === 200 && used.join() === 'nova' && b.model === 'default' && b.ergo.notice === ERGO_NOTICE.cap, 'chat cap exhausted: HTTP 200, Nova, cap notice');
}
{
  // Nova answers after the gate said no: notice unchanged, no rulesOnly flag. Nova fails too: rules-only wording.
  const { deps } = mk({ ergo: { modelId: 'ergo', gate: async () => ({ ok: false, reason: 'cap' }), remainingMs: () => 58000 } });
  const o = await handleChat({ ...reqBody('ergo') }, { ...deps, force: 'llm-fail' } as never);
  const b = o.body as { mode: string; ergo: { notice: string; rulesOnly?: boolean } };
  ok(b.mode === 'fallback' && b.ergo.notice === ERGO_RULES_NOTICE.untried && b.ergo.rulesOnly === true, 'chat: gate denied and Nova failed: rules-only notice');
}
{
  const { deps } = mk({ ergo: { modelId: 'ergo', gate: async () => ({ ok: false, reason: 'cap' }), remainingMs: () => 58000 } });
  const o = await handleChat(reqBody('ergo'), deps as never);
  const b = o.body as { ergo: { rulesOnly?: boolean } };
  ok(!('rulesOnly' in b.ergo), 'chat: a Nova answer keeps the plain notice without rulesOnly');
}

if (failed) { console.error(`${failed} check(s) failed`); process.exit(1); }
console.log('mode-check passed');
