// Build-time check for the HTML export and the state it embeds (src/core/state.ts, src/exportHtml.ts):
// round trip, rebuild of every catalog event, hostile input, and negative controls (the checks must fail without validation).
import { build } from 'esbuild';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(process.env.CORE_TMP ?? tmpdir(), 'state-'));
const bundle = async (entry, name) => {
  await build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', outfile: join(dir, name), logLevel: 'silent' });
  return import(pathToFileURL(join(dir, name)).href);
};
const C = await bundle(join(root, 'src/core/index.ts'), 'core.mjs');
const H = await bundle(join(root, 'src/exportHtml.ts'), 'html.mjs');

const events = JSON.parse(readFileSync(join(root, 'src/data/events.json'), 'utf8')).events;
const ja = JSON.parse(readFileSync(join(root, 'src/data/titlesJa.json'), 'utf8'));
const byId = new Map(events.map((e) => [e.id, e]));
let failures = 0;
let quiet = false;
const check = (ok, msg) => { if (!ok) { failures++; if (!quiet && failures <= 25) console.log(`  FAIL: ${msg}`); } };

const dataset = { eventsHash: C.sha256Hex(events.map((e) => e.id).join('\n')).slice(0, 16), count: events.length };
const input = { ...C.DEFAULT_INPUT, tracks: ['AIM', 'SEC'], keywords: 'Bedrock 社内文書検索 role', avoid: 'sponsored', formats: ['workshop'] };
const form = { keywords: 'Bedrock 社内文書検索', role: ['security engineer'], years: ['1 to 3 years'], certs: ['Associate certified'], services: ['Lambda', 'S3'] };
const pick = (n) => events.filter((e) => e.code && e.start?.startsWith('2026-12-01')).slice(n, n + 1)[0];
const mk = (e, reason, source = 'ai') => ({ id: e.id, code: e.code, reason, source });
const result = {
  summary: 'まとめ & 強調', mode: 'ai', inputHash: '0123456789abcdef',
  days: [{ date: '2026-12-01', items: [{ ...mk(pick(0), '理由 1'), alt: mk(pick(1), '理由 2', 'rule') }, mk(pick(2), '理由 3')] }],
};
const state = C.buildState({ input, form, result, dataset, now: new Date('2026-11-23T00:00:00Z') });

// ---- round trip
const html = H.toHtml(state, C.rebuildDays(state.result, (id) => byId.get(id), (id) => ja[id]).days);
const scriptJson = /<script type="application\/json" id="picker-state">([\s\S]*?)<\/script>/.exec(html)?.[1] ?? '';
check(scriptJson.length > 0, 'state script element present');
const back = C.parseState(scriptJson);
check(back.ok && JSON.stringify(back.state) === JSON.stringify(state), 'round trip state equals');
check(back.ok && back.warnings.length === 0, 'no warnings on current version');
check(state.chat.turns.length === 0 && state.chat.summary === '', 'chat reserved (empty turns, empty summary)');

