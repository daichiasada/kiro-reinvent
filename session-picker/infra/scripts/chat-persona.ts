// Chat persona evaluation against the real engine and real Bedrock, bypassing the IP counter (same code as the Lambda:
// handleChat for every turn, then embed, candidatesFor, callModel, mapShortIds, validatePlan, toApiDays for the recommendation).
// Run: cd infra && AWS_REGION=us-west-2 node scripts/run.mjs scripts/chat-persona.ts [out=../qa/chat-persona-results.json]
import { writeFileSync } from 'node:fs';
import { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime';
import { DEFAULT_INPUT, baseCode, validatePlan, type PickerInput } from '../../web/src/core';
import { candidatesFor, callModel, embedQuery, embedText, mapShortIds, toApiDays, type ApiDay } from '../lambda/engine';
import { handleChat } from '../lambda/chat';

const MODEL = process.env.MODEL_ID ?? 'us.amazon.nova-2-lite-v1:0';
const client = new BedrockRuntimeClient({ region: 'us-west-2', maxAttempts: 2 });
const outFile = process.argv[2] ?? '../qa/chat-persona-results.json';

interface ChatPersona {
  id: string;
  name: string;
  expect: string[];
  messages: string[];
  /** Sent after the first recommendation: the chat changes the conditions and the plan is made again. */
  adjust?: string;
}
const personas: ChatPersona[] = [
  { id: 'C1', name: 'クラウド初心者のアプリ開発者 (チャット)', expect: ['SVS', 'DVT', 'CON', 'AIM', 'API', 'ARC'], messages: ['Lambda と Bedrock で社内のヘルプボットを作りたいです。クラウドは初心者です。', 'ハンズオンがいいです。英語は少し不安です。', '12/1 と 12/2 に参加します。', 'スポンサーのセッションは避けたいです。'] },
  { id: 'C2', name: 'データアナリスト (チャット、調整あり)', expect: ['ANT', 'DAT', 'AIM', 'STG'], messages: ['Athena や Redshift でデータ分析基盤を学びたいです。', '講義より手を動かしたいです。', '12/2 と 12/3 に参加します。'], adjust: 'もっと最新の話題を多めにしてください。' },
];

const ms = (iso: string) => new Date(iso).getTime();
function metrics(days: ApiDay[], input: PickerInput, expect: string[]) {
  const items = days.flatMap((d) => d.items);
  const levels: Record<string, number> = {};
  for (const it of items) levels[it.level ? String(it.level) : '?'] = (levels[it.level ? String(it.level) : '?'] ?? 0) + 1;
  let overlaps = 0;
  let badHops = 0;
  let tightHops = 0;
  for (const d of days) {
    const s = d.items.toSorted((a, b) => ms(a.start) - ms(b.start));
    for (let i = 1; i < s.length; i++) {
      const gap = (ms(s[i].start) - ms(s[i - 1].end)) / 60000;
      if (gap < 0) overlaps++;
      else if (s[i].venueId !== s[i - 1].venueId && s[i].venueId && s[i - 1].venueId && !(['wynn'].includes(s[i].venueId) && s[i - 1].venueId === 'encore')) {
        if (gap < 30) badHops++;
        else if (gap < 45) tightHops++;
      }
    }
  }
  const seen = new Set<string>();
  let dups = 0;
  for (const it of items) {
    const k = baseCode({ id: it.id, code: it.code, title: it.title } as never);
    if (seen.has(it.id) || seen.has(k)) dups++;
    seen.add(it.id);
    seen.add(k);
  }
  const trackIds = (it: { code: string }) => /^[A-Z]{3}/.exec(it.code)?.[0] ?? 'OTHER';
  const inInput = items.filter((it) => input.tracks.includes(trackIds(it))).length;
  const inExpect = items.filter((it) => expect.includes(trackIds(it))).length;
  const sa = items.filter((it) => it.level === 200 || it.level === 300).length;
  const outsideDays = items.filter((it) => !input.days.includes(it.start.slice(0, 10))).length;
  const outsideTime = items.filter((it) => it.start.slice(11, 16) < input.timeFrom || it.end.slice(11, 16) > input.timeTo).length;
  return { n: items.length, levels, l200_300: sa, overlaps, badHops, tightHops, dups, inInput, inExpect, outsideDays, outsideTime, ai: items.filter((i) => (i as { source: string }).source === 'ai').length, noReason: items.filter((i) => !i.reason).length };
}


const tot = { chatCalls: 0, chatIn: 0, chatOut: 0, recCalls: 0, recErrors: 0, recIn: 0, recOut: 0, embed: 0 };
async function recommend(input: PickerInput, expect: string[]) {
  const q = await embedQuery(client, embedText(input));
  const cands = candidatesFor(input, q.vec);
  tot.embed += q.tokens;
  let r: Awaited<ReturnType<typeof callModel>>;
  try {
    r = await callModel(client, MODEL, input, cands);
  } catch (e) {
    // Same as the Lambda: a model error (timeout, truncation) falls back to the rules-only plan.
    tot.recErrors++;
    const days = toApiDays(validatePlan(null, cands, input, true).days, cands);
    return { days, metrics: metrics(days, input, expect), tokens: { embed: q.tokens, in: 0, out: 0 }, summary: '', llmError: (e as Error).name };
  }
  const vp = validatePlan(mapShortIds(r.raw, cands), cands, input, true);
  const days = toApiDays(vp.days, cands);
  tot.recCalls++; tot.recIn += r.inputTokens; tot.recOut += r.outputTokens;
  return { days, metrics: metrics(days, input, expect), tokens: { embed: q.tokens, in: r.inputTokens, out: r.outputTokens }, summary: vp.summary, llmError: undefined as string | undefined };
}

const results: unknown[] = [];
for (const p of personas) {
  let input: PickerInput = DEFAULT_INPUT;
  let summary = '';
  let turns: { role: 'user' | 'assistant'; text: string }[] = [];
  let turnCount = 0;
  const transcript: unknown[] = [];
  const turn = async (message: string) => {
    let tokens = { in: 0, out: 0 };
    const out = await handleChat({ state: { input, summary, turns, turnCount }, message }, {
      bedrock: client, modelId: MODEL, takeCap: async () => true,
      log: (o) => { if (o.tokens) tokens = o.tokens as { in: number; out: number }; },
    });
    const j = out.body as { reply: string; input: PickerInput; summary: string; mode: string; ready: boolean; changed: string[] };
    if (out.status !== 200) throw new Error(`chat ${out.status} ${JSON.stringify(out.body)}`);
    input = j.input; summary = j.summary; turnCount++;
    turns = [...turns, { role: 'user' as const, text: message }, { role: 'assistant' as const, text: j.reply }].slice(-6);
    tot.chatCalls++; tot.chatIn += tokens.in; tot.chatOut += tokens.out;
    transcript.push({ user: message, reply: j.reply, mode: j.mode, ready: j.ready, changed: j.changed, tokens });
    console.log(`${p.id} turn ${turnCount} [${j.mode}] changed=${j.changed.join(',') || '-'} ready=${j.ready} tokens=${tokens.in}/${tokens.out}\n   U: ${message}\n   A: ${j.reply}`);
  };
  for (const m of p.messages) await turn(m);
  const first = await recommend(input, p.expect);
  const inputBefore = input;
  let second: Awaited<ReturnType<typeof recommend>> | undefined;
  if (p.adjust) {
    await turn(p.adjust);
    second = await recommend(input, p.expect);
  }
  const show = (label: string, r: typeof first) => console.log(`${p.id} ${label}: items=${r.metrics.n} levels=${JSON.stringify(r.metrics.levels)} fit=${r.metrics.inInput}/${r.metrics.n} acceptable=${r.metrics.inExpect}/${r.metrics.n} overlap=${r.metrics.overlaps} badHop=${r.metrics.badHops} tight=${r.metrics.tightHops} dup=${r.metrics.dups} outsideDays=${r.metrics.outsideDays} outsideTime=${r.metrics.outsideTime}${r.llmError ? ` LLM_ERROR ${r.llmError}` : ''}`);
  show('first', first);
  if (second) show('after adjust', second);
  results.push({ persona: p.id, name: p.name, finalInput: input, inputBeforeAdjust: inputBefore, transcript, first: { metrics: first.metrics, tokens: first.tokens, summary: first.summary, llmError: first.llmError }, second: second && { metrics: second.metrics, tokens: second.tokens, summary: second.summary, llmError: second.llmError } });
}
console.log('TOTAL', JSON.stringify(tot));
writeFileSync(outFile, JSON.stringify({ model: MODEL, totals: tot, results }, null, 1));
