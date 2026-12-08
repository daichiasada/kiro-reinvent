// Checks the deployed MCP tools against a backup that the app itself wrote (seeded through the app's own backup button).
//   node test/mcp-seeded.mjs   Tokens: MCP_TOKEN_A / MCP_TOKEN_B files (default /projects/sandbox/.scratch/seed-token-{A,B}.txt). Tokens are never printed.
import { readFileSync } from 'node:fs';
const SITE = process.env.SITE_URL ?? 'https://d2bf5zclm989ck.cloudfront.net';
const cfg = await (await fetch(`${SITE}/config.json`)).json();
const tok = (k) => readFileSync(process.env[`MCP_TOKEN_${k}`] ?? `/projects/sandbox/.scratch/seed-token-${k}.txt`, 'utf8').trim();
let id = 0, failed = 0, n = 0;
const check = (name, ok, detail = '') => { n++; if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + detail}`); };
async function call(t, name, args = {}) {
  const r = await fetch(cfg.mcpUrl, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${t}` }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } }) });
  const j = await r.json();
  const text = j.result?.content?.[0]?.text;
  return { status: r.status, j, text, p: text ? JSON.parse(text) : undefined };
}
const A = tok('A'), B = tok('B');
const has = (o, s) => JSON.stringify(o).includes(s);

let r = await call(A, 'get_backup_status'); let p = r.p;
console.log('  status A:', JSON.stringify({ counts: p.counts, photos: p.photos, backupCreatedAt: p.backupCreatedAt, ageHours: p.ageHours }));
check('A status: 1 report, 4 entries, 1 conversation, 1 caption text, 2 photos', p.counts.reports === 1 && p.counts.entries === 4 && p.counts.convSessions === 1 && p.counts.captionTexts === 1 && p.photos === 2, JSON.stringify(p.counts));
check('A status: backupCreatedAt is an ISO time and age is small', /^\d{4}-\d\d-\d\dT/.test(p.backupCreatedAt) && p.ageHours >= 0 && p.ageHours < 3, `${p.backupCreatedAt} ${p.ageHours}`);
const created = p.backupCreatedAt;

r = await call(A, 'list_days'); p = r.p;
console.log('  days A:', JSON.stringify(p.days));
const d = (day) => p.days.find((x) => x.day === day);
check('A days: exactly 2026-12-01 and 2026-12-02', p.days.length === 2 && d('2026-12-01') && d('2026-12-02'), JSON.stringify(p.days));
check('A days: 12-01 has memo x2 (incl. 23:30 LV boundary memo)', d('2026-12-01')?.counts.memo === 2, JSON.stringify(d('2026-12-01')));
check('A days: 12-02 has photo x2, conv x1, op:captions x1', d('2026-12-02')?.counts.photo === 2 && d('2026-12-02')?.counts.conv === 1 && d('2026-12-02')?.counts['op:captions'] === 1, JSON.stringify(d('2026-12-02')));

r = await call(A, 'get_day', { day: '2026-12-01' }); p = r.p;
const memo1 = p.items.find((i) => i.id === 'entry:seedA-e1') ?? p.items.find((i) => String(i.id).includes('seedA-e1'));
const memo2 = p.items.find((i) => String(i.id).includes('seedA-e2'));
console.log('  day 12-01 items:', p.items.map((i) => `${i.id}@${i.startLV}`).join(', '));
check('get_day 12-01: both memos, boundary memo is 23:30 LV, ordered by time', memo1 && memo2 && / 9:30$/.test(memo1.startLV) && /23:30$/.test(memo2.startLV) && p.items.indexOf(memo1) < p.items.indexOf(memo2), JSON.stringify(p.items.map((i) => i.startLV)));
check('get_day 12-01: memo text traces to seed', has(p, 'SEEDA-ALPHA') && has(p, 'SEEDA-BOUNDARY'));
check('get_day carries backupCreatedAt', p.backupCreatedAt === created);