// ---- markup: one script element, no external resource, source link in the body
check((html.match(/<script/gi) ?? []).length === 1, 'exactly one script element');
check(!/<(img|iframe|object|embed|link|base|form)\b/i.test(html), 'no resource elements');
check(!/\b(src|srcset|action|poster)\s*=/i.test(html), 'no src-like attributes');
check(!/@import|url\(/i.test(html), 'no css imports');
const body = html.slice(html.indexOf('<body>'), html.indexOf('<script type='));
const hrefs = [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
check(hrefs.length === 3 && hrefs.every((h) => h.startsWith('https://registration.awsevents.com/') && h.includes('?search=')), `hrefs only source links (${hrefs.length})`);
for (const it of [pick(0), pick(1), pick(2)]) check(body.includes(C.sourceLink(it).replace(/&/g, '&amp;')) && body.includes('>' + C.sourceLink(it)), `body shows source link of ${it.code}`);
check(html.includes("default-src 'none'") && html.includes('@media print') && html.includes('<html lang="ja">'), 'csp, print css, lang');
check(body.includes(H.esc(ja[pick(0).id] ?? pick(0).title)) , 'body shows the Japanese title');
check(body.includes('まとめ &amp; 強調'), 'summary is escaped');

// ---- every catalog id can be rebuilt (2,816 events)
const all = { summary: '', mode: 'ai', inputHash: '', days: [{ date: '2026-12-01', items: events.map((e) => ({ id: e.id, code: e.code ?? '', rank: 1, reason: '', source: 'rule' })) }] };
let rebuilt = 0;
for (const e of events) {
  const r = C.rebuildDays({ ...all, days: [{ date: '2026-12-01', items: [{ id: e.id, code: e.code ?? '', rank: 1, reason: '', source: 'rule' }] }] }, (id) => byId.get(id), (id) => ja[id]);
  const it = r.days[0].items[0];
  if (it && it.id === e.id && it.title === e.title && it.start === e.start && it.titleJa === (ja[e.id] ?? e.title)) rebuilt++;
}
check(rebuilt === events.length, `rebuilt ${rebuilt} of ${events.length}`);
check(C.rebuildDays({ ...all, days: [{ date: '2026-12-01', items: [{ id: 'NOPE999@2026-12-01T09:00', code: 'NOPE999', rank: 1, reason: '', source: 'ai' }, { id: pick(0).id, code: 'X', rank: 1, reason: '', source: 'ai' }] }] }, (id) => byId.get(id), () => undefined).skipped === 1, 'unknown code ignored and counted');
// every real id passes the id allowlist
const bigState = JSON.stringify({ ...state, result: { ...state.result, days: [{ date: '2026-12-01', items: events.slice(0, 40).map((e) => ({ id: e.id, code: e.code ?? '', rank: 1, reason: '', source: 'ai' })) }] } });
check(C.parseState(bigState).ok, 'real ids pass the allowlist');
check(events.every((e) => /^[A-Za-z0-9._-]{1,40}@\d{4}-\d\d-\d\d(T\d\d:\d\d)?$/.test(e.id)), 'all catalog ids match the id pattern');

// ---- hostile content in strings stays text
const evil = ['<script>alert(1)</script>', '"><img src=x onerror=alert(1)>', '</script><script>alert(2)</script>', '<!-- x', "'; alert(3); //"];
for (const s of evil) {
  const st = C.buildState({ input: { ...input, keywords: 'k' }, form: { ...form, keywords: s }, result: { ...result, summary: s, days: [{ date: '2026-12-01', items: [{ ...mk(pick(0), s) }] }] }, dataset });
  const h = H.toHtml(st, [{ date: '2026-12-01', items: [{ ...C.rebuildDays(st.result, (id) => byId.get(id), () => s).days[0].items[0], reason: s, titleJa: s, title: s }] }]);
  check((h.match(/<script/gi) ?? []).length === 1 && !/<img/i.test(h) && !h.includes('</script><script'), `script/markup injection stays text: ${s}`);
  const j = /<script type="application\/json" id="picker-state">([\s\S]*?)<\/script>/.exec(h)?.[1] ?? '';
  check(!j.includes('<'), 'embedded json has no "<"');
  check(C.parseState(j).ok, `evil string state still parses: ${s}`);
}

// ---- tampered / hostile files
const mut = (f) => { const o = structuredClone(state); f(o); return JSON.stringify(o); };
const bad = {
  'wrong schema': mut((o) => { o.schema = 'other'; }),
  'version string': mut((o) => { o.version = '1'; }),
  'version 0': mut((o) => { o.version = 0; }),
  'version fraction': mut((o) => { o.version = 1.5; }),
  'input array': mut((o) => { o.input = []; }),
  'input type': mut((o) => { o.input.perDay = '5'; }),
  'input enum': mut((o) => { o.input.experience = 'god'; }),
  'input track': mut((o) => { o.input.tracks = ['__proto__']; }),
  'days too many': mut((o) => { o.result.days = Array(20).fill(o.result.days[0]); }),
  'items too many': mut((o) => { o.result.days[0].items = Array(500).fill(o.result.days[0].items[0]); }),
  'bad id': mut((o) => { o.result.days[0].items[0].id = '<img src=x>'; }),
  'bad rank': mut((o) => { o.result.days[0].items[0].rank = 3; }),
  'bad date': mut((o) => { o.result.days[0].date = '2099-01-01'; }),
  'result string': mut((o) => { o.result = 'x'; }),
  'not json': '{"schema":',
  'json array': '[]',
  'null': 'null',
};
for (const [name, text] of Object.entries(bad)) check(!C.parseState(text).ok, `rejects ${name}`);
check(!C.parseState('x'.repeat(C.MAX_STATE_BYTES + 1)).ok && /大きすぎ/.test(C.parseState('x'.repeat(C.MAX_STATE_BYTES + 1)).error), 'rejects oversize');
check(!C.parseState('あ'.repeat(200000)).ok, 'rejects oversize multibyte');
check(!C.parseState(undefined).ok && !C.parseState(42).ok, 'rejects non-string');
check(!C.parseState('['.repeat(100000) + ']'.repeat(100000)).ok, 'deep nesting is an error, not a crash');

// ---- lenient parts: long strings are cut, unknown fields dropped, prototype keys inert
const long = C.parseState(mut((o) => { o.result.days[0].items[0].reason = 'あ'.repeat(5000); o.form.role = 'x'.repeat(5000); o.chat = { turns: Array(100).fill({ role: 'user', text: 'y'.repeat(3000) }), summary: 'z'.repeat(3000) }; }));
check(long.ok && [...long.state.result.days[0].items[0].reason].length <= C.STATE_LIMITS.reason, 'reason cut');
check(long.ok && long.state.chat.turns.length === C.STATE_LIMITS.turns && long.state.chat.turns.every((t) => [...t.text].length <= C.STATE_LIMITS.turnText) && [...long.state.chat.summary].length <= C.STATE_LIMITS.chatSummary, 'chat bounded');
const proto = C.parseState('{"__proto__":{"polluted":1},"constructor":{"prototype":{"polluted":1}},' + JSON.stringify(state).slice(1).replace('"input":{', '"input":{"__proto__":{"polluted":1},'));
if (!proto.ok) console.log(proto.error);
check(proto.ok && ({}).polluted === undefined && proto.state.polluted === undefined && !JSON.stringify(proto.state).includes('polluted'), 'prototype keys are inert and dropped');
const extra = C.parseState(mut((o) => { o.evil = 1; o.input.evil = 1; o.result.evil = 1; }));
check(extra.ok && !JSON.stringify(extra.state).includes('evil'), 'unknown fields dropped');
const fut = C.parseState(mut((o) => { o.version = 9; o.newField = { a: 1 }; }));
check(fut.ok && fut.warnings.length === 1 && fut.state.version === C.STATE_VERSION && fut.state.result.days.length === 1, 'future version restores with a warning');
const noResult = C.parseState(mut((o) => { o.result = null; }));
check(noResult.ok && noResult.state.result === null, 'result may be null');

// ---- standalone .json file: pretty printed text, with and without result
const pretty = C.parseState(JSON.stringify(state, null, 2));
check(pretty.ok && JSON.stringify(pretty.state) === JSON.stringify(state), 'pretty printed JSON file round trip');
const prettyNull = C.parseState(JSON.stringify({ ...state, result: null }, null, 2));
check(prettyNull.ok && prettyNull.state.result === null, 'JSON file without result round trip');
check(!C.parseState(JSON.stringify({ ...state, schema: 'other' }, null, 2)).ok, 'JSON file with wrong schema rejected');
check(!C.parseState('{"a":').ok, 'broken JSON file rejected');

// ---- legacy files (version 1, written before multi-select) still load; new files round trip
const fxd = join(root, 'scripts/fixtures');
const v1 = C.parseState(readFileSync(join(fxd, 'state-v1.json'), 'utf8'));
check(v1.ok && v1.warnings.length === 0, 'v1 state JSON parses without warnings');
check(v1.ok && v1.state.version === C.STATE_VERSION && C.STATE_VERSION === 2, 'parsed state is upgraded to the current version');
check(v1.ok && v1.state.input.experience.join() === 'saa' && v1.state.input.goal.join() === 'handson', 'v1 scalar experience/goal read as one element lists');
check(v1.ok && v1.state.form.role.join() === 'security engineer' && v1.state.form.years.join() === '1 to 3 years', 'v1 role/years strings promoted to lists');
check(v1.ok && C.inputHash(v1.state.input).slice(0, 16) === v1.state.result.inputHash, 'v1 result hash still matches the input hash (#r= links keep working)');
check(v1.ok && v1.state.result.days[0].items.length === 3, 'v1 result items kept');
const v1html = readFileSync(join(fxd, 'export-v1.html'), 'utf8');
const v1json = /<script type="application\/json" id="picker-state">([\s\S]*?)<\/script>/.exec(v1html)?.[1] ?? '';
const v1h = C.parseState(v1json);
check(v1h.ok && v1h.state.input.goal.join() === 'handson' && v1h.state.form.role.join() === 'security engineer', 'v1 exported HTML state loads');
const v1Empty = C.parseState(JSON.stringify({ ...JSON.parse(readFileSync(join(fxd, 'state-v1.json'), 'utf8')), form: { keywords: '', role: '', years: '', certs: [], services: [] } }));
check(v1Empty.ok && v1Empty.state.form.role.length === 0 && v1Empty.state.form.years.length === 0, 'v1 empty role/years string is an empty list');
// v2 with multi values and with everything empty
const multiIn = C.validateInput({ experience: ['saa', 'pro'], goal: ['handson', 'deep'], tracks: [], days: [] }).value;
const st2 = C.buildState({ input: multiIn, form: { ...form, role: ['security engineer', 'architect'], years: [] }, result: null, dataset, now: new Date('2026-12-07T00:00:00Z') });
const back2 = C.parseState(JSON.stringify(st2));
check(back2.ok && JSON.stringify(back2.state) === JSON.stringify(st2) && back2.state.version === 2, 'v2 multi value state round trips');
const html2 = H.toHtml(st2, []);
check(html2.includes('<dt>レベル</dt><dd>SAA 取得レベル, 実務経験が豊富</dd>') && html2.includes('<dd>全日程</dd>') && html2.includes('<dt>分野</dt><dd>指定なし</dd>'), 'HTML export shows multi values and 指定なし for empty groups');
const emptyIn = C.validateInput({ experience: [], goal: [] }).value;
const html3 = H.toHtml(C.buildState({ input: emptyIn, form, result: null, dataset }), []);
check(html3.includes('<dt>レベル</dt><dd>指定なし</dd>') && html3.includes('<dt>目的</dt><dd>指定なし</dd>'), 'HTML export shows 指定なし for empty experience and goal');
check(C.parseState(/id="picker-state">([\s\S]*?)<\/script>/.exec(html3)[1]).ok, 'empty groups state re-imports');
check(C.parseState(JSON.stringify({ ...st2, version: 3 })).warnings.length === 1, 'newer version still warns');

// ---- legacy sessionStorage memory (memory.ts) and chat memory
const store = new Map();
globalThis.window = { sessionStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) } };
const M = await bundle(join(root, 'src/memory.ts'), 'memory.mjs');
store.set(M.SESSION_KEY, readFileSync(join(fxd, 'session-memory-v1.json'), 'utf8'));
const ls = M.loadSession();
check(ls && ls.input.experience.join() === 'pro' && ls.input.goal.join() === 'deep' && ls.extras.role.join() === 'security engineer' && ls.extras.years.join() === '1 to 3 years' && ls.extras.certs.length === 1, 'legacy sessionStorage memory loads (scalar and string shapes)');
M.saveSession({ memory: C.emptyMemory(), input: multiIn, extras: { keywords: '', role: ['a', 'b'], years: [], certs: [], services: [] } });
const ls2 = M.loadSession();
check(ls2 && ls2.input.goal.join() === 'handson,deep' && ls2.extras.role.join() === 'a,b', 'new sessionStorage memory round trips');
store.set(M.SESSION_KEY, '{"input":{"experience":"god"}}');
check(M.loadSession() === null, 'corrupt memory gives a fresh start');
delete globalThis.window;

// ---- negative control: a validator that accepts anything must make these checks fail
const before = failures;
quiet = true;
const sloppy = (t) => { try { const o = JSON.parse(t); return { ok: true, state: o }; } catch { return { ok: false }; } };
for (const [name, text] of Object.entries(bad)) check(!sloppy(text).ok, `sloppy rejects ${name}`);
const hits = failures - before;
failures = before;
quiet = false;
check(hits >= 8, `negative control did not fail enough (${hits}): the tamper checks are not effective`);

if (failures) { console.log(`state-check: ${failures} failure(s)`); process.exit(1); }
console.log(`state-check: ok (round trip, ${events.length} events rebuilt, ${Object.keys(bad).length} tampered files rejected, ${evil.length} injection strings inert, negative control failed as expected)`);
