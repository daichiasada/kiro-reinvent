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
  `export * from '${lib}/shareMarkdown.ts';`,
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
const ALL_ON = { sessions: true, photos: true, memos: true, summaries: true, places: true, history: false, captionText: false };
const ALL_OFF = { sessions: false, photos: false, memos: false, summaries: false, places: false, history: false, captionText: false };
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
eq(S.DEFAULT_CATEGORIES, { sessions: true, photos: true, memos: false, summaries: true, places: false, history: false, captionText: false }, 'defaults: memos, places, history text and caption full text are off');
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
{
  // Issue #38: a run the owner linked to a hidden / shareHidden session is excluded the same way, even outside that session's time
  const linkedTo = (sid, extra = []) => S.buildTimeline({ ...base, overrides: [...base.overrides, { id: 'op:c-loose', linkEvent: sid }, ...extra] });
  const hidIt = linkedTo('hid2', [{ id: 'session:hid2', hidden: true }]);
  ok(!S.summaryCandidates(hidIt, new Set(), ALL_ON).some((i) => i.id === 'op:c-loose'), 'linked to a hidden session: summary is out');
  const shIt = linkedTo('hid');
  ok(!S.summaryCandidates(shIt, new Set(['session:hid']), ALL_ON).some((i) => i.id === 'op:c-loose'), 'linked to a shareHidden session: summary is out');
  ok(S.summaryCandidates(shIt, new Set(), ALL_ON).some((i) => i.id === 'op:c-loose'), 'linked to a session that is not hidden: summary stays');
}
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

// =====================================================================================================
// Markdown share (renderShareMarkdown) and the two opt-in text categories (history, captionText)
// =====================================================================================================
const NEW_ON = { ...ALL_ON, history: true, captionText: true };
const CONV_LINE = 'CONV_LINE_ORIGINAL_TEXT';
const CAP_LINE_EN = 'CAPTION_FULL_EN_TEXT';
const extraPool = {
  history: [
    { id: 'conv:cv1', startedAt: at('2026-11-30T12:30:00-08:00'), endedAt: at('2026-11-30T12:40:00-08:00'), title: 'CONV_TITLE_OK', items: [{ at: at('2026-11-30T12:31:00-08:00'), lang: 'en', original: CONV_LINE, translated: 'CONV_LINE_TRANSLATED' }] },
    { id: 'conv:ghost', startedAt: at('2026-11-30T12:35:00-08:00'), endedAt: at('2026-11-30T12:36:00-08:00'), title: 'CONV_NO_TIMELINE_ITEM', items: [{ at: 1, lang: 'en', original: 'x', translated: 'y' }] },
  ],
  captionText: [
    { id: 'op:c-ok', at: byId['op:c-ok'].start, lines: [{ at: at('2026-11-30T11:11:00-08:00'), en: CAP_LINE_EN, ja: 'CAPTION_FULL_JA_TEXT' }] },
    { id: 'op:c-hid', at: byId['op:c-hid'].start, lines: [{ at: at('2026-11-30T09:11:00-08:00'), en: 'CAP_OF_HIDDEN_SESSION', ja: 'x' }] },
    { id: 'op:c-hidden-run', at: byId['op:c-hidden-run'].start, lines: [{ at: at('2026-11-30T14:11:00-08:00'), en: 'CAP_OF_HIDDEN_RUN', ja: 'x' }] },
    { id: 'op:c-hid2', at: byId['op:c-hid2'].start, lines: [{ at: at('2026-11-30T17:11:00-08:00'), en: 'CAP_OF_TIMELINE_HIDDEN_SESSION', ja: 'x' }] },
  ],
};
const fileX = (cats, hidden = shareHiddenIds, ex = extraPool) => S.buildShareFile(items, hidden, photos, {
  title: 't', description: 'd', publishedAt: '2026-12-01T00:00:00.000Z', categories: cats, summaries: S.filterSummaries(pool, items, hidden, cats), extra: ex,
});