r = await call(A, 'get_day', { day: '2026-12-02' }); p = r.p;
console.log('  day 12-02 items:', p.items.map((i) => `${i.id}@${i.startLV}`).join(', '));
check('get_day 12-02: photo captions, conversation, caption run', has(p, 'SEEDA-PHOTO') && has(p, 'SEEDA-EXPO') && p.items.some((i) => i.kind === 'conv') && p.items.some((i) => i.kind === 'op'), JSON.stringify(p).slice(0, 300));
check('get_day 12-02: photo e3 is 10:10 LV (18:10Z)', p.items.some((i) => String(i.id).includes('seedA-e3') && / 10:10$/.test(i.startLV)));
r = await call(A, 'get_day', { day: '2026-12-02', kinds: ['photo'] });
check('get_day kinds filter returns only photos', r.p.items.length === 2 && r.p.items.every((i) => i.kind === 'photo'), JSON.stringify(r.p.items?.map((i) => i.kind)));
r = await call(A, 'get_day', { day: '2026-12-09' });
check('get_day on an empty day returns no items', Array.isArray(r.p.items) && r.p.items.length === 0, r.text?.slice(0, 200));

r = await call(A, 'search', { query: 'seeda-photo' }); p = r.p;
check('search is case-insensitive and finds the photo caption', p.hits.length === 1 && has(p, 'seedA-e3'), JSON.stringify(p).slice(0, 300));
r = await call(A, 'search', { query: 'Nova' });
check('search finds conversation text', r.p.hits.some((h) => h.kind === 'conv' && has(h, 'seedA-c1')), JSON.stringify(r.p).slice(0, 300));
r = await call(A, 'search', { query: 'agent runtime' });
check('search finds caption text', r.p.hits.some((h) => h.kind === 'captions' && has(h, 'seedA-op1')), JSON.stringify(r.p).slice(0, 300));
r = await call(A, 'search', { query: 'SEEDA', from: '2026-12-02', to: '2026-12-02' });
check('search from/to limits to that LV day (no 12-01 memos)', r.p.hits.length >= 1 && !has(r.p, 'seedA-e1') && !has(r.p, 'seedA-e2'), JSON.stringify(r.p.hits.map((h) => h.id)));
r = await call(A, 'search', { query: 'SEEDA', limit: 2 });
check('search limit=2 gives 2 hits and a cursor', r.p.hits.length === 2 && !!r.p.nextCursor && r.p.total >= 5, `${r.p.hits?.length} total ${r.p.total}`);
r = await call(A, 'search', { query: 'SEEDA', limit: 2, cursor: r.p.nextCursor });
check('search cursor gives the next page', r.p.hits.length >= 1);

r = await call(A, 'get_memo_report'); p = r.p;
check('get_memo_report list: seedA-r1 with 4 entries', p.reports.length === 1 && p.reports[0].id === 'seedA-r1' && p.reports[0].entries === 4, JSON.stringify(p.reports));
r = await call(A, 'get_memo_report', { id: 'seedA-r1' }); p = r.p;
check('get_memo_report id: title, 4 entries in time order, photo flags and captions', p.title === 'SEEDA 出張メモ' && p.entries.length === 4 && p.entries.map((e) => e.id).join() === 'seedA-e1,seedA-e2,seedA-e3,seedA-e4' && p.entries[2].hasPhoto && p.entries[2].caption.includes('SEEDA-PHOTO'), JSON.stringify(p.entries).slice(0, 300));

r = await call(A, 'get_caption_run'); p = r.p;
check('get_caption_run list: seedA-op1 with 3 lines and text', p.runs.length === 1 && p.runs[0].id === 'seedA-op1' && p.runs[0].lines === 3 && p.runs[0].hasText, JSON.stringify(p.runs));
r = await call(A, 'get_caption_run', { id: 'op:seedA-op1' }); p = r.p;
check('get_caption_run id: 3 lines, bilingual, summary present', p.totalLines === 3 && p.lines[0].en.includes('SEEDA-CAPTION') && p.lines[0].ja.includes('キーノート') && p.summary?.overview?.includes('SEEDA-SUMMARY'), JSON.stringify(p).slice(0, 300));
check('get_caption_run line time 9:01 LV (17:01Z)', /9:01$/.test(p.lines[0].atLV), p.lines[0].atLV);

