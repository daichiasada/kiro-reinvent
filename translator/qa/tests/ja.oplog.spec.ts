import { expect, type Page, test } from '@playwright/test';
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { checkLayout, goTab, shot } from './helpers';

// US102-US108: 操作の記録 (字幕・翻訳モード・音声操作・おすすめ・報告書) がタイムラインに並ぶ。
// Seed data is written straight into IndexedDB with the app's real schema (`retranslate`, `retranslate-timeline`,
// `retranslate-oplog`); the app has no test-only entry point. Each test starts from an empty browser context.

const catalog = JSON.parse(readFileSync(path.join(import.meta.dirname, '../../web/src/data/events.json'), 'utf8')) as { events: { id: string; code?: string }[] };
const KEY = catalog.events.find((e) => e.code === 'SNR302' && e.id.includes('2026-11-30'))!.id; // 11/30 9:00-10:00 Venetian
const t = (s: string) => +new Date(`2026-11-30T${s}-08:00`);
const GEN_NO_CACHE = t('08:00:00');
const GEN_CACHED = t('08:05:00');
const GEN_ONLY_CACHE = t('08:10:00');

type Op = { id: string; kind: string; at: number; end?: number; data: object; approx?: boolean };
const ops: Op[] = [
  { id: 'qa-cap1', kind: 'captions', at: t('09:20:00'), end: t('09:50:00'), data: { lines: 3, ar: true, textSaved: true, stability: 'high' } },
  { id: 'qa-tr1', kind: 'translate', at: t('12:00:00'), end: t('12:20:00'), data: { speed: 'fast', earphone: true, heard: 4, replies: 2, convIds: ['qa-op-c1'], reason: 'user' } },
  { id: 'qa-v1', kind: 'voice', at: t('13:00:00'), data: { heard: 'メモ。資料を読む', action: 'saveMemo', actionLabel: 'メモを保存', result: 'executed', reply: 'メモに保存しました。', memoAt: t('13:00:05') } },
  { id: 'qa-v2', kind: 'voice', at: t('13:02:00'), data: { heard: '次のセッションは', action: 'nextSession', actionLabel: '次のセッション', result: 'executed', reply: '次は 15 時から' } },
  { id: 'qa-v3', kind: 'voice', at: t('13:04:30'), data: { heard: 'メモを削除して', action: 'deleteLastMemo', actionLabel: '最後のメモを削除', result: 'cancelled', reply: 'キャンセルしました。' } },
  { id: 'qa-v4', kind: 'voice', at: t('14:00:00'), data: { heard: 'えーと', action: 'unknown', actionLabel: '不明な操作', result: 'failed', reply: 'すみません、分かりませんでした。' } },
  { id: 'qa-rc1', kind: 'reco', at: GEN_NO_CACHE, data: { day: '2026-11-30', generatedAt: GEN_NO_CACHE, interest: 'Security, IAM', cands: 30, titles: ['qa-op セキュリティの基礎', 'qa-op IAM 入門'], ai: true, adopted: 4, model: 'qa-model' } },
  { id: 'qa-rc2', kind: 'reco', at: GEN_CACHED, data: { day: '2026-11-30', generatedAt: GEN_CACHED, interest: 'Data', cands: 30, titles: ['qa-op データ基盤'], ai: false, adopted: 0, error: 'qa-op offline' } },
  { id: 'qa-rp1', kind: 'report', at: t('18:00:00'), data: { op: 'memo', reportId: 'qa-op-r1', title: 'qa-op 出張メモ', template: 'メモの報告書', photoCount: 1, chars: 120 } },
  { id: 'qa-rp2', kind: 'report', at: t('18:10:00'), data: { op: 'draft', title: 're:Invent 2026 出張報告', template: 'タイムライン下書き (AI)', photoCount: 2, period: { from: '2026-11-30', to: '2026-11-30' }, chars: 40, body: '## 概要\nqa-op 下書きの本文である。' } },
  { id: 'qa-rp3', kind: 'report', at: t('18:20:00'), data: { op: 'export', title: 'qa-op 書き出し', template: 'タイムライン書き出し', formats: ['HTML'], photoCount: 0 } },
];