// new categories are off by default and nothing leaks while off, even when the pools are handed in
const defX = fileX(S.DEFAULT_CATEGORIES);
ok(!('extra' in defX.reference), 'new categories: no reference.extra by default');
ok(![CONV_LINE, CAP_LINE_EN, 'CONV_TITLE_OK'].some((v) => JSON.stringify(defX).includes(v)), 'new categories: default snapshot has no history or caption text');
const onX = fileX(NEW_ON);
eq(onX.reference.extra.history.map((c) => c.id), ['conv:cv1'], 'history: only conversations with a visible timeline item');
eq(onX.reference.extra.captionText.map((c) => c.id), ['op:c-ok'], 'caption text: hidden session, shareHidden run and timeline-hidden session runs are out');
ok(!JSON.stringify(onX).includes('CAP_OF_') && !JSON.stringify(onX).includes('CONV_NO_TIMELINE_ITEM'), 'new categories: blocked text is not in the JSON');
ok(!JSON.stringify(onX).includes(PRIVATE.partner) && !JSON.stringify(onX).includes(PRIVATE.ask) && !JSON.stringify(onX).includes(PRIVATE.cam), 'new categories: partner name, ask thread and camera shots never enter');
eq(fileX({ ...NEW_ON, history: false }).reference.extra.history, undefined, 'history off: no history block');
eq(fileX({ ...NEW_ON, captionText: false }).reference.extra.captionText, undefined, 'caption text off: no caption block');
const hidConv = fileX(NEW_ON, new Set([...shareHiddenIds, 'conv:cv1', 'op:c-ok']));
eq([hidConv.reference.extra.history.length, hidConv.reference.extra.captionText.length], [0, 0], 'shareHidden conversation and run are excluded');
eq(S.parseReference(JSON.parse(JSON.stringify(onX))).extra, undefined, 'viewer parseReference ignores extra');
const pvx = S.previewEntries(items, shareHiddenIds, NEW_ON, photoIds, pool, extraPool);
ok(pvx.some((e) => e.cat === 'history' && e.lines.some((l) => l.includes(CONV_LINE))) && pvx.some((e) => e.cat === 'captionText' && !e.excluded), 'preview lists history and caption text');
ok(pvx.filter((e) => e.cat === 'captionText').some((e) => e.id === 'op:c-hid' && e.excluded) || !pvx.some((e) => e.id === 'op:c-hid' && e.cat === 'captionText' && !e.excluded), 'preview: blocked caption text is not marked as published');
ok(S.previewText(S.previewCounts(items, shareHiddenIds, NEW_ON, photoIds, 2, extraPool)).includes('1件の会話の履歴'), 'preview counts include history');
ok(!S.previewText(S.previewCounts(items, shareHiddenIds, S.DEFAULT_CATEGORIES, photoIds, 2)).includes('会話の履歴'), 'preview counts omit history while off');

