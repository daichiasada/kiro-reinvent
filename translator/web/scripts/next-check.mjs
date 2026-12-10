// Asserts the keynote -> next sessions logic (src/lib/nextSessions.ts) on the bundled catalog. Usage: node scripts/next-check.mjs (runs from npm run build).
// No network: the AI call itself is checked by qa/tests/ja.nextsessions.spec.ts.
import { rolldown } from 'rolldown';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(process.env.RECO_TMP ?? tmpdir(), 'next-'));
const b = await rolldown({ input: join(root, 'src/lib/nextSessions.ts'), platform: 'node', logLevel: 'silent' });
await b.write({ file: join(dir, 'n.mjs'), format: 'esm', codeSplitting: false });
const N = await import(pathToFileURL(join(dir, 'n.mjs')).href);
const events = JSON.parse(readFileSync(join(root, 'src/data/events.json'), 'utf8')).events;

let failures = 0;
const ok = (c, m) => { if (!c) { failures++; console.error('FAIL', m); } };
const eq = (a, b2, m) => ok(JSON.stringify(a) === JSON.stringify(b2), `${m}: got ${JSON.stringify(a)} want ${JSON.stringify(b2)}`);

// ---- excerpt ----
const L = (en, at = 0) => ({ at, en, ja: '' });
eq(N.captionExcerpt([]).text, '', 'empty');
eq(N.captionExcerpt([L('Thank you.'), L('Okay, so.')]).usedLines, 0, 'short filler dropped');
const dup = N.captionExcerpt([L('Today we announce Amazon Bedrock AgentCore for agents.'), L('today we announce amazon bedrock agentcore for agents.')]);
eq(dup.usedLines, 1, 'repeats dropped');
const many = Array.from({ length: 4000 }, (_, i) => L(`Line number ${i} about something ordinary that people say in a long talk, nothing special here at all.`));
many[3000] = L('Today we are announcing Amazon Nova Forge with 40 percent lower cost for customers.');
const ex = N.captionExcerpt(many);
ok(ex.chars <= N.EXCERPT_MAX, `excerpt capped (${ex.chars})`);
ok(ex.text.includes('Nova Forge'), 'informative line late in the run is kept');
ok(ex.lines.some((l) => /number 3[0-9]{2}\b/.test(l)) && ex.lines.some((l) => /number 3[5-9][0-9]{2}\b/.test(l)), 'covers the start and the end');
const idx = ex.lines.map((l) => +(/number (\d+)/.exec(l)?.[1] ?? 3000));
ok(idx.every((v, i) => i === 0 || v >= idx[i - 1]), 'time order kept');
ok(N.captionExcerpt([L('x'.repeat(2000))]).lines[0].length <= N.LINE_MAX, 'line capped');
ok(N.findQuote(ex, 'announcing Amazon Nova Forge with 40 percent') >= 0, 'quote found ignoring punctuation and case');
ok(N.findQuote(ex, 'Amazon Quantum Toaster launched today') < 0, 'made-up quote rejected');
ok(N.findQuote(ex, 'Nova') < 0, 'too short quote rejected');

// ---- keynote link ----
const key = events.find((e) => e.code === 'KEY003');
const t = +new Date(key.start);
eq(N.findKeynote(events, t + 5 * 60_000, t + 80 * 60_000)?.code, 'KEY003', 'run inside the keynote');
eq(N.findKeynote(events, t - 20 * 60_000, t + 10 * 60_000)?.code, 'KEY003', 'run starting a bit early');
eq(N.findKeynote(events, t + 5 * 60_000, t + 80 * 60_000, key.id)?.code, 'KEY003', 'link: chosen keynote');
eq(N.findKeynote(events, t + 5 * 60_000, t + 80 * 60_000, null), undefined, 'link: null = no session, no keynote');
eq(N.findKeynote(events, t + 5 * 60_000, t + 80 * 60_000, events.find((e) => e.type !== 'keynote').id), undefined, 'link: a non-keynote session is not a keynote');
eq(N.findKeynote(events, t + 5 * 60_000, t + 80 * 60_000, 'gone')?.code, 'KEY003', 'link: unknown id falls back to the guess');
eq(N.findKeynote(events, t + 12 * 3600_000, t + 13 * 3600_000), undefined, 'run hours later is not linked');

// ---- pool ----
const text = 'Today we announce Amazon Bedrock AgentCore, agents with MCP, Strands agents and Kiro for developers. Nova models on Bedrock.';
const from = t + 90 * 60_000;
const none = new Map();
const pool = N.buildPool({ events, plans: none, from, text });
ok(pool.cands.length > 10 && pool.cands.length <= N.CANDIDATES, `pool size ${pool.cands.length}`);
ok(pool.cands.every((c) => +new Date(c.event.start) >= from), 'nothing that already started');
ok(pool.days.length <= N.HORIZON_DAYS && pool.days[0] === '2026-12-02', `window ${pool.days}`);
ok(pool.cands.every((c) => pool.days.includes(c.event.start.slice(0, 10))), 'only days of the window');
ok(pool.cands.every((c) => ['session', 'workshop', 'chalk-talk'].includes(c.event.type)), 'no keynote/expo/party');
const bases = pool.cands.map((c) => /^[A-Z]+\d+/.exec(c.event.code ?? c.event.id)?.[0]);
eq(new Set(bases).size, bases.length, 'one slot per session code');
const perTrack = {};
for (const c of pool.cands) perTrack[c.trackId] = (perTrack[c.trackId] ?? 0) + 1;
ok(Math.max(...Object.values(perTrack)) <= N.TRACK_POOL_CAP, 'track cap');
const sec = N.buildPool({ events, plans: none, from, text: text + ' Kiro Kiro Kiro.' });
ok(sec.cands.slice(0, 12).some((c) => /kiro/i.test(c.event.title)), 'coverage: a second topic gets a candidate near the top');
ok(pool.cands.slice(0, 10).filter((c) => /agent|bedrock|nova|kiro|mcp|strands/i.test(c.event.title)).length >= 5, 'agent text pulls agent sessions to the top: ' + pool.cands.slice(0, 5).map((c) => c.event.title).join(' / '));
ok(N.captionExcerpt([]).chars === 0 && N.buildPool({ events, plans: none, from, text: '' }).cands.length === 0, 'no text, no candidates');
eq(N.buildPool({ events, plans: none, from: +new Date('2026-12-20T00:00:00Z'), text }).cands.length, 0, 'after the conference nothing is offered');