async function waitOplogDb(page: Page) {
  await expect.poll(() => page.evaluate(async () => (await indexedDB.databases()).some((d) => d.name === 'retranslate-oplog'))).toBe(true);
}

/** Opens the timeline once so the app creates its databases, then writes the fixture and reloads. */
async function seed(page: Page, o: { ops?: boolean } = {}) {
  await page.goto('/');
  await goTab(page, 'timeline');
  await expect(page.getByTestId('timeline')).toBeVisible();
  await waitOplogDb(page);
  await page.evaluate(async ({ key, list, withOps, g }) => {
    const open = (name: string) => new Promise<IDBDatabase>((res, rej) => { const q = indexedDB.open(name); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    const put = (db: IDBDatabase, store: string, rows: unknown[]) => new Promise<void>((res, rej) => {
      const tx = db.transaction(store, 'readwrite');
      rows.forEach((r) => tx.objectStore(store).put(r));
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
    const T = (s: string) => +new Date(`2026-11-30T${s}-08:00`);
    const main = await open('retranslate');
    await put(main, 'plans', [{ eventId: key, status: 'attended', stampedAt: T('09:02:00'), via: 'geofence', stampVenue: 'venetian' }]);
    await put(main, 'reports', [
      { id: 'qa-op-r1', title: 'qa-op 出張メモ', createdAt: T('09:00:00'), updatedAt: T('18:00:00'), output: '# qa-op 報告\n本文' },
      { id: 'qa-op-r2', title: 'qa-op 古い報告書', createdAt: T('09:00:00'), updatedAt: T('19:00:00'), output: '# qa-op 古い' },
    ]);
    await put(main, 'entries', [{ id: 'qa-op-m1', reportId: 'qa-op-r1', at: T('13:00:05'), kind: 'text', text: 'qa-op 資料を読む' }]);
    const conv = (id: string, at: number) => ({ id, startedAt: at, endedAt: at + 5 * 60_000, langs: ['en-US', 'ja-JP'], items: [{ at, lang: 'en-US', original: 'qa-op hello', translated: 'qa-op こんにちは' }] });
    await put(main, 'convSessions', [conv('qa-op-c1', T('12:01:00')), conv('qa-op-c2', T('16:00:00'))]);
    const plan = (key: string, at: number) => ({ key, day: '2026-11-30', model: 'qa-model', generatedAt: at, raw: { summary: 'qa-op', picks: [], unknown: [] }, cands: 30 });
    await put(main, 'recoAi', [plan('qa-op-k2', g.cached), plan('qa-op-k3', g.onlyCache)]);
    main.close();
    const tl = await open('retranslate-timeline');
    const fixes: object[] = [];
    for (let ms = T('08:30:00'); ms <= T('10:30:00'); ms += 5 * 60_000) fixes.push({ ts: ms, lat: 36.12117, lng: -115.16965, placeId: 'venetian' });
    await put(tl, 'fixes', fixes);
    tl.close();
    if (withOps) {
      const op = await open('retranslate-oplog');
      await put(op, 'ops', list.map((r: { id: string; at: number; end?: number }) => ({ ...r, updatedAt: r.end ?? r.at, done: true, v: 1 })));
      await put(op, 'texts', [{ id: 'qa-cap1', at: T('09:20:00'), bytes: 300, lines: [{ at: T('09:21:00'), en: 'qa-op welcome to re:Invent', ja: 'qa-op re:Invent へようこそ' }, { at: T('09:22:00'), en: 'qa-op second line', ja: 'qa-op 二行目' }] }]);
      op.close();
    }
  }, { key: KEY, list: ops, withOps: o.ops !== false, g: { cached: GEN_CACHED, onlyCache: GEN_ONLY_CACHE } });
  await page.reload();
  await goTab(page, 'timeline');
  await day(page, '11/30');
}

const day = (page: Page, d: string) => page.getByRole('tab', { name: new RegExp(`^${d}`) }).click();
const rows = (page: Page) => page.getByTestId('tl-item');
const row = (page: Page, text: string | RegExp) => rows(page).filter({ hasText: text }).first();
const sheet = (page: Page) => page.getByTestId('tl-detail');
const closeSheet = (page: Page) => expect(async () => {
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toHaveCount(0, { timeout: 1500 });
}).toPass();
const opDb = (page: Page, fn: 'count' | 'texts') => page.evaluate(async (what) => {
  const db = await new Promise<IDBDatabase>((res, rej) => { const q = indexedDB.open('retranslate-oplog'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
  const n = await new Promise<number>((res) => { const r = db.transaction(what === 'count' ? 'ops' : 'texts').objectStore(what === 'count' ? 'ops' : 'texts').count(); r.onsuccess = () => res(r.result); });
  db.close();
  return n;
}, fn);

test('US102 翻訳モードは 1 つの項目で出て、同じ会話が会話の項目として二重に出ない', async ({ page }) => {
  await seed(page);
  const tr = page.locator('[data-item-id="op:qa-tr1"]');
  await expect(tr).toHaveCount(1);
  await expect(tr).toContainText('翻訳モード (20分)');
  await expect(tr).toContainText('速さ優先');
  await expect(tr).toContainText('イヤホンあり');
  await expect(tr).toContainText('返事 2 件');
  await expect(page.locator('[data-item-id="conv:qa-op-c1"]')).toHaveCount(0);
  await expect(page.locator('[data-item-id="conv:qa-op-c2"]')).toHaveCount(1); // an ordinary conversation stays
  await page.getByTestId('tl-filter-conv').click();
  await expect(rows(page)).toHaveCount(1);
  await page.getByTestId('tl-filter-all').click();
  await tr.getByRole('button').first().click();
  await expect(sheet(page).getByTestId('tl-op-translate')).toContainText('イヤホン');
  await expect(sheet(page).getByTestId('tl-op-open-conv')).toBeVisible();
  await shot(page, 'op01-translate-detail');
});

test('US103 音声操作は 5 分以内の操作が 1 件にまとまり、開くと 1 件ずつ見え、保存したメモへ移れる', async ({ page }) => {
  await seed(page);
  const g = page.locator('[data-item-id="op:voice:qa-v1"]');
  await expect(g).toContainText('音声操作 3 件');
  await expect(page.locator('[data-item-id="op:voice:qa-v4"]')).toContainText('音声操作 1 件'); // 56 min later: its own item
  await expect(rows(page).filter({ hasText: /^.*音声操作/ })).toHaveCount(2);
  await g.getByRole('button').first().click();
  const cmds = sheet(page).getByTestId('tl-op-cmd');
  await expect(cmds).toHaveCount(3);
  await expect(cmds.nth(0)).toContainText('メモ。資料を読む');
  await expect(cmds.nth(0)).toContainText('実行した');
  await expect(cmds.nth(2)).toContainText('取り消した');
  await shot(page, 'op02-voice-detail');
  // The memo the voice command saved stays its own item (no duplicate) and the group links to it.
  await expect(page.locator('[data-item-id="entry:qa-op-m1"]')).toHaveCount(1);
  await sheet(page).getByTestId('tl-op-open-memo').click();
  await expect(sheet(page).getByTestId('tl-detail-title')).toContainText('qa-op 資料を読む');
});

test('US104 おすすめの生成: 上位の候補と方式が出て、保存が残っていれば開け、無ければ理由が出る。保存だけの過去分も出る', async ({ page }) => {
  await seed(page);
  const a = page.locator('[data-item-id="op:qa-rc1"]');
  await expect(a).toContainText('おすすめを作成');
  await expect(a).toContainText('採用 4 件');
  await a.getByRole('button').first().click();
  await expect(sheet(page).getByTestId('tl-op-reco')).toContainText('qa-op セキュリティの基礎');
  await expect(sheet(page).getByTestId('tl-op-reco')).toContainText('Security, IAM');
  await sheet(page).getByTestId('tl-op-open-reco').click();
  await expect(page.getByRole('status').filter({ hasText: 'おすすめの保存は残っていません' })).toBeVisible();
  await closeSheet(page);
  // AI failure is recorded as rules-only, and its plan is still in the cache, so the button goes to イベント.
  const b = page.locator('[data-item-id="op:qa-rc2"]');
  await expect(b).toContainText('ルールのみ');
  await b.getByRole('button').first().click();
  await sheet(page).getByTestId('tl-op-open-reco').click();
  await expect(page.getByTestId('nav-events')).toHaveAttribute('aria-current', 'page');
  // Past generation from the cache only (no log record): built at read time, marked approximate-free but without titles.
  await goTab(page, 'timeline');
  await day(page, '11/30');
  const bf = page.locator(`[data-item-id="op:bf:reco:${GEN_ONLY_CACHE}"]`);
  await expect(bf).toHaveCount(1);
  await bf.getByRole('button').first().click();
  await expect(sheet(page).getByTestId('tl-op-reco')).toContainText('保存されていたプランから復元');
});

test('US105 報告書: メモの報告書・AI 下書き・書き出しが並び、下書きの本文を開ける。古い報告書は推定で出る', async ({ page }) => {
  await seed(page);
  await expect(page.locator('[data-item-id="op:qa-rp1"]')).toContainText('報告書を作成 (メモ)');
  await expect(page.locator('[data-item-id="op:qa-rp3"]')).toContainText('HTML');
  const d = page.locator('[data-item-id="op:qa-rp2"]');
  await expect(d).toContainText('下書き');
  await d.getByRole('button').first().click();
  await expect(sheet(page).getByTestId('tl-op-body')).toContainText('qa-op 下書きの本文である。');
  await closeSheet(page);
  await page.locator('[data-item-id="op:qa-rp1"]').getByRole('button').first().click();
  await sheet(page).getByTestId('tl-op-open-memo-report').click();
  await expect(page.getByTestId('nav-more')).toHaveAttribute('aria-current', 'page');
  // qa-op-r1 already has a log record: no second item. qa-op-r2 has none: backfilled and marked 推定.
  await goTab(page, 'timeline');
  await day(page, '11/30');
  await expect(page.locator('[data-item-id="op:bf:report:qa-op-r1"]')).toHaveCount(0);
  const old = page.locator('[data-item-id="op:bf:report:qa-op-r2"]');
  await expect(old).toHaveCount(1);
  await expect(old).toContainText('推定');
});

test('US106 字幕: 開始から終了までの時間と行数が出て、セッションの中に入り、本文を開ける。場所が付く', async ({ page }) => {
  await seed(page);
  // The 9:00 keynote contains it ("字幕で聞いた (30分)" inside the session card) so the top level has no separate row.
  const session = page.locator(`[data-item-id="session:${KEY}"]`);
  await expect(session.getByTestId('tl-attached').filter({ hasText: '字幕で聞いた (30分)' })).toHaveCount(1);
  await page.getByTestId('tl-filter-usage').click();
  await expect(rows(page)).toHaveCount(2); // captions + translate
  const c = row(page, '字幕で聞いた');
  await expect(c).toContainText('3 行');
  await expect(c).toContainText('The Venetian');
  await c.getByRole('button').first().click();
  await expect(sheet(page).getByTestId('tl-op-text')).toContainText('qa-op re:Invent へようこそ');
  await expect(sheet(page).getByTestId('tl-op-text')).toContainText('qa-op welcome to re:Invent');
  await expect(sheet(page).getByTestId('tl-op-open-subs')).toBeVisible();
  await shot(page, 'op03-captions-detail');
  await sheet(page).getByTestId('tl-op-open-subs').click();
  await expect(page.getByTestId('cap-toggle')).toBeVisible();
});

test('US107 絞り込みと表示の切り替え: 種類のチップで絞れ、操作の記録をまとめて隠せて、再読み込みしても保たれる', async ({ page }) => {
  await seed(page);
  const all = await rows(page).count();
  await page.getByTestId('tl-filter-voice').click();
  await expect(rows(page)).toHaveCount(2);
  await page.getByTestId('tl-filter-reco').click();
  await expect(rows(page)).toHaveCount(3); // 2 logged + 1 from the cache
  await page.getByTestId('tl-filter-report').click();
  await expect(rows(page)).toHaveCount(4); // 3 logged + 1 backfilled
  await page.getByTestId('tl-filter-all').click();
  await expect(rows(page)).toHaveCount(all);
  await shot(page, 'op04-timeline-all');
  await checkLayout(page, 'op-timeline');
  // 360 px wide phones: same layout rules, plus a detail sheet.
  await page.setViewportSize({ width: 360, height: 780 });
  await shot(page, 'op04-timeline-all-360');
  await checkLayout(page, 'op-timeline-360');
  await page.locator('[data-item-id="op:voice:qa-v1"]').getByRole('button').first().click();
  await expect(sheet(page).getByTestId('tl-op-voice')).toBeVisible();
  await shot(page, 'op02-voice-detail-360');
  await closeSheet(page);
  await page.setViewportSize({ width: 412, height: 915 });
  const toggle = page.getByTestId('tl-show-ops');
  await toggle.click();
  await expect(page.locator('[data-kind="voice"], [data-kind="reco"], [data-kind="report"], [data-kind="translate"]')).toHaveCount(0);
  await expect(page.getByTestId('tl-filter-voice')).toHaveCount(0);
  await expect(page.locator('[data-item-id="entry:qa-op-m1"]')).toHaveCount(1); // memos and sessions stay
  await page.reload();
  await goTab(page, 'timeline');
  await day(page, '11/30');
  await expect(page.getByTestId('tl-show-ops')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('[data-kind="voice"]')).toHaveCount(0);
  await page.getByTestId('tl-show-ops').click();
  await expect(page.locator('[data-kind="voice"]')).toHaveCount(2);
});

test('US108 データ管理: 操作の記録と字幕の本文の使用量が分かり、別々に一括削除でき、タイムラインに反映される。記録のスイッチは保たれる', async ({ page }) => {
  await seed(page);
  await goTab(page, 'data');
  await expect(page.getByTestId('data-oplog')).toContainText(/^.*11 件/);
  await expect(page.getByTestId('data-captions')).toContainText('1 回分');
  await expect(page.getByRole('switch', { name: '使った機能をタイムラインに残す' })).toBeChecked();
  await expect(page.getByRole('switch', { name: '字幕の本文も残す' })).toBeChecked();
  await shot(page, 'op05-data');
  await checkLayout(page, 'op-data');
  // Delete the caption text only.
  await page.getByTestId('data-clear-captions').click();
  await page.getByRole('button', { name: 'すべて削除' }).click();
  await expect(page.getByTestId('data-captions')).toContainText('0 回分');
  await expect(page.getByTestId('data-oplog')).toContainText(/11 件/);
  await goTab(page, 'timeline');
  await day(page, '11/30');
  await page.getByTestId('tl-filter-usage').click();
  await row(page, '字幕で聞いた').getByRole('button').first().click();
  await expect(sheet(page).getByTestId('tl-op-notext')).toBeVisible();
  await closeSheet(page);
  // Delete the whole log: logged items go, the memo, conversation and the cache-based items stay.
  await goTab(page, 'data');
  await page.getByTestId('data-clear-oplog').click();
  await page.getByRole('button', { name: 'すべて削除' }).click();
  await expect(page.getByTestId('data-oplog')).toContainText('0 件');
  expect(await opDb(page, 'count')).toBe(0);
  await goTab(page, 'timeline');
  await day(page, '11/30');
  await expect(page.locator('[data-item-id="op:qa-v1"], [data-item-id="op:voice:qa-v1"], [data-item-id="op:qa-tr1"], [data-item-id="op:qa-cap1"]')).toHaveCount(0);
  await expect(page.locator('[data-item-id="conv:qa-op-c1"]')).toHaveCount(1); // without the translate record the conversation shows as usual
  await expect(page.locator('[data-item-id="entry:qa-op-m1"]')).toHaveCount(1);
  // The switch is saved: turn it off, reload, it is still off.
  await goTab(page, 'data');
  await page.getByRole('switch', { name: '使った機能をタイムラインに残す' }).click();
  await page.reload();
  await goTab(page, 'data');
  await expect(page.getByRole('switch', { name: '使った機能をタイムラインに残す' })).not.toBeChecked();
  await expect(page.getByRole('switch', { name: '字幕の本文も残す' })).toBeDisabled();
});

test('US109 記録をオフにすると、字幕を使っても記録されない', async ({ page }) => {
  await seed(page, { ops: false });
  await goTab(page, 'data');
  await page.getByRole('switch', { name: '使った機能をタイムラインに残す' }).click();
  await goTab(page, 'subs');
  await page.getByTestId('cap-toggle').click();
  await expect(page.locator('.status')).toHaveText(/LIVE|接続中/);
  await page.waitForTimeout(1500);
  await page.getByTestId('cap-toggle').click();
  await expect(page.locator('.status')).toHaveText('停止中');
  await page.waitForTimeout(1000);
  expect(await opDb(page, 'count')).toBe(0);
});

test('US110 操作の記録の DB が壊れていても、字幕は動き、タイムラインは他の記録を出す', async ({ page }) => {
  // Every open of retranslate-oplog throws, as with a blocked or corrupted database.
  await page.addInitScript(() => {
    const orig = indexedDB.open.bind(indexedDB);
    indexedDB.open = ((name: string, v?: number) => {
      if (name === 'retranslate-oplog') throw new DOMException('qa: broken', 'InvalidStateError');
      return orig(name, v);
    }) as typeof indexedDB.open;
  });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');
  await goTab(page, 'subs');
  await page.getByTestId('cap-toggle').click();
  await expect(page.locator('.status')).toHaveText(/LIVE|接続中/);
  await page.waitForTimeout(1500);
  await page.getByTestId('cap-toggle').click();
  await expect(page.locator('.status')).toHaveText('停止中');
  await goTab(page, 'timeline');
  await expect(page.getByTestId('timeline')).toBeVisible();
  await expect(page.getByText('タイムラインを読み込めませんでした')).toHaveCount(0);
  await goTab(page, 'data');
  await expect(page.getByTestId('data-oplog')).toContainText('0 件');
  expect(errors, 'no uncaught error from logging').toEqual([]);
});

// ---- US115-US118: export appendix, import safety, AI draft materials, live smokes ----
const download = async (page: Page, testId: string) => {
  const d = page.waitForEvent('download');
  await page.getByTestId(testId).click();
  const dl = await d;
  const out = path.join(path.dirname((await dl.path())!), `${Date.now()}-${dl.suggestedFilename().replace(/[^\w.-]/g, '_')}`);
  copyFileSync((await dl.path())!, out);
  return { path: out, text: readFileSync(out, 'utf8') };
};
/** Today in Las Vegas as the day tab label (items made now sit there). */
const today = () => new Date().toLocaleDateString('en-US', { timeZone: 'America/Los_Angeles', month: 'numeric', day: 'numeric' });
const OPS_RE = /字幕で聞いた|翻訳モード \(|音声操作 \d+ 件|おすすめを作成|報告書を作成/;

test('US115 書き出し: 操作ログを含めるスイッチは初期オフで、オフなら操作ログは一切出ず、オンなら本文と分けた付録に載る', async ({ page }) => {
  await seed(page);
  await page.getByTestId('tl-export-open').click();
  const sw = page.getByTestId('tl-export-ops');
  await expect(sw).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByTestId('tl-export-ops-note')).toContainText('初期設定はオフ');
  await expect(page.getByTestId('tl-export-count')).not.toContainText('操作');
  const off = { html: await download(page, 'tl-export-html'), md: await download(page, 'tl-export-md'), json: await download(page, 'tl-export-json') };
  for (const [k, f] of Object.entries(off)) {
    expect(f.text, `${k} off: no operation log`).not.toMatch(OPS_RE);
    expect(f.text, `${k} off: no appendix`).not.toContain('操作ログ');
  }
  expect(off.json.text).not.toContain('"oplog"');
  expect(off.md.text).toContain('qa-op 資料を読む'); // the body itself is intact
  await sw.click();
  await expect(sw).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('tl-export-ops-note')).toContainText('付録「操作ログ」');
  await shot(page, 'op05-export-ops-on');
  await checkLayout(page, 'op-export');
  await page.setViewportSize({ width: 360, height: 780 });
  await shot(page, 'op05-export-ops-on-360');
  await checkLayout(page, 'op-export-360');
  await page.setViewportSize({ width: 412, height: 915 });
  const on = { html: await download(page, 'tl-export-html'), md: await download(page, 'tl-export-md'), json: await download(page, 'tl-export-json') };
  const at = on.html.text.indexOf('id="oplog"');
  expect(at).toBeGreaterThan(0);
  expect(on.html.text.slice(0, at)).not.toMatch(OPS_RE);
  expect(on.html.text.slice(at)).toContain('字幕で聞いた (30分)');
  expect(on.html.text.slice(at)).toContain('音声操作 3 件');
  expect(on.html.text.slice(at)).not.toContain('qa-op welcome'); // caption body text is never exported
  const m = on.md.text.indexOf('# 付録: 操作ログ');
  expect(m).toBeGreaterThan(0);
  expect(on.md.text.slice(0, m)).not.toMatch(OPS_RE);
  expect(on.md.text.slice(m)).toContain('翻訳モード');
  const j = JSON.parse(on.json.text);
  expect(j.oplog.version).toBe(1);
  expect(j.items.some((i: { kind: string }) => ['captions', 'voice', 'reco', 'report', 'translate'].includes(i.kind))).toBe(false);
  expect(j.oplog.items.length).toBeGreaterThan(5);
  expect(on.json.text).not.toContain('qa-op welcome');
  // Round trip: the imported file shows the same operation items, read only.
  await page.getByTestId('tl-import-file').setInputFiles(on.json.path);
  await expect(page.getByTestId('tl-imported')).toBeVisible();
  await day(page, '11/30');
  await expect(page.locator('[data-kind="voice"]')).toHaveCount(2);
  await expect(page.getByTestId('tl-attached').filter({ hasText: '字幕で聞いた (30分)' })).toHaveCount(1); // inside the keynote, as in the live view
});

test('US116 読み込み: 操作ログに仕込んだスクリプトや壊れた値は実行されず、不正な版・種類・型は理由つきで断る', async ({ page }) => {
  await seed(page);
  await page.getByTestId('tl-export-open').click();
  await page.getByTestId('tl-export-ops').click();
  const good = JSON.parse((await download(page, 'tl-export-json')).text);
  const XSS = '<img src=x onerror="window.__xss=1"><script>window.__xss=2</script>';
  const dir = path.dirname((await download(page, 'tl-export-json')).path);
  const write = (name: string, f: (j: any) => void) => { // eslint-disable-line @typescript-eslint/no-explicit-any
    const j = JSON.parse(JSON.stringify(good));
    f(j);
    const file = path.join(dir, `${name}.json`);
    writeFileSync(file, JSON.stringify(j));
    return file;
  };
  const dialogs: string[] = [];
  page.on('dialog', (d) => { dialogs.push(d.message()); void d.dismiss(); });
  const bad: [string, (j: any) => void, string][] = [ // eslint-disable-line @typescript-eslint/no-explicit-any
    ['ver', (j) => { j.oplog.version = 99; }, '操作ログの版'],
    ['kind', (j) => { j.oplog.items[0].kind = 'session'; }, '操作ログ'],
    ['type', (j) => { j.oplog.items = 'x'; }, '操作ログ'],
    ['big', (j) => { j.oplog.items = Array.from({ length: 5001 }, (_, i) => ({ ...good.oplog.items[0], id: `op:big${i}` })); }, '操作ログが多すぎます'],
  ];
  for (const [name, f, msg] of bad) {
    await page.getByTestId('tl-import-file').setInputFiles(write(name, f));
    await expect(page.getByTestId('tl-export-error')).toContainText(msg);
    await expect(page.getByTestId('tl-imported')).toHaveCount(0);
  }
  await page.getByTestId('tl-import-file').setInputFiles(write('xss', (j) => { j.oplog.items.forEach((i: { title: string; text: string; placeName: string }) => { i.title = XSS; i.text = XSS; i.placeName = XSS; }); }));
  await expect(page.getByTestId('tl-imported')).toBeVisible();
  await day(page, '11/30');
  await expect(page.getByTestId('timeline')).toContainText('<img src=x');
  expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();
  expect(await page.locator('img[src="x"]').count()).toBe(0);
  expect(dialogs).toEqual([]);
});

test('US117 報告書の下書き: 字幕と操作記録を材料にするスイッチは初期オフ。オンのときだけ字幕の本文が AI に渡り、下書きの記録が残る (実 Bedrock)', async ({ page }) => {
  test.setTimeout(240_000);
  await seed(page);
  const bodies: string[] = [];
  await page.route(/bedrock-runtime\..*amazonaws\.com\/model\/[^/]+\/converse/, async (route) => {
    bodies.push(route.request().postData() ?? '');
    await route.continue();
  });
  await page.getByTestId('tl-report-open').click();
  const sw = page.getByTestId('tl-report-useops');
  await expect(sw).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByTestId('tl-report-useops-note')).toContainText('送りません');
  await sw.click();
  await expect(page.getByTestId('tl-report-useops-note')).toContainText('字幕の本文');
  await shot(page, 'op06-report-useops');
  await checkLayout(page, 'op-report');
  await page.getByTestId('tl-report-generate').click();
  await expect(page.getByTestId('tl-report-text')).toBeVisible({ timeout: 120_000 });
  await expect(page.getByTestId('tl-report-generate')).toBeVisible({ timeout: 120_000 });
  expect(bodies.length).toBeGreaterThan(0);
  const sent = bodies.join('\n');
  expect(sent).toContain('操作(字幕を使った)');
  expect(sent).toContain('qa-op re:Invent へようこそ');
  expect(sent).not.toContain('おすすめを作成');
  await expect(page.getByTestId('tl-report-ok').or(page.getByTestId('tl-report-warnings'))).toBeVisible();
  await page.reload();
  await goTab(page, 'timeline');
  await day(page, today());
  // The draft itself became a report item.
  await expect(page.locator('[data-kind="report"]').filter({ hasText: '下書き' }).first()).toBeVisible();
  // Switch off again: no caption text goes out.
  bodies.length = 0;
  await page.getByTestId('tl-report-open').click();
  await expect(page.getByTestId('tl-report-useops')).toHaveAttribute('aria-pressed', 'false');
  await page.getByTestId('tl-report-generate').click();
  await expect(page.getByTestId('tl-report-text')).toBeVisible({ timeout: 120_000 });
  await expect(page.getByTestId('tl-report-generate')).toBeVisible({ timeout: 120_000 });
  expect(bodies.join('\n')).not.toContain('qa-op re:Invent へようこそ');
  expect(bodies.join('\n')).not.toContain('操作(字幕');
});
test('US118 おすすめを実際に生成すると、タイムラインに生成の項目が残る (実 Bedrock)', async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto('/');
  await goTab(page, 'events');
  await expect(page.getByText(/^スタンプ \d+\/\d+$/)).toBeVisible();
  await page.getByTestId('ev-mode-reco').click();
  const form = page.getByTestId('reco-onboarding');
  await expect(form).toBeVisible();
  await form.getByRole('button', { name: 'セキュリティ', exact: true }).first().click();
  await form.getByRole('button', { name: '200', exact: true }).click();
  await form.getByLabel(/^キーワード/).fill('IAM');
  await form.getByRole('button', { name: 'おすすめを見る' }).click();
  await page.getByRole('tab', { name: /12\/2/ }).click();
  await expect(page.getByTestId('reco')).toHaveAttribute('data-ai', /^(ready|used-up|failed|off|empty)$/, { timeout: 60_000 });
  await expect(page.getByTestId('reco-card').first()).toBeVisible();
  await goTab(page, 'timeline');
  // The item sits at the time of generation (today, Las Vegas time), not on the planned day.
  await day(page, today());
  const it = page.locator('[data-kind="reco"]').first();
  await expect(it).toContainText('おすすめを作成');
  await it.getByRole('button').first().click();
  await expect(sheet(page).getByTestId('tl-op-reco')).toContainText('IAM');
  await shot(page, 'op07-reco-live');
  await checkLayout(page, 'op-reco-live');
});
