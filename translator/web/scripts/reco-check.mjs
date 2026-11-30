// Runs five personas through the on-device scorer (src/lib/reco.ts) and asserts basic quality.
// Usage: node scripts/reco-check.mjs [--embed]   (--embed also embeds each persona's interests with Titan v2; needs AWS creds)
import { rolldown } from 'rolldown';
import { readFileSync, mkdtempSync, readFileSync as rf } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(process.env.RECO_TMP ?? tmpdir(), 'reco-'));
const b = await rolldown({ input: join(root, 'src/lib/reco.ts'), platform: 'node', logLevel: 'silent' });
await b.write({ file: join(dir, 'reco.mjs'), format: 'esm' });
const R = await import(pathToFileURL(join(dir, 'reco.mjs')).href);

const events = JSON.parse(readFileSync(join(root, 'src/data/events.json'), 'utf8')).events;
const useEmbed = process.argv.includes('--embed');
const DAYS = ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03'];
const lt = (iso) => iso.slice(11, 16);
const prefsOf = (o) => ({ ...R.DEFAULT_PREFS, onboarded: true, ...o });

const PERSONAS = [
  { name: '生成AI/エージェント開発者', prefs: prefsOf({ roles: ['dev'], tracks: ['AIM'], keywords: 'エージェント, Bedrock, AgentCore', levelMin: 200, levelMax: 400 }), expectCodes: ['AIM', 'DVT'], words: ['agent', 'bedrock', 'genai', 'generative'] },
  { name: 'データ基盤エンジニア', prefs: prefsOf({ roles: ['data'], expectCodes: ['DAT', 'ANT'], keywords: 'Iceberg, lakehouse, Redshift', levelMin: 200, levelMax: 400 }), expectCodes: ['DAT', 'ANT'], words: ['data', 'iceberg', 'redshift', 'analytics', 'database', 'aurora', 'dynamodb', 'lake'] },
  { name: 'セキュリティ担当', prefs: prefsOf({ roles: ['sec'], expectCodes: ['SEC'], keywords: 'IAM, ゼロトラスト', levelMin: 200, levelMax: 400 }), expectCodes: ['SEC'], words: ['security', 'iam', 'zero trust', 'threat', 'identity'] },
  { name: '初参加の運用担当', prefs: prefsOf({ roles: ['ops'], tracks: ['COP'], keywords: 'コスト, 監視', levelMin: 100, levelMax: 300, types: ['session', 'workshop'] }), expectCodes: ['COP', 'CMP', 'NET', 'STG', 'CON', 'HMC'], words: ['cost', 'observability', 'monitoring', 'operations', 'resilien'] },
  { name: '初参加のマネージャー', prefs: prefsOf({ roles: ['mgr'], tracks: ['IND', 'BIZ'], keywords: '', levelMin: 100, levelMax: 200 }), expectCodes: ['SNR', 'IND', 'BIZ', 'INV', 'AWS', 'AIM', 'ARC'], words: [] },
];

async function embedSims(text) {
  const { BedrockRuntimeClient, InvokeModelCommand } = await import(pathToFileURL(join(root, 'node_modules/@aws-sdk/client-bedrock-runtime/dist-cjs/index.js')).href).catch(async () => await import('@aws-sdk/client-bedrock-runtime'));
  const c = new BedrockRuntimeClient({ region: 'us-west-2' });
  const r = await c.send(new InvokeModelCommand({ modelId: 'amazon.titan-embed-text-v2:0', contentType: 'application/json', accept: 'application/json', body: JSON.stringify({ inputText: text, dimensions: 256, normalize: true }) }));
  const q = JSON.parse(new TextDecoder().decode(r.body)).embedding;
  const man = JSON.parse(rf(join(root, 'src/data/eventVectors.json'), 'utf8'));
  const bin = new Int8Array(rf(join(root, 'src/data/eventVectors.bin')).buffer.slice(0));
  const buf = rf(join(root, 'src/data/eventVectors.bin'));
  const data = new Int8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  void bin;
  const sims = new Map();
  man.ids.forEach((id, i) => { let d = 0; for (let k = 0; k < 256; k++) d += q[k] * data[i * 256 + k]; sims.set(id, d / 127); });
  return sims;
}