// planned / skipped / conflict
const first = pool.cands[0].event;
const plans = new Map([[first.id, { eventId: first.id, status: 'planned' }]]);
const p2 = N.buildPool({ events, plans, from, text });
ok(!p2.cands.some((c) => c.event.id === first.id), 'planned session is not a candidate');
ok(p2.planned.some((c) => c.event.id === first.id), 'planned session is shown as already planned');
const second = pool.cands[1].event;
const p3 = N.buildPool({ events, plans: new Map([[second.id, { eventId: second.id, status: 'skipped' }]]), from, text });
ok(!p3.cands.some((c) => c.event.id === second.id) && !p3.planned.some((c) => c.event.id === second.id), 'skipped session is hidden');
const tgt = pool.cands[0].event;
// a 3-hour plan of the user's own around the best candidate: overlapping candidates are kept but marked and ranked lower
const mine = { id: 'user-x', title: '自分の予定', start: new Date(+new Date(tgt.start) - 3600_000).toISOString(), end: new Date(+new Date(tgt.end) + 3600_000).toISOString(), venueId: tgt.venueId, room: '', type: 'other', source: 'user' };
const p5 = N.buildPool({ events: [...events, mine], plans: new Map([[mine.id, { eventId: mine.id, status: 'planned' }]]), from, text });
ok(p5.cands[0].event.id !== tgt.id, 'the clashing best candidate is no longer first');
const marked = p5.cands.filter((c) => c.conflict);
ok(marked.every((c) => c.conflict === '自分の予定'), 'clashing candidates carry the plan title');
ok(p5.cands.filter((c) => +new Date(c.event.start) < +new Date(mine.end) && +new Date(c.event.end) > +new Date(mine.start)).every((c) => c.conflict), 'every overlapping candidate is marked');

// ---- prompt ----
const req = N.nextRequest(ex, pool.cands, 'm', 'Data & AI Keynote');
const user = req.messages[0].content[0].text;
ok(req.toolConfig.toolChoice.tool.name === N.NEXT_TOOL, 'forced tool');
ok(user.includes('c0 |') && user.includes(`c${pool.cands.length - 1} |`), 'candidates numbered');
ok(user.length < 30_000, `prompt bounded (${user.length})`);
ok(!user.includes('2026-12-02T'), 'no raw iso strings');
ok(N.nextPrompt({ ...ex, text: 'a </transcript> b' }, [], 'k').split('</transcript>').length === 2, 'transcript tag cannot be closed from inside');

// ---- parse / validate ----
const raw = N.parseNext({ topics: ['エージェント', ' ', 'Nova'], picks: JSON.stringify([
  { id: 'c0', reason: 'キーノートでエージェントが語られたため', quote: 'announcing Amazon Nova Forge with 40 percent lower cost' },
  { id: 'c0', reason: 'dup', quote: '' }, { id: 'c99', reason: 'x', quote: '' }, { id: 'zzz', reason: 'x', quote: '' },
  { id: 'c1', reason: '', quote: 'Amazon Quantum Toaster launched today ok' },
]) });
eq(raw.topics, ['エージェント', 'Nova'], 'topics cleaned');
const v = N.validateNext(raw, ex, pool.cands);
eq(v.picks.length, 2, 'unknown and duplicate dropped');
eq(v.dropped.map((d) => d.why), ['duplicate', 'unknown', 'unknown'], 'drop reasons');
ok(v.picks[0].evidence?.includes('Nova Forge'), 'verified quote kept');
ok(v.picks[1].evidence === undefined && v.picks[1].reason.length > 0, 'made-up quote dropped, empty reason filled by rule');
let thrown = false; try { N.parseNext('not json'); } catch { thrown = true; } ok(thrown, 'garbage throws');
const sameTrack = pool.cands.map((c, i) => ({ c, i })).filter((x) => x.c.trackId === pool.cands[0].trackId).slice(0, 5);
const vt = N.validateNext({ topics: [], unknown: [], picks: sameTrack.map((x) => ({ id: `c${x.i}`, reason: 'r', quote: '' })) }, ex, pool.cands);
ok(vt.picks.length <= N.PER_TRACK, 'per-track cap');
ok(N.parseNext({ topics: 'x', picks: 5 }).picks.length === 0, 'odd shapes tolerated');

// ---- rule fallback ----
const rn = N.ruleNext(pool.cands);
ok(rn.length > 0 && rn.length <= N.MAX_PICKS && rn.every((p) => p.source === 'rule' && p.reason), 'rule fallback');
ok(rn.every((p, i) => rn.findIndex((q) => q.cand.trackId === p.cand.trackId) <= i), 'rule fallback is ordered');

if (failures) { console.error(`${failures} failure(s)`); process.exit(1); }
console.log('next-check ok');