r = await call(A, 'get_conversation'); p = r.p;
check('get_conversation list: seedA-c1, partner Sam, 2 lines', p.conversations.length === 1 && p.conversations[0].id === 'seedA-c1' && p.conversations[0].partner === 'Sam' && p.conversations[0].lines === 2, JSON.stringify(p.conversations));
r = await call(A, 'get_conversation', { id: 'seedA-c1' }); p = r.p;
check('get_conversation id: original and translation in order', p.lines.length === 2 && p.lines[0].original.includes('SEEDA-HELLO') && p.lines[0].translated.includes('Amazon Nova') && p.lines[1].lang === 'ja', JSON.stringify(p.lines));

r = await call(A, 'get_markdown_summary', { day: '2026-12-02' }); p = r.p;
console.log('  markdown 12-02:\n' + p.markdown.split('\n').map((l) => '    ' + l).join('\n'));
check('get_markdown_summary 12-02 lists photos, conversation and caption run', /^# 2026-12-02/.test(p.markdown) && p.markdown.includes('SEEDA-PHOTO') && p.markdown.includes('SEEDA ブースで会話'), p.markdown.slice(0, 300));

// every result states the backup time
let allStamped = true;
for (const [nm, a] of [['get_backup_status', {}], ['list_days', {}], ['get_day', { day: '2026-12-01' }], ['search', { query: 'x' }], ['get_memo_report', {}], ['get_caption_run', {}], ['get_conversation', {}], ['get_markdown_summary', { day: '2026-12-01' }]]) {
  const x = await call(A, nm, a); if (x.p?.backupCreatedAt !== created || !x.p?.backupNote) { allStamped = false; console.log('  not stamped:', nm); }
}
check('all 8 tools return the same backupCreatedAt and a note', allStamped);

// user B: own data only
r = await call(B, 'get_backup_status'); p = r.p;
check('B status: 1 report, 2 entries, no conversations, 0 photos', p.counts.reports === 1 && p.counts.entries === 2 && (p.counts.convSessions ?? 0) === 0 && p.photos === 0, JSON.stringify(p.counts));
check('B backupCreatedAt differs from A', p.backupCreatedAt !== created, p.backupCreatedAt);
r = await call(B, 'list_days'); check('B days: only 2026-12-01', r.p.days.length === 1 && r.p.days[0].day === '2026-12-01', JSON.stringify(r.p.days));
r = await call(B, 'search', { query: 'SEEDA' }); check('B cannot find A data by search', r.p.hits.length === 0 && r.p.total === 0, JSON.stringify(r.p).slice(0, 200));
r = await call(B, 'search', { query: 'SEEDB' }); check('B finds its own 2 memos', r.p.hits.length === 2 && !has(r.p, 'seedA'), JSON.stringify(r.p).slice(0, 200));
r = await call(B, 'get_memo_report', { id: 'seedA-r1' }); check('B asking for A report id gets not found', !!r.j.result?.isError || !!r.j.error, r.text?.slice(0, 200) ?? JSON.stringify(r.j).slice(0, 200));
r = await call(B, 'get_conversation', { id: 'seedA-c1' }); check('B asking for A conversation id gets not found', !!r.j.result?.isError || !!r.j.error, r.text?.slice(0, 200) ?? JSON.stringify(r.j).slice(0, 200));
r = await call(B, 'get_caption_run', { id: 'seedA-op1' }); check('B asking for A caption run id gets not found', !!r.j.result?.isError || !!r.j.error, r.text?.slice(0, 200) ?? JSON.stringify(r.j).slice(0, 200));
r = await call(B, 'get_day', { day: '2026-12-02' }); check('B day 12-02 is empty', r.p.items.length === 0, JSON.stringify(r.p).slice(0, 200));
console.log(failed ? `FAILED ${failed}` : 'ALL OK', `(${n} checks)`);
process.exit(failed ? 1 : 0);