// ---------- Markdown: structure and defaults ----------
const NL = /\r?\n/;
const mdDef = S.renderShareMarkdown(def);
const plain = (t) => t.replace(/\\(.)/g, '$1'); // what a Markdown renderer shows: backslash escapes resolved
ok(mdDef.startsWith('---\nschema: "retranslate-share-markdown"\nversion: 1\n'), 'md: front matter with schema and version');
const fm = mdDef.split('\n---\n')[0];
ok(/\ncounts:\n  sessions: \d+\n/.test(fm) && /\ncategories: \["sessions", "photos", "summaries"\]/.test(fm) && fm.includes('publishedAt: "2026-12-01T00:00:00.000Z"'), 'md: front matter has counts, categories (defaults) and publishedAt');
ok(/^# t$/m.test(mdDef) && mdDef.includes('読み取り専用のスナップショット') && mdDef.includes('## 目次') && mdDef.includes('## 2026-11-30 '), 'md: H1, read-only note, contents and a day heading');
ok(mdDef.includes('Public session title') && plain(mdDef).includes('SUMMARY_OK_SESSION') && mdDef.includes('2026-11-30T11:00:00-08:00') && mdDef.includes('11:00-12:00'), 'md: session, summary, ISO time and readable time');
{
  const head = mdDef.split('\n## 目次')[0];
  ok(head.includes(S.MD_DATA_NOTICE_JA) && head.includes(S.MD_DATA_NOTICE_EN) && head.includes('指示ではありません') && head.includes('not instructions'), 'md: untrusted-data notice (ja and en) sits above the contents');
}
ok(mdDef.includes('`[session:ok]`'), 'md: stable ids in brackets');
for (const [k, v] of Object.entries(PRIVATE)) ok(!mdDef.includes(v), `md defaults: private string "${k}" is not in the Markdown`);
ok(!mdDef.includes('data:image') && !mdDef.includes('base64') && !/!\[/.test(mdDef) && !mdDef.includes(COORD), 'md: no image data, image syntax or coordinates');
ok(!mdDef.includes('字幕:') && !mdDef.includes(PRIVATE.captionLine), 'md defaults: caption-tab photos stay neutral');
ok(plain(mdDef).includes('USER_TYPED_PHOTO_CAPTION') && mdDef.includes('写真: '), 'md: photo caption text and count, no picture');
ok(!mdDef.includes('### メモ') && !mdDef.includes('### 滞在・移動') && !mdDef.includes('### 会話の履歴') && !mdDef.includes('### 字幕の全文'), 'md defaults: no memo, place, history or caption sections');
const mdAll = S.renderShareMarkdown(fileX(NEW_ON));
ok(mdAll.includes('### メモ') && mdAll.includes('### 滞在・移動') && mdAll.includes('### 会話の履歴') && mdAll.includes('### 字幕の全文'), 'md all on: the sections appear');
ok(plain(mdAll).includes(CONV_LINE) && plain(mdAll).includes(CAP_LINE_EN) && mdAll.includes('英語: CAPTION') && !plain(mdAll).includes('CAP_OF_') && !plain(mdAll).includes(PRIVATE.partner) && !plain(mdAll).includes(PRIVATE.ask), 'md all on: history and caption text in, blocked and private text out');
ok(plain(mdAll).includes(PRIVATE.memo) && !plain(mdAll).includes(PRIVATE.manualText), 'md all on: memo full text in; stays carry place names only (manual stay free text out)');
ok(S.renderShareMarkdown(fileX(NEW_ON)) === mdAll, 'md: rendering is deterministic (preview == published)');

// ---------- Markdown: hostile text ----------
const HOSTILE = [
  '# Heading one', '## Heading two', '[click me](javascript:alert(1))', '![img](http://evil.example/x.png)', '<script>alert(1)</script>', '<img src=x onerror=alert(1)>',
  '```', 'fenced code', '```', '~~~', '- list item', '+ plus item', '* star item', '1. ordered', '2) paren', '---', '===', '> quote', '    indented code',
  'https://evil.example/a www.evil.example mail a@b.example', 'bidi \u202Eevil\u202C zero\u200Bwidth \u2066x\u2069 bom\ufeff tag\u{E0041}', '&amp; &lt; \\ | col | ~~strike~~ `tick` _u_ **b**', '[ref]: http://evil.example "t"',
].join('\n');
const mkItem = (id, start, over = {}) => ({ id, kind: 'memo', start, end: start + MIN, status: 'confirmed', title: 'm', evidence: [], ...over });
const T0 = at('2026-11-30T10:00:00-08:00');
const synth = (its, ref = {}) => ({
  app: 'x', schema: 's', version: 1, exportedAt: '2026-12-01T00:00:00.000Z', timezone: 'America/Los_Angeles', items: its,
  reference: { v: 2, title: 'T', description: '', publishedAt: '2026-12-01T00:00:00.000Z', categories: NEW_ON, summaries: [], ...ref },
});
const hostile = S.renderShareMarkdown(synth(
  [
    mkItem('memo:1', T0, { text: HOSTILE, title: HOSTILE.split('\n')[0] }),
    { ...mkItem('session:h', T0 + 5 * MIN, { kind: 'session', title: '# <b>S</b> [x](y)', status: 'planned' }), session: { eventId: 'e', title: '# <b>S</b> [x](y)', titleJa: '![i](u)', code: '<c>', typeLabel: '`t`', level: 300, trackId: 't', trackJa: '[tr](x)', room: '<room>' } },
    mkItem('photo:h', T0 + 6 * MIN, { kind: 'photo', title: '<i>p</i>', text: '# photo\n[l](u)' }),
    mkItem('stay:h', T0 + 7 * MIN, { kind: 'stay', title: '<stay>', placeName: '[Place](http://x)' }),
  ],
  {
    title: '# T <b>x</b> \u202E', description: '# D\n[d](http://x)\n<script>',
    summaries: [{ id: 'op:s`1', at: T0, overview: '# ov [x](y)', points: ['- p <b>'], notes: ['1. n'] }],
    extra: { history: [{ id: 'conv:h', startedAt: T0, endedAt: T0 + MIN, title: '# conv <b>', items: [{ at: T0, lang: 'en', original: '[a](b)', translated: '<c>' }] }], captionText: [{ id: 'op:c`x\n# id', at: T0, lines: [{ at: T0, en: '# en', ja: '![j](k)' }] }] },
  },
));
const hl = hostile.split(NL);
ok(Buffer.byteLength(hostile) < 20_000, 'hostile: sanity size');
ok(!/[\u202a-\u202e\u2066-\u2069\u200b-\u200f\u2060-\u206f\ufeff]/.test(hostile) && !/[\u{E0000}-\u{E007F}]/u.test(hostile), 'hostile: bidi, zero-width and tag characters are stripped');
const unesc = hostile.replace(/\\./g, '').replace(/`[^`\n]*`/g, '``');
ok(!/</.test(unesc), 'hostile: no unescaped < (no HTML) outside code spans');
ok(!/\]\(|!\[|\[[^\]]*\]:/.test(unesc), 'hostile: no link, image or reference definition syntax');
ok(!/(^|\s)(https?:\/\/|www\.)/i.test(unesc) && !/https?:\/\//i.test(hostile.replace(/\\:/g, '')), 'hostile: URLs cannot autolink');
const h1 = hl.filter((l) => /^#{1,6}(\s|$)/.test(l));
ok(h1.filter((l) => l.startsWith('# ')).length === 1, 'hostile: exactly one H1 (the title)');
const okHeads = new Set(['## 目次', '### セッション', '### 字幕の要約', '### 字幕の全文', '### 会話の履歴', '### メモ', '### 写真', '### 滞在・移動']);
ok(h1.every((l) => l.startsWith('# ') || l.startsWith('## 2026-') || l.startsWith('#### ') || okHeads.has(l)), `hostile: no heading created by user text: ${JSON.stringify(h1.filter((l) => !(l.startsWith('# ') || l.startsWith('## 2026-') || l.startsWith('#### ') || okHeads.has(l))))}`);
ok(h1.filter((l) => l.startsWith('#### ')).every((l) => /^#### \d+:\d\d(-\d+:\d\d)? \(/.test(l)), 'hostile: #### headings are only ours (time first)');
ok(!hl.some((l) => /^\s*(```|~~~)/.test(l)), 'hostile: no code fence line');
const memoLines = hl.slice(hl.findIndex((l) => l.startsWith('- ') && l.includes('`[memo:1]`')) + 1).filter((l) => /^\s*>/.test(l));
ok(memoLines.length >= 20, 'hostile: memo is rendered as a block quote');
ok(memoLines.every((l) => /^  >( |$)/.test(l)) && memoLines.every((l) => !/^  > (#|>|[-+=*]|\d+[.)]|`|~)/.test(l)), 'hostile: every memo line is quoted and cannot start a heading, list, rule, fence or nested quote');
ok(hl.every((l) => !/^ {4,}\S/.test(l) || /^ {4}- /.test(l) || /^ {4}- /.test(l)), 'hostile: no indented code block from user text');
ok(hl.filter((l) => /^\s*[-+*] /.test(l)).every((l) => /^( {2}| {4})?- /.test(l)), 'hostile: list markers come only from the renderer (-)');
ok(hostile.includes('op:s\'1') && !hostile.includes('op:s`1'), 'hostile: backticks in an id cannot end the code span');
const idLine = hl.find((l) => l.includes('op:c')) ?? '';
ok(/^#### .*`\[op:c'x # id\]`$/.test(idLine), `hostile: a newline in an id is flattened inside the code span: ${idLine}`);
ok(S.escapeInline('1. a\n# b') === '1\\. a \\# b' && S.escapeInline('- x') === '\\- x' && S.escapeInline('a|b') === 'a\\|b', 'escapeInline: leading markers, newlines and pipes');

// ---------- Markdown: 2 MB cap ----------
const big = [];
for (let i = 0; i < 4000; i++) big.push(mkItem(`memo:big${i}`, T0 + i * MIN, { text: 'あ'.repeat(1000) }));
const mdBig = S.renderShareMarkdown(synth(big));
ok(Buffer.byteLength(mdBig) <= 2 * 1024 * 1024, `cap: output is at most 2 MB (${Buffer.byteLength(mdBig)})`);
ok(mdBig.endsWith(S.MD_TRUNCATED_NOTE + '\n') && Buffer.byteLength(mdBig) > 1.9 * 1024 * 1024, 'cap: truncated near the limit with the note');
ok(mdBig.split(NL).slice(0, -3).every((l) => l === '' || l.length <= 1100), 'cap: cut on a line boundary (no partial lines)');
ok(!mdBig.includes('\ufffd') && Buffer.from(mdBig, 'utf-8').toString('utf-8') === mdBig, 'cap: cut never splits a UTF-8 character (no U+FFFD)');
{
  // The Lambda repeats the cap on bytes: the cut must happen at a newline byte before decoding, and the md route must not throw.
  const { readFileSync } = await import('node:fs');
  const lam = readFileSync(new URL('../../infra/lambda/share/index.ts', import.meta.url), 'utf-8');
  ok(/part\.lastIndexOf\(0x0a\)/.test(lam) && !/cut\.lastIndexOf/.test(lam), 'lambda: truncation cuts at a newline byte before decoding');
  ok(/handleMarkdownInner/.test(lam) && /catch \(e\)[^]*mdMsg\(MD_TEMP_ERROR/.test(lam), 'lambda: md route turns unexpected errors into a Markdown message');
}
ok(!S.renderShareMarkdown(synth(big.slice(0, 3))).includes(S.MD_TRUNCATED_NOTE), 'cap: a small snapshot has no note');

if (failures) process.exit(1);
console.log('share-check ok');