let failures = 0;
const check = (ok, msg) => { if (!ok) { failures++; console.log(`  FAIL: ${msg}`); } };

// unit checks: keyword matching and what leaves the device
check(!R.titleHasWord('building main html pipelines', 'ai') && !R.titleHasWord('html', 'ml'), 'short word matched inside another word');
check(R.titleHasWord('scaling ai agents', 'agents') && R.titleHasWord('エージェント入門', 'エージェント'), 'whole word did not match');
check(!R.interestText({ ...R.DEFAULT_PREFS, useMemo: true, keywords: 'iceberg' }, ['secretproject']).includes('secretproject'), 'memo term present in interestText');
const byId = new Map(events.map((e) => [e.id, e]));

for (const per of PERSONAS) {
  console.log(`\n=== ${per.name}${useEmbed ? ' (+embedding)' : ''} ===`);
  const sims = useEmbed ? await embedSims(R.interestText(per.prefs)) : undefined;
  // History: plan the first pick of 12/1 and skip the second candidate of 12/2, then recompute.
  let plans = new Map();
  const inp = () => ({ prefs: per.prefs, events, plans, sims, memoTerms: [] });
  const first = R.planDay(inp(), DAYS[1]);
  const planned = first.slots[0]?.pick.event;
  if (planned) plans.set(planned.id, { eventId: planned.id, status: 'planned' });
  const second = R.planDay(inp(), DAYS[2]);
  const skipped = second.slots[0]?.pick.event;
  if (skipped) plans.set(skipped.id, { eventId: skipped.id, status: 'skipped' });

  let hit = 0, total = 0, sponsored = 0;
  for (const day of DAYS) {
    const dp = R.planDay(inp(), day);
    console.log(` ${day} (候補 ${dp.candidates}, 予定 ${dp.fixed.length})`);
    dp.slots.slice(0, 5).forEach((s) => {
      const e = s.pick.event;
      const alt = s.alt ? ` / 第2: ${s.alt.event.title.slice(0, 40)}` : '';
      console.log(`   ${lt(e.start)}-${lt(e.end)} [${e.code ?? '-'}] ${e.title.slice(0, 60)} @${e.venueId} :: ${s.pick.reasons.map(R.reasonText).slice(0, 2).join(' | ')}${alt}`);
    });
    // assertions
    // independent gap check: raw timestamps and venue ids, not the scorer's hop()
    const chain = [...dp.fixed, ...dp.slots.map((s) => s.pick.event)].sort((a, b) => +new Date(a.start) - +new Date(b.start));
    const sameVenue = (a, b) => a.venueId && b.venueId && (a.venueId === b.venueId || [a.venueId, b.venueId].every((v) => ['wynn', 'encore'].includes(v)));
    for (let i = 1; i < chain.length; i++) {
      const gap = (+new Date(chain[i].start) - +new Date(chain[i - 1].end)) / 60000;
      check(gap >= 0 && (sameVenue(chain[i - 1], chain[i]) || gap >= 30), `${day}: ${chain[i - 1].title} -> ${chain[i].title} not reachable (gap ${gap} min, ${chain[i - 1].venueId} -> ${chain[i].venueId})`);
    }
    for (const s of dp.slots) {
      check(!plans.has(s.pick.event.id) && !(s.alt && plans.has(s.alt.event.id)), `${day}: planned/skipped event recommended`);
      check(s.pick.reasons.length > 0 && s.pick.reasons.every((r) => R.reasonText(r).length > 0), `${day}: empty reason`);
      if (s.alt) check(s.alt.reasons.length > 0, `${day}: alt empty reason`);
    }
    const bases = dp.slots.map((s) => R.baseCode(s.pick.event));
    check(new Set(bases).size === bases.length, `${day}: duplicate session code in plan`);
    dp.slots.slice(0, 5).forEach((s) => {
      total++;
      const e = s.pick.event;
      const t = e.title.toLowerCase();
      // expectation: independently listed track prefixes (read from the session code) or title words
      if (per.expectCodes.includes(/^[A-Z]+/.exec(e.code ?? '')?.[0] ?? '') || per.words.some((w) => new RegExp(`(?<![a-z0-9])${w}`).test(t))) hit++;
      if (/-S/.test(e.code ?? '')) sponsored++;
    });
  }
  const ratio = total ? hit / total : 0;
  console.log(` 期待トラック/語に合う割合: ${hit}/${total} = ${(ratio * 100).toFixed(0)}%`);
  check(total === 0 || sponsored / total <= 0.4, `sponsored sessions dominate (${sponsored}/${total})`);
  check(total >= 8, `too few recommendations (${total})`);
  check(ratio >= 0.6, `expected tracks do not dominate (${ratio.toFixed(2)})`);
  check(!!planned && !!skipped, 'could not build history');
  void byId;
}

