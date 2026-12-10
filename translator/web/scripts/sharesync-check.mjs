// Asserts what the 同期するReadOnly共有 projection (src/lib/shareSync/project.ts) can contain. Builds a REAL timeline
// (buildTimeline) from fixture data holding hidden items, a hidden captions run with a summary, a trashed photo, a
// conversation and a manual stay, then checks the serialized projection for PRIVATE marker strings.
// Usage: node scripts/sharesync-check.mjs (runs from npm run build).
import { rolldown } from 'rolldown';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(process.env.RECO_TMP ?? tmpdir(), 'sharesync-'));
const lib = join(root, 'src/lib');
const entry = join(dir, 'entry.ts');
writeFileSync(entry, [
  `export * from '${lib}/shareSync/project.ts';`,
  `export * from '${lib}/shareSync/schema.ts';`,
  `export * from '${lib}/timeline/build.ts';`,
].join('\n'));
const b = await rolldown({ input: entry, platform: 'node', logLevel: 'silent' });
await b.write({ file: join(dir, 's.mjs'), format: 'esm', codeSplitting: false });
const S = await import(pathToFileURL(join(dir, 's.mjs')).href);

let failures = 0;
const ok = (c, m) => { if (!c) { failures++; console.error('FAIL', m); } };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m}: got ${JSON.stringify(a)} want ${JSON.stringify(b)}`);
const at = (iso) => +new Date(iso);

const PRIVATE = {
  hiddenSessionTitle: 'HIDDEN_SESSION_TITLE',
  hiddenSummary: 'SUMMARY_OF_HIDDEN_SESSION_RUN',
  hiddenCaptionText: 'HIDDEN_CAPTION_FULL_TEXT',
  hiddenCaptionPhoto: 'HIDDEN_CAPTION_PHOTO_NOTE',
  hiddenMemo: 'HIDDEN_MEMO_TEXT',
  trashPhoto: 'TRASHED_PHOTO_CAPTION',
  trashHash: 'trashhash0000',
};
const ev = (o) => ({ id: o.code + '@x', type: 'session', label: 'Breakout session', room: 'Venetian / L1 / Room', source: 'catalog', venueId: 'venetian', ...o });
const events = [
  ev({ code: 'AIM401', id: 'hid', title: PRIVATE.hiddenSessionTitle, start: '2026-11-30T09:00:00-08:00', end: '2026-11-30T10:00:00-08:00' }),
  ev({ code: 'SEC301', id: 'ok', title: 'Public session title', start: '2026-11-30T11:00:00-08:00', end: '2026-11-30T12:00:00-08:00' }),
  ev({ code: 'SHR101', id: 'sh', title: 'SHAREHIDDEN_ONLY_TITLE', start: '2026-12-01T11:00:00-08:00', end: '2026-12-01T12:00:00-08:00' }),
];
const plans = events.map((e) => ({ eventId: e.id, status: 'attended', stampedAt: at(e.start) + 120000, via: 'geofence', stampVenue: 'venetian' }));
const entries = [
  { id: 'cp1', reportId: 'r', at: at('2026-11-30T09:20:00-08:00'), kind: 'photo', caption: PRIVATE.hiddenCaptionPhoto },
  { id: 'up1', reportId: 'r', at: at('2026-11-30T11:30:00-08:00'), kind: 'photo', caption: 'USER_PHOTO_CAPTION' },
  { id: 'tr1', reportId: 'r', at: at('2026-11-30T11:35:00-08:00'), kind: 'photo', caption: PRIVATE.trashPhoto },
  { id: 'mm1', reportId: 'r', at: at('2026-11-30T11:40:00-08:00'), kind: 'text', text: PRIVATE.hiddenMemo },
  { id: 'mm2', reportId: 'r', at: at('2026-11-30T11:45:00-08:00'), kind: 'text', text: 'VISIBLE_MEMO' },
];
const cap = (id, s, e, extra = {}) => ({ id, kind: 'captions', at: at(s), end: at(e), updatedAt: at(e), done: true, v: 1, data: { lines: 9, ar: false, textSaved: true, ...extra } });
const ops = [
  cap('c-hid', '2026-11-30T09:10:00-08:00', '2026-11-30T09:50:00-08:00', { photoIds: ['cp1'] }),
  cap('c-ok', '2026-11-30T11:10:00-08:00', '2026-11-30T11:50:00-08:00'),
];
const base = {
  now: at('2026-12-02T20:00:00-08:00'), events, plans, reports: [], entries,
  convSessions: [{ id: 'cv1', startedAt: at('2026-11-30T12:30:00-08:00'), endedAt: at('2026-11-30T12:40:00-08:00'), title: 'VISIBLE_CONV', langs: [], items: [] }],
  camShots: [], askThreads: [], fixes: [], ops,
  overrides: [
    { id: 'session:hid', hidden: true },
    { id: 'op:c-hid', hidden: true },
    { id: 'entry:mm1', hidden: true },
    { id: 'session:sh', shareHidden: true },
    { id: 'manual:m1', manual: { title: 'MANUAL_STAY', text: 'MANUAL_TEXT', start: at('2026-12-01T16:00:00-08:00'), end: at('2026-12-01T16:40:00-08:00') } },
  ],
};
const items = S.buildTimeline(base);
const byId = Object.fromEntries(items.map((i) => [i.id, i]));
ok(byId['session:hid']?.hidden === true, 'fixture: hidden session is flagged');
ok(byId['op:c-hid']?.hidden === true, 'fixture: hidden captions run is flagged');
ok(byId['op:c-hid'] && byId['entry:cp1'], 'fixture: hidden run and its photo exist');
ok(byId['entry:tr1'], 'fixture: photo that the caller reports as trashed exists');

const summaries = new Map([
  ['op:c-hid', { overview: PRIVATE.hiddenSummary, points: [], notes: [] }],
  ['op:c-ok', { overview: 'SUMMARY_OK', points: ['p'], notes: [] }],
]);
const captionText = new Map([
  ['op:c-hid', [{ at: 1, en: PRIVATE.hiddenCaptionText, ja: 'x' }]],
  ['op:c-ok', [{ at: 1, en: 'CAPTION_OK', ja: 'x' }]],
]);
const convs = new Map([['cv1', { id: 'cv1', startedAt: 1, endedAt: 2, title: 'VISIBLE_CONV', items: [{ at: 1, lang: 'en', original: 'CONV_LINE', translated: 'x' }] }]]);
const photos = new Map([['entry:up1', 'okhash1111'], ['entry:tr1', PRIVATE.trashHash], ['entry:cp1', 'hiddenphoto22']]);
const input = { syncId: 'sync-1', syncedAt: '2026-12-02T00:00:00.000Z', items, trashIds: new Set(['entry:tr1']), summaries, captionText, convs, photos };
const P = S.buildProjection(input);
const json = JSON.stringify(P);
const all = Object.values(P.days).flatMap((d) => d.items);
const ids = new Set(all.map((i) => i.id));

for (const [k, v] of Object.entries(PRIVATE)) ok(!json.includes(v), `private "${k}" (${v}) is not in the projection`);
ok(!json.includes('"ops"') && !json.includes('"refs"') && !json.includes('"lat"') && !json.includes('"lng"') && !json.includes('photoOriginal'), 'no ops, refs, coordinates, originals');
ok(!json.includes('hiddenphoto22'), 'photo of a hidden captions run is dropped');
ok(!ids.has('session:hid') && !ids.has('op:c-hid') && !ids.has('entry:cp1') && !ids.has('entry:mm1') && !ids.has('entry:tr1'), 'hidden, hidden-session children and trash are out');
ok(ids.has('session:ok') && ids.has('op:c-ok') && ids.has('entry:up1') && ids.has('entry:mm2') && ids.has('conv:cv1') && ids.has('manual:m1'), 'visible items stay');
ok(ids.has('session:sh') && json.includes('SHAREHIDDEN_ONLY_TITLE'), 'shareHidden is ignored for the new share');
ok(json.includes('SUMMARY_OK') && json.includes('CAPTION_OK') && json.includes('CONV_LINE') && json.includes('okhash1111'), 'visible derived data stays');
eq(P.manifest.photos, ['okhash1111'], 'manifest lists only visible photos');
eq(P.manifest.days.map((d) => d.date), ['2026-11-30', '2026-12-01'], 'day split');
eq(P.manifest.period, { from: '2026-11-30', to: '2026-12-01' }, 'period');
ok(P.manifest.days.every((d) => d.file === `days/${d.date}.json`), 'day file paths');
for (const i of all) {
  for (const a of i.attachments) ok(ids.has(a), `attachment ${a} of ${i.id} exists in the projection`);
  if (i.sessionId) ok(ids.has(i.sessionId), `sessionId of ${i.id} exists`);
}
eq(JSON.stringify(S.buildProjection(input)), json, 'deterministic');
// trash alone (not flagged hidden) must drop the item
ok(!JSON.stringify(S.buildProjection({ ...input, trashIds: new Set(['entry:up1']) })).includes('USER_PHOTO_CAPTION'), 'trashIds drops an otherwise visible item');
// size cap: a huge caption text is dropped and flagged
const big = new Map([['op:c-ok', [{ at: 1, en: 'x'.repeat(S.MAX_DAY_CHARS + 10), ja: '' }]]]);
const T = S.buildProjection({ ...input, captionText: big });
ok(T.days['2026-11-30'].truncated === true && T.manifest.days[0].truncated === true && !JSON.stringify(T).includes('xxxxxxxxxx'), 'oversized day is truncated and flagged');

// direct rule: a child pointing at a hidden parent, and a captions run linked to a hidden session, are excluded
const mini = (id, o = {}) => ({ id, kind: 'memo', start: at('2026-11-30T10:00:00-08:00'), end: at('2026-11-30T10:00:00-08:00'), status: 'confirmed', title: id, refs: [], attachments: [], evidence: [], ...o });
const ex = S.excludedIds([mini('session:p', { kind: 'session', hidden: true }), mini('child', { sessionId: 'session:p' }), mini('run', { kind: 'captions', linked: { session: { eventId: 'p' }, guess: true } }), mini('free')]);
ok(ex.has('child') && ex.has('run') && ex.has('session:p') && !ex.has('free'), 'children of a hidden session are excluded');

if (failures) { console.error(`${failures} failure(s)`); process.exit(1); }
console.log('sharesync-check ok');
