// Asserts what a 参照モード snapshot can contain (src/lib/shareRef.ts, Issue #35). Builds a REAL timeline (buildTimeline)
// from fixture data that holds every private kind, then builds the share file exactly like publishShare does
// (buildShareFile) and checks that no private string appears anywhere in the serialized JSON.
// Usage: node scripts/share-check.mjs (runs from npm run build).
import { rolldown } from 'rolldown';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(process.env.RECO_TMP ?? tmpdir(), 'share-'));
const lib = join(root, 'src/lib');
const entry = join(dir, 'entry.ts');
writeFileSync(entry, [
  `export * from '${lib}/shareRef.ts';`,
  `export * from '${lib}/timeline/build.ts';`,
  `export { VENUES } from '${lib}/venues.ts';`,
  `export { toFix } from '${lib}/timeline/locLog.ts';`,
].join('\n'));
const b = await rolldown({ input: entry, platform: 'node', logLevel: 'silent' });
await b.write({ file: join(dir, 's.mjs'), format: 'esm', codeSplitting: false });
const S = await import(pathToFileURL(join(dir, 's.mjs')).href);

let failures = 0;
const ok = (c, m) => { if (!c) { failures++; console.error('FAIL', m); } };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m}: got ${JSON.stringify(a)} want ${JSON.stringify(b)}`);
const at = (iso) => +new Date(iso);
const MIN = 60_000;

// ---------- fixture: one trip day with every kind of private data ----------
const PRIVATE = {
  captionLine: 'SECRET_SUBTITLE_NDA_ROADMAP',
  memo: 'PRIVATE_MEMO_TEXT',
  manualTitle: 'MANUAL_STAY_TITLE',
  manualText: 'MANUAL_STAY_FREE_TEXT',
  conv: 'SECRET_CONV_TITLE',
  partner: 'SECRET_PARTNER_NAME',
  cam: 'SECRET_CAM_QUESTION',
  ask: 'SECRET_ASK_TITLE',
  hiddenSessionSummary: 'SUMMARY_OF_HIDDEN_SESSION',
  hiddenRunSummary: 'SUMMARY_OF_HIDDEN_RUN',
  hiddenSessionTitle: 'HIDDEN_SESSION_TITLE',
  opText: 'SECRET_OPLOG_TEXT',
  hiddenSession2Summary: 'SUMMARY_OF_HIDDEN2',
};
const ev = (o) => ({ id: o.code + '@x', type: 'session', label: 'Breakout session', room: 'Venetian / L1 / Room', source: 'catalog', venueId: 'venetian', ...o });
const events = [
  ev({ code: 'AIM401', id: 'hid', title: PRIVATE.hiddenSessionTitle, titleJa: PRIVATE.hiddenSessionTitle, start: '2026-11-30T09:00:00-08:00', end: '2026-11-30T10:00:00-08:00' }),
  ev({ code: 'DAT201', id: 'hid2', title: 'HIDDEN2_TITLE_NOT_PRIVATE_LIST', start: '2026-11-30T17:00:00-08:00', end: '2026-11-30T18:00:00-08:00' }),
  ev({ code: 'SEC301', id: 'ok', title: 'Public session title', start: '2026-11-30T11:00:00-08:00', end: '2026-11-30T12:00:00-08:00' }),
];
const plans = [
  { eventId: 'hid', status: 'attended', stampedAt: at('2026-11-30T09:02:00-08:00'), via: 'geofence', stampVenue: 'venetian' },
  { eventId: 'hid2', status: 'attended', stampedAt: at('2026-11-30T17:01:00-08:00'), via: 'geofence', stampVenue: 'venetian' },
  { eventId: 'ok', status: 'attended', stampedAt: at('2026-11-30T11:01:00-08:00'), via: 'geofence', stampVenue: 'venetian' },
];
const entries = [
  { id: 'cp1', reportId: 'r', at: at('2026-11-30T09:20:00-08:00'), kind: 'photo', caption: `字幕: ${PRIVATE.captionLine}` },
  { id: 'cp2', reportId: 'r', at: at('2026-11-30T11:20:00-08:00'), kind: 'photo', caption: `字幕：${PRIVATE.captionLine} 2` },
  { id: 'cp3', reportId: 'r', at: at('2026-11-30T13:20:00-08:00'), kind: 'photo', caption: '字幕タブで撮影' },
  { id: 'up1', reportId: 'r', at: at('2026-11-30T11:30:00-08:00'), kind: 'photo', caption: 'USER_TYPED_PHOTO_CAPTION' },
  { id: 'mm1', reportId: 'r', at: at('2026-11-30T11:40:00-08:00'), kind: 'text', text: `${PRIVATE.memo}\nsecond line` },
];
// venetian, wynn, venetian: stays and moves; the session runs are at the venetian
const V = Object.fromEntries(S.VENUES.map((v) => [v.id, v]));
const mk = (ts, v) => S.toFix(ts, V[v].lat, V[v].lng);
const t0 = at('2026-11-30T08:00:00-08:00');
const fixes = [];
for (let i = 0; i <= 24; i++) fixes.push(mk(t0 + i * 5 * MIN, 'venetian')); // 08:00-10:00
for (let i = 27; i <= 36; i++) fixes.push(mk(t0 + i * 5 * MIN, 'wynn')); // 10:15-11:00
for (let i = 39; i <= 52; i++) fixes.push(mk(t0 + i * 5 * MIN, 'venetian')); // 11:15-12:10
const COORD = String(fixes[0].lat);
const cap = (id, iso, end, extra = {}) => ({ id, kind: 'captions', at: at(iso), end: at(end), updatedAt: at(end), done: true, v: 1, data: { lines: 9, ar: false, textSaved: true, ...extra } });
const ops = [
  cap('c-hid', '2026-11-30T09:10:00-08:00', '2026-11-30T09:50:00-08:00', { photoIds: ['cp1'] }),
  cap('c-ok', '2026-11-30T11:10:00-08:00', '2026-11-30T11:50:00-08:00', { photoIds: ['cp2'] }),
  cap('c-hid2', '2026-11-30T17:10:00-08:00', '2026-11-30T17:50:00-08:00'),
  cap('c-loose', '2026-11-30T13:10:00-08:00', '2026-11-30T13:50:00-08:00', { photoIds: ['cp3'] }),
  cap('c-hidden-run', '2026-11-30T14:10:00-08:00', '2026-11-30T14:50:00-08:00'),
  { id: 'v1', kind: 'voice', at: at('2026-11-30T15:00:00-08:00'), updatedAt: at('2026-11-30T15:00:00-08:00'), done: true, v: 1, data: { text: PRIVATE.opText, cmds: [] } },
];
const base = {
  now: at('2026-11-30T20:00:00-08:00'), events, plans, reports: [], entries,
  convSessions: [{ id: 'cv1', startedAt: at('2026-11-30T12:30:00-08:00'), endedAt: at('2026-11-30T12:40:00-08:00'), title: PRIVATE.conv, partner: PRIVATE.partner, langs: [], items: [] }],
  camShots: [{ id: 'cm1', at: at('2026-11-30T12:50:00-08:00'), explain: { question: PRIVATE.cam, text: 'x' } }],
  askThreads: [{ id: 'a1', title: PRIVATE.ask, createdAt: at('2026-11-30T12:55:00-08:00'), updatedAt: at('2026-11-30T12:55:00-08:00'), turns: [] }],
  fixes, ops,
  overrides: [
    { id: 'session:hid', shareHidden: true },
    { id: 'session:hid2', hidden: true },
    { id: 'op:c-hidden-run', shareHidden: true },
    { id: 'manual:m1', manual: { title: PRIVATE.manualTitle, text: PRIVATE.manualText, start: at('2026-11-30T16:00:00-08:00'), end: at('2026-11-30T16:40:00-08:00') } },
  ],
};
const items = S.buildTimeline(base);
const byId = Object.fromEntries(items.map((i) => [i.id, i]));
const shareHiddenIds = new Set(base.overrides.filter((o) => o.shareHidden).map((o) => o.id));
const pool = [
  { id: 'op:c-hid', at: byId['op:c-hid'].start, overview: PRIVATE.hiddenSessionSummary, points: ['p'], notes: [] },
  { id: 'op:c-hid2', at: byId['op:c-hid2'].start, overview: PRIVATE.hiddenSession2Summary, points: [], notes: [] },
  { id: 'op:c-ok', at: byId['op:c-ok'].start, overview: 'SUMMARY_OK_SESSION', points: ['p'], notes: [] },
  { id: 'op:c-loose', at: byId['op:c-loose'].start, overview: 'SUMMARY_OK_LOOSE', points: [], notes: [] },
  { id: 'op:c-hidden-run', at: byId['op:c-hidden-run'].start, overview: PRIVATE.hiddenRunSummary, points: [], notes: [] },
];
const photoUrl = 'data:image/jpeg;base64,/9j/AAAA';
const photos = Object.fromEntries(items.filter((i) => i.kind === 'photo').map((i) => [i.id, photoUrl]));
const ALL_ON = { sessions: true, photos: true, memos: true, summaries: true, places: true };
const ALL_OFF = { sessions: false, photos: false, memos: false, summaries: false, places: false };
const file = (cats) => {
  const summaries = S.filterSummaries(pool, items, shareHiddenIds, cats);
  return S.buildShareFile(items, shareHiddenIds, photos, { title: 't', description: 'd', publishedAt: '2026-12-01T00:00:00.000Z', categories: cats, summaries });
};
const json = (cats) => JSON.stringify(file(cats));
const assertNone = (cats, label, extra = [], allowed = []) => {
  const j = json(cats);
  for (const [k, v] of Object.entries(PRIVATE)) if (!allowed.includes(k)) ok(!j.includes(v), `${label}: private string "${k}" (${v}) is not in the snapshot`);
  for (const v of extra) ok(!j.includes(v), `${label}: "${v}" is not in the snapshot`);
  ok(!j.includes('"lat"') && !j.includes('"lng"') && !j.includes(COORD), `${label}: no coordinates`);
  ok(!j.includes('"ops"') && !j.includes('"refs"') && !j.includes('photoOriginal'), `${label}: no op records or refs`);
};

// ---------- sanity of the fixture: the real build produced every private shape ----------
ok(byId['entry:cp1']?.title.startsWith('字幕:'), 'fixture: caption photo carries the 字幕: caption into the timeline item');
ok(byId['entry:cp1'].text.includes(PRIVATE.captionLine), 'fixture: and into its text');
ok(items.some((i) => i.kind === 'stay' && i.evidence.includes('location')) && items.some((i) => i.kind === 'move'), 'fixture: GPS stay and move exist');
ok(byId['manual:m1']?.kind === 'stay' && byId['manual:m1'].text === PRIVATE.manualText, 'fixture: manual stay with free text exists');
eq(byId['op:c-hid'].sessionId, 'session:hid', 'fixture: the captions run attaches to the session');
ok(items.some((i) => i.kind === 'conv') && items.some((i) => i.kind === 'cam') && items.some((i) => i.kind === 'ask'), 'fixture: conv, cam, ask exist');

// ---------- defaults ----------
eq(S.DEFAULT_CATEGORIES, { sessions: true, photos: true, memos: false, summaries: true, places: false }, 'defaults: memos and places are off');
const def = file(S.DEFAULT_CATEGORIES);
assertNone(S.DEFAULT_CATEGORIES, 'defaults', ['字幕:', '字幕：']);
ok(!def.items.some((i) => i.kind === 'memo' || i.kind === 'stay' || i.kind === 'move'), 'defaults: no memo, stay or move items');
ok(def.items.every((i) => !i.evidence.some((e) => e === 'location' || e === 'stay')), 'defaults: no location evidence');
ok(def.items.filter((i) => i.kind === 'photo').every((i) => !i.placeName && !i.placeId), 'defaults: photos carry no GPS-derived place');
eq(def.items.filter((i) => i.kind === 'photo').map((i) => i.title).sort(), ['USER_TYPED_PHOTO_CAPTION', '写真', '写真', '写真'].sort(), 'defaults: caption-tab photos get the neutral title, a typed caption stays');
ok(def.items.filter((i) => i.kind === 'photo' && i.title === '写真').every((i) => !('text' in i)), 'defaults: neutral photos have no text');
ok(JSON.stringify(def).includes('USER_TYPED_PHOTO_CAPTION'), 'defaults: the caption the owner typed is published');
ok(!def.items.some((i) => i.id === 'session:hid'), 'defaults: shareHidden session is out');
ok(def.items.some((i) => i.id === 'session:ok'), 'defaults: normal session is in');
ok(def.items.every((i) => !('needsConfirm' in i)), 'defaults: needsConfirm is not published');
ok(def.items.filter((i) => i.sessionId).every((i) => def.items.some((s) => s.id === i.sessionId)), 'defaults: no sessionId points to a session that is not in the snapshot');
eq(def.reference.summaries.map((s) => s.overview).sort(), ['SUMMARY_OK_LOOSE', 'SUMMARY_OK_SESSION'], 'defaults: summaries of a hidden session and of a hidden run are out');
ok(def.reference.summaries.every((s) => !('place' in s)), 'defaults: summaries carry no GPS-derived place');

// ---------- everything on: private kinds still out, caption text still out, user-chosen text in ----------
assertNone(ALL_ON, 'all on', ['字幕:', '字幕：'], ['memo', 'manualTitle', 'manualText']);
const on = file(ALL_ON);
ok(JSON.stringify(on).includes(PRIVATE.memo) && JSON.stringify(on).includes(PRIVATE.manualText), 'all on: memo and manual stay text are published when the owner switches them on');
ok(on.items.some((i) => i.kind === 'stay') && on.items.some((i) => i.kind === 'move'), 'all on: stays and moves are published when switched on');
ok(!on.items.some((i) => ['conv', 'cam', 'ask', 'captions', 'voice'].includes(i.kind)), 'all on: conversation, camera, ask and op-log kinds never enter');
eq(on.reference.summaries.map((s) => s.overview).sort(), ['SUMMARY_OK_LOOSE', 'SUMMARY_OK_SESSION'], 'all on: hidden session / hidden run summaries are still out');

// ---------- summaries and the session they belong to ----------
const cand = (hidden, cats) => S.summaryCandidates(items, new Set(hidden), cats).map((i) => i.id).sort();
eq(byId['op:c-hid2'].sessionId, undefined, 'fixture: a run during a timeline-hidden session has no sessionId (hidden sessions are not attachable)');
const nh = items.map((i) => (i.id === 'session:hid2' ? { ...i, hidden: false } : i));
eq(S.summaryCandidates(nh, new Set(), ALL_ON).map((i) => i.id).sort(), ['op:c-hid', 'op:c-hid2', 'op:c-hidden-run', 'op:c-loose', 'op:c-ok'], 'candidates: nothing hidden, all five');
eq(cand([], ALL_ON), ['op:c-hid', 'op:c-hidden-run', 'op:c-loose', 'op:c-ok'], 'candidates: a run during a hidden session is out even without sessionId');
eq(cand(['session:hid'], ALL_ON), ['op:c-hidden-run', 'op:c-loose', 'op:c-ok'], 'candidates: a shareHidden session drops its summary');
eq(cand(['op:c-hidden-run'], ALL_ON), ['op:c-hid', 'op:c-loose', 'op:c-ok'], 'candidates: a shareHidden run drops its own summary');
eq(cand([], { ...ALL_ON, sessions: false }), ['op:c-hidden-run', 'op:c-loose'], 'candidates: with セッション off, summaries of runs inside sessions are dropped');
eq(cand([], { ...ALL_ON, summaries: false }), [], 'candidates: with 字幕の要約 off, none');
const hiddenSessionItems = items.map((i) => (i.id === 'session:ok' ? { ...i, hidden: true } : i));
eq(S.summaryCandidates(hiddenSessionItems, new Set(), ALL_ON).map((i) => i.id).sort(), ['op:c-hid', 'op:c-hidden-run', 'op:c-loose'], 'candidates: a session hidden after attaching drops its summary');
const orphan = items.map((i) => (i.id === 'op:c-ok' ? { ...i, sessionId: 'session:gone' } : i));
ok(!S.summaryCandidates(orphan, new Set(), ALL_ON).some((i) => i.id === 'op:c-ok'), 'candidates: a summary whose session cannot be found is dropped');

// ---------- caption photo detection ----------
const P = (title, text) => ({ kind: 'photo', title, text });
ok(S.isCaptionPhoto(P('字幕: x', '字幕: x')) && S.isCaptionPhoto(P('字幕：x')) && S.isCaptionPhoto(P('字幕タブで撮影')), 'caption photo: the three shapes photoCaption makes');
ok(!S.isCaptionPhoto(P('字幕の話のスライド')) && !S.isCaptionPhoto(P('写真')) && !S.isCaptionPhoto({ kind: 'memo', title: '字幕: x' }), 'caption photo: a typed caption and a memo are not caption photos');

// ---------- preview shows what is published ----------
const photoIds = new Set(items.filter((i) => i.kind === 'photo').map((i) => i.id));
const pv = S.previewEntries(items, shareHiddenIds, S.DEFAULT_CATEGORIES, photoIds, pool);
ok(pv.every((e) => !JSON.stringify(e).includes('字幕:') && !JSON.stringify(e).includes(PRIVATE.captionLine)), 'preview: caption text is not shown as a title either');
ok(pv.some((e) => e.id === 'session:hid' && e.excluded) && pv.some((e) => e.id === 'session:ok' && !e.excluded), 'preview: shareHidden items are listed as excluded, the rest as included');
ok(pv.filter((e) => e.cat === 'photos').every((e) => e.photo), 'preview: photos carry the thumbnail flag');
ok(!pv.some((e) => e.cat === 'memos' || e.cat === 'places'), 'preview: memos and places are not listed while off');
ok(S.previewEntries(items, shareHiddenIds, ALL_ON, photoIds, pool).some((e) => e.cat === 'places') && S.previewEntries(items, shareHiddenIds, ALL_ON, photoIds, pool).some((e) => e.cat === 'memos'), 'preview: they are listed once switched on');
eq(S.previewEntries(items, shareHiddenIds, ALL_OFF, photoIds, pool).length, 0, 'preview: all off lists nothing');
eq(file(ALL_OFF).items.length, 0, 'all off: no items');

if (failures) process.exit(1);
console.log('share-check ok');