// ---------- Bedrock day plan: validation of model output (src/lib/recoPlan.ts) ----------
console.log('\n=== AI プランの検証 (recoPlan.ts) ===');
const pb = await rolldown({ input: join(root, 'src/lib/recoPlan.ts'), platform: 'node', logLevel: 'silent' });
await pb.write({ file: join(dir, 'plan.mjs'), format: 'esm' });
const P = await import(pathToFileURL(join(dir, 'plan.mjs')).href);
{
  const prefs = prefsOf({ roles: ['sec'], keywords: 'IAM', levelMin: 200, levelMax: 400, useMemo: true });
  const day = '2026-12-02';
  const ms = (e) => +new Date(e.start);
  const me = (e) => +new Date(e.end);
  const ov = (a, b) => ms(a) < me(b) && ms(b) < me(a);
  // A private user event planned on the same day: its title must never be sent.
  const priv = { id: 'u-private', title: 'PRIVATE-DINNER-XYZ', start: '2026-12-02T19:00:00-08:00', end: '2026-12-02T20:00:00-08:00', venueId: 'wynn', room: '', type: 'other', source: 'user' };
  const evs = [...events, priv];
  const plans = new Map([[priv.id, { eventId: priv.id, status: 'planned' }]]);
  const inp = { prefs, events: evs, plans, memoTerms: ['zebraquartz'] };
  const pi = P.buildPlanInput(inp, day);
  const rule = R.planDay(inp, day);
  const c = pi.cands;
  check(c.length === P.CANDIDATES, `expected ${P.CANDIDATES} candidates, got ${c.length}`);
  check(new Set(c.map((x) => R.baseCode(x.event))).size === c.length, 'candidates repeat a session code');
  check(c.every((x) => !R.overlaps(x.event, priv)), 'candidate overlaps an existing plan');
  const prompt = P.planPrompt(pi);
  check(!prompt.includes('zebraquartz'), 'memo term in the Bedrock prompt');
  check(!prompt.includes('PRIVATE-DINNER'), 'user event title in the Bedrock prompt');
  check(prompt.includes('(自分で追加した予定)') && prompt.includes('c29 |'), 'prompt lacks the plan placeholder or the candidate list');
  const req = P.planRequest(pi, 'model-x');
  check(req.toolConfig.toolChoice.tool.name === P.PLAN_TOOL && req.toolConfig.tools.length === 1, 'tool is not forced');

  // Find a good pick i, a candidate overlapping it (j), one unreachable from it (k: other venue, gap < 30 min),
  // and a catalog event f (not a candidate) that clashes with candidate m; f becomes an existing plan.
  const idx = (x) => `c${c.indexOf(x)}`;
  let crafted;
  for (const i of c) {
    const j = c.find((x) => x !== i && ov(x.event, i.event));
    const k = c.find((x) => x !== i && x !== j && !ov(x.event, i.event) && !R.hop(...(ms(x.event) >= me(i.event) ? [i.event, x.event] : [x.event, i.event])).ok);
    if (!j || !k) continue;
    for (const m of c) {
      if ([i, j, k].includes(m) || ov(m.event, i.event) || !R.compatible(m.event, [i.event])) continue;
      const f = events.find((e) => e.start.slice(0, 10) === day && e.type === 'session' && !c.some((x) => x.event.id === e.id) && ov(e, m.event) && R.compatible(e, [i.event, j.event, k.event]) && me(e) - ms(e) <= 4 * 3600000);
      if (f) { crafted = { i, j, k, m, f }; break; }
    }
    if (crafted) break;
  }
  check(!!crafted, 'could not craft the bad-output case');
  if (crafted) {
    const { i, j, k, m, f } = crafted;
    const pi2 = { ...pi, fixed: [...pi.fixed, f] };
    const bad = {
      summary: '  テスト   の要約  ',
      picks: [
        { id: 'c99', reason: '存在しない候補', alts: [] },
        { id: 'zzz', reason: '形式が違う', alts: [] },
        { id: idx(i), reason: '良い候補', alts: [{ id: idx(j), reason: '重なる代わり' }, { id: 'c77', reason: 'x' }, { id: idx(k), reason: '時間が重ならない代わり' }] },
        { id: idx(i), reason: '重複', alts: [] },
        { id: idx(j), reason: '良い候補と重なる', alts: [] },
        { id: idx(k), reason: '移動が間に合わない', alts: [] },
        { id: idx(m), reason: '既存の予定と重なる', alts: [] },
      ],
    };
    const raw = P.parsePlan(JSON.stringify(bad), pi2);
    check(raw.unknown.includes('c99') && raw.unknown.includes('zzz') && raw.unknown.includes('c77'), 'unknown ids not reported');
    const v = P.validatePlan(raw, pi2, rule);
    const whys = v.dropped.map((d) => d.why);
    for (const w of ['unknown', 'duplicate', 'overlap', 'hop', 'plan-conflict']) check(whys.includes(w), `bad output not dropped: ${w} (got ${whys.join(',')})`);
    check(v.aiCount === 1 && v.picks.filter((p) => p.source === 'ai').map((p) => p.sc.event.id).join() === i.event.id, 'only the good AI pick should survive');
    check(v.summary === 'テスト の要約', 'summary not cleaned');
    const pi_ = v.picks.find((p) => p.sc.event.id === i.event.id);
    check(pi_?.alts.some((a) => a.sc.event.id === j.event.id && a.source === 'ai'), 'valid overlapping alternative missing');
    check(!pi_?.alts.some((a) => a.sc.event.id === k.event.id), 'non-overlapping alternative kept');
    check(v.picks.some((p) => p.source === 'rule') || rule.slots.length <= 1, 'free time not refilled from the rule plan');
    // Independent check of the final plan (raw timestamps): no duplicates, no overlap, reachable hops, nothing against plans.
    const assertPlan = (picks, label) => {
      const chain = [...pi2.fixed, ...picks.map((p) => p.sc.event)].sort((a, b) => ms(a) - ms(b));
      const sameVenue = (a, b) => a.venueId && b.venueId && (a.venueId === b.venueId || [a.venueId, b.venueId].every((x) => ['wynn', 'encore'].includes(x)));
      for (let n = 1; n < chain.length; n++) {
        const gap = (ms(chain[n]) - me(chain[n - 1])) / 60000;
        check(gap >= 0 && (sameVenue(chain[n - 1], chain[n]) || gap >= 30), `${label}: ${chain[n - 1].title} -> ${chain[n].title} (gap ${gap})`);
      }
      const bases = picks.map((p) => R.baseCode(p.sc.event));
      check(new Set(bases).size === bases.length, `${label}: duplicate session code`);
      check(picks.every((p) => c.includes(p.sc) || rule.slots.some((s) => s.pick === p.sc)), `${label}: pick outside candidates and rule plan`);
      for (const p of picks) for (const a of p.alts) {
        const others = chain.filter((o) => o.id !== p.sc.event.id);
        check(ov(a.sc.event, p.sc.event) && R.compatible(a.sc.event, others), `${label}: alternative ${a.sc.event.title} is not a feasible swap`);
      }
    };
    assertPlan(v.picks, 'validated');
    // One-tap swap keeps the plan valid and moves the old pick to the alternatives.
    const alt = pi_.alts[0];
    const swapped = P.validatePlan(P.swapRaw(raw, pi_, alt), pi2, rule);
    check(swapped.picks.some((p) => p.sc.event.id === alt.sc.event.id) && !swapped.picks.some((p) => p.sc.event.id === i.event.id), 'swap did not replace the pick');
    check(swapped.picks.find((p) => p.sc.event.id === alt.sc.event.id)?.alts.some((a) => a.sc.event.id === i.event.id), 'swapped-out pick not offered back');
    assertPlan(swapped.picks, 'swapped');
    // Model output as a JSON string inside the object (seen with Claude) and garbage.
    check(P.parsePlan({ summary: 's', picks: JSON.stringify([{ id: idx(i), reason: 'r', alts: [] }]) }, pi2).picks.length === 1, 'stringified picks not parsed');
    check(P.parsePlan({ summary: 's', picks: '[{"id": "c1" "reason": ' }, pi2).picks.length === 0, 'broken picks string not ignored');
    check(P.parsePlan({ picks: [{ id: idx(i), reason: 'あ'.repeat(200), alts: [] }] }, pi2).picks[0].reason.length === P.REASON_MAX, 'reason not capped');
    // Cache key: stable for the same input and across 参加する/見送る on the day; changes with the model and the profile.
    const k1 = P.planKey(pi, 'm1');
    check(k1 === P.planKey(P.buildPlanInput(inp, day), 'm1'), 'cache key not stable');
    check(k1 !== P.planKey(pi, 'm2'), 'cache key ignores the model');
    check(k1 !== P.planKey(P.buildPlanInput({ ...inp, prefs: { ...prefs, keywords: 'EKS' } }, day), 'm1'), 'cache key ignores the profile');
    const plans2 = new Map(plans); plans2.set(i.event.id, { eventId: i.event.id, status: 'planned' });
    const pi3 = P.buildPlanInput({ ...inp, plans: plans2 }, day);
    check(k1 === P.planKey(pi3, 'm1'), 'accepting a pick changes the cache key (the plan would be regenerated)');
    // The accepted AI pick leaves the AI picks without counting as dropped; the other AI picks stay.
    const good = c.filter((x) => R.compatible(x.event, [...pi.fixed, i.event]) && !ov(x.event, i.event) && R.baseCode(x.event) !== R.baseCode(i.event)).slice(0, 1);
    check(good.length === 1, 'no second compatible candidate for the accept case');
    const raw3 = P.parsePlan({ summary: 's', picks: [{ id: idx(i), reason: 'a', alts: [] }, ...good.map((x) => ({ id: idx(x), reason: 'b', alts: [] }))] }, pi);
    const v3 = P.validatePlan(raw3, pi3, R.planDay({ ...inp, plans: plans2 }, day));
    check(!v3.dropped.some((d) => d.id === i.event.id), 'accepted pick counted as dropped');
    check(!v3.picks.some((p) => p.sc.event.id === i.event.id), 'accepted pick still shown as a pick');
    check(good.every((x) => v3.picks.some((p) => p.sc.event.id === x.event.id && p.source === 'ai')), 'other AI picks lost after accepting one');
    check(P.planState(v3) === 'ok' && v3.used === 1, 'one accepted pick of two should leave the plan ok');

    // Every AI pick decided (one accepted, one skipped): used up. Same cache key, nothing dropped, not a failure,
    // so the view keeps the cached plan and shows a used-up note instead of 「AI を使えませんでした」.
    const plansAll = new Map(plans2); for (const x of good) plansAll.set(x.event.id, { eventId: x.event.id, status: 'skipped' });
    const piAll = P.buildPlanInput({ ...inp, plans: plansAll }, day);
    const vAll = P.validatePlan(raw3, piAll, R.planDay({ ...inp, plans: plansAll }, day));
    check(vAll.aiCount === 0 && vAll.used === 2 && vAll.dropped.length === 0 && vAll.stale.length === 0, `all decided: aiCount ${vAll.aiCount}, used ${vAll.used}, dropped ${vAll.dropped.length}`);
    check(P.planState(vAll) === 'used-up', `all AI picks decided should be used-up, got ${P.planState(vAll)}`);
    check(P.planKey(piAll, 'm1') === k1, 'deciding every pick changes the cache key');
    // A swapped-in rule pick that is accepted also counts as used, not as a failure.
    const swappedOnly = { summary: 's', picks: [{ id: i.event.id, reason: 'r', src: 'rule', alts: [] }], unknown: [] };
    check(P.planState(P.validatePlan(swappedOnly, pi3, R.planDay({ ...inp, plans: plans2 }, day))) === 'used-up', 'accepted swapped-in pick reported as a failure');

    // A cached pick that left the current candidate list (re-scored past the top 30) is stale, not a model mistake.
    const piStale = { ...pi, cands: pi.cands.filter((x) => x !== good[0]) };
    const vS = P.validatePlan(raw3, piStale, rule);
    check(vS.stale.join() === good[0].event.id, `stale pick not reported as stale (${vS.stale.join()})`);
    check(!vS.dropped.some((d) => d.id === good[0].event.id) && vS.dropped.length === 0, `stale pick counted as dropped (${vS.dropped.map((d) => d.why).join()})`);
    check(vS.aiCount === 1 && P.planState(vS) === 'ok', 'the other AI pick should survive next to a stale one');
    const rawOnly = P.parsePlan({ summary: 's', picks: [{ id: idx(good[0]), reason: 'b', alts: [] }] }, pi);
    check(P.planState(P.validatePlan(rawOnly, piStale, rule)) === 'used-up', 'a plan whose only pick went stale should be used-up, not a failure');

    // Real failures stay failures: only ids outside the list, or nothing at all.
    const vBad = P.validatePlan(P.parsePlan({ summary: 's', picks: [{ id: 'c99', reason: 'x', alts: [] }] }, pi), pi, rule);
    check(P.planState(vBad) === 'invalid' && vBad.dropped.length === 1 && vBad.dropped[0].why === 'unknown', 'unknown-only output not invalid');
    check(P.planState(P.validatePlan(P.parsePlan({ summary: 's', picks: [] }, pi), pi, rule)) === 'invalid', 'empty output not invalid');
    const vConf = P.validatePlan(P.parsePlan({ summary: 's', picks: [{ id: idx(m), reason: 'x', alts: [] }] }, pi2), pi2, rule);
    check(P.planState(vConf) === 'invalid' && vConf.dropped[0]?.why === 'plan-conflict', 'conflict-only output not invalid');
    console.log(` 候補 ${c.length} 件、悪い出力 ${bad.picks.length} 件 -> AI 採用 ${v.aiCount}、除外 ${whys.join(', ')}、表示 ${v.picks.length} 枠`);
  }
}

console.log(failures ? `\n${failures} assertion(s) failed` : '\nall persona assertions passed');
process.exit(failures ? 1 : 0);
