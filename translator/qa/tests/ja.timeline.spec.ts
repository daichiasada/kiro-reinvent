import { expect, type Page, test } from '@playwright/test';
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { checkLayout, goTab, shot, storeCount, trackMedia } from './helpers';

// US88-US99: タイムライン (いつ・どこで・何をしたか)。Seed data is written straight into IndexedDB with the app's real schema
// (stores of `retranslate` and `retranslate-timeline`); the app has no test-only entry point. Each test starts from an empty browser context.

const photoFile = path.join(import.meta.dirname, '../media/menu.png');
const png64 = readFileSync(photoFile).toString('base64');
const catalog = JSON.parse(readFileSync(path.join(import.meta.dirname, '../../web/src/data/events.json'), 'utf8')) as { events: { id: string; code?: string }[] };
const eid = (code: string) => catalog.events.find((e) => e.code === code && e.id.includes('2026-11-30'))!.id;
const KEY = eid('SNR302'); // 11/30 9:00-10:00 Venetian
const WS = eid('DVT409-R'); // 11/30 15:00-17:00 Caesars Forum workshop
const LATE = '2026-11-26'; // a planned session whose end has already passed
const at = (iso: string) => +new Date(iso);

const VENETIAN = { lat: 36.12117, lng: -115.16965, id: 'venetian' };
const FORUM = { lat: 36.11837, lng: -115.16628, id: 'caesars-forum' };
const LUXOR = { lat: 36.0957, lng: -115.176, id: 'luxor' };

/** Opens the tab once so the app creates both databases, then writes the fixture and reloads. */
async function seed(page: Page) {
  await page.goto('/');
  await goTab(page, 'timeline');
  await expect(page.getByTestId('timeline')).toBeVisible();
  await page.evaluate(async ({ b64, key, ws, late, spots }) => {
    const blob = () => fetch(`data:image/png;base64,${b64}`).then((r) => r.blob());
    const open = (name: string) => new Promise<IDBDatabase>((res, rej) => { const q = indexedDB.open(name); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    const put = (db: IDBDatabase, store: string, rows: unknown[]) => new Promise<void>((res, rej) => {
      const tx = db.transaction(store, 'readwrite');
      rows.forEach((r) => tx.objectStore(store).put(r));
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
    const t = (s: string) => +new Date(s);
    const main = await open('retranslate');
    const photo = await blob();
    await put(main, 'reports', [{ id: 'qa-tl-r1', title: 'qa-tl 出張メモ', createdAt: t('2026-11-30T09:00:00-08:00'), updatedAt: t('2026-11-30T17:00:00-08:00') }]);
    const e = (id: string, iso: string, extra: object) => ({ id, reportId: 'qa-tl-r1', at: t(iso), ...extra });
    await put(main, 'entries', [
      e('qa-tl-m1', '2026-11-30T09:30:00-08:00', { kind: 'text', text: '基調の要点: エージェントの運用が主題。qa-tl-memo-1' }),
      e('qa-tl-p1', '2026-11-30T09:40:00-08:00', { kind: 'photo', photo, caption: 'スライド qa-tl-photo-1' }),
      e('qa-tl-m2', '2026-11-30T15:20:00-08:00', { kind: 'text', text: 'ワークショップのハマりどころ。qa-tl-memo-2' }),
      e('qa-tl-m3', '2026-11-30T18:30:00-08:00', { kind: 'text', text: '夜に考えたこと。qa-tl-memo-3' }),
    ]);
    const ev = { id: 'qa-tl-user-1', title: 'qa-tl 予定のみのセッション', start: `${late}T10:00:00-08:00`, end: `${late}T11:00:00-08:00`, venueId: 'venetian', room: 'Room 1', type: 'session', source: 'user' };
    await put(main, 'events', [ev]);
    await put(main, 'plans', [
      { eventId: key, status: 'attended', stampedAt: t('2026-11-30T09:02:00-08:00'), via: 'geofence', stampVenue: 'venetian' },
      { eventId: ws, status: 'attended', stampedAt: t('2026-11-30T15:05:00-08:00'), via: 'geofence', stampVenue: 'caesars-forum' },
      { eventId: 'qa-tl-user-1', status: 'planned' },
    ]);
    // A photo taken at Wynn while no location was recorded: shown as an inferred stay.
    await put(main, 'camShots', [{ id: 'qa-tl-c1', at: t('2026-11-30T12:00:00-08:00'), image: photo, thumb: photo, width: 8, height: 8, boxes: [], venue: 'Wynn' }]);
    main.close();

    const tl = await open('retranslate-timeline');
    const fixes: object[] = [];
    const run = (from: string, to: string, p: { lat: number; lng: number; id: string }) => {
      for (let ms = t(from); ms <= t(to); ms += 5 * 60_000) fixes.push({ ts: ms, lat: p.lat, lng: p.lng, placeId: p.id });
    };
    run('2026-11-30T08:30:00-08:00', '2026-11-30T10:00:00-08:00', spots.venetian);
    // gap: the screen was off from 10:00 to 14:50
    run('2026-11-30T14:50:00-08:00', '2026-11-30T17:10:00-08:00', spots.forum);
    run('2026-11-30T18:00:00-08:00', '2026-11-30T20:00:00-08:00', spots.luxor);
    await put(tl, 'fixes', fixes);
    tl.close();
  }, { b64: png64, key: KEY, ws: WS, late: LATE, spots: { venetian: VENETIAN, forum: FORUM, luxor: LUXOR } });
  await page.reload();
  await goTab(page, 'timeline');
}

const day = (page: Page, d: string) => page.getByRole('tab', { name: new RegExp(`^${d}`) }).click();
const rows = (page: Page) => page.getByTestId('tl-item');
const row = (page: Page, text: string | RegExp) => rows(page).filter({ hasText: text }).first();
const sheet = (page: Page) => page.getByTestId('tl-detail');
const closeSheet = (page: Page) => expect(async () => {
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('tl-detail')).toHaveCount(0, { timeout: 1500 });
}).toPass({ timeout: 15_000 });
const download = async (page: Page, testId: string) => {
  const d = page.waitForEvent('download');
  await page.getByTestId(testId).click();
  const dl = await d;
  const name = dl.suggestedFilename();
  // keep the real extension so the browser renders the file the way a user's would
  const out = path.join(path.dirname((await dl.path())!), `${Date.now()}-${name.replace(/[^\w.-]/g, '_')}`);
  copyFileSync((await dl.path())!, out);
  return { path: out, name };
};

test('US88 タイムライン: 日ごとに、時刻順に、場所とセッションが並ぶ (ラスベガス時間)', async ({ page }) => {
  await seed(page);
  await day(page, '11/30');
  await expect(rows(page).first()).toBeVisible();
  const texts = await rows(page).allInnerTexts();
  const idx = (s: string | RegExp) => texts.findIndex((t) => (typeof s === 'string' ? t.includes(s) : s.test(t)));
  // morning at the Venetian (stay 8:30) -> keynote-like session 9:00 -> Wynn photo (inferred) -> workshop 15:00 -> Luxor evening
  expect(idx('The Venetian / Palazzo')).toBeGreaterThanOrEqual(0);
  expect(idx('SNR302')).toBeGreaterThan(idx('The Venetian / Palazzo'));
  expect(idx('Wynn')).toBeGreaterThan(idx('SNR302'));
  expect(idx('DVT409-R')).toBeGreaterThan(idx('Wynn'));
  expect(idx('Luxor')).toBeGreaterThan(idx('DVT409-R'));
  // times are Las Vegas times whatever the phone's zone is
  await expect(row(page, 'SNR302').locator('.tl-time')).toContainText('9:00');
  await expect(row(page, 'DVT409-R').locator('.tl-time')).toContainText('15:00');
  await expect(row(page, 'SNR302')).toHaveAttribute('data-status', 'confirmed');
  await expect(page.getByTestId('tl-gaps')).toContainText('10:00 - 14:50');
  await checkLayout(page, 'timeline-day');
  await shot(page, '90-timeline-day');
});

test('US89 日本時間を併記できる', async ({ page }) => {
  await seed(page);
  await day(page, '11/30');
  await expect(row(page, 'SNR302').locator('.tl-time')).not.toContainText('JST');
  await page.getByTestId('tl-tz-both').click();
  await expect(row(page, 'SNR302').locator('.tl-time')).toContainText('JST 2:00');
  await expect(row(page, 'DVT409-R').locator('.tl-time')).toContainText('JST 8:00');
});

test('US90 セッションの詳細: 概要・公式リンク・付いたメモと写真が分かる', async ({ page }) => {
  await seed(page);
  await day(page, '11/30');
  await expect(row(page, 'SNR302').getByTestId('tl-attached')).toHaveCount(2);
  await row(page, 'SNR302').getByRole('button').first().click();
  const s = page.getByTestId('tl-session');
  await expect(s).toContainText('SNR302');
  await expect(s).toContainText('L300');
  await expect(s).toContainText('Venetian');
  await expect(s).toContainText('スタンプ');
  await expect(page.getByTestId('tl-source')).toHaveAttribute('href', /search=SNR302/);
  await expect(page.getByTestId('tl-kid')).toHaveCount(2);
  await expect(sheet(page).getByText('qa-tl-memo-1')).toBeVisible();
  // Thumbnails render only near the viewport (Photo in TimelineParts.tsx); the old-item 自分の記録 button can push the row below the fold.
  await sheet(page).locator('.tl-kid-photo').first().scrollIntoViewIfNeeded();
  await expect(sheet(page).locator('img.tl-kid-photo')).toBeVisible();
  await checkLayout(page, 'timeline-session-412');
  await shot(page, '91-timeline-session');
  await page.setViewportSize({ width: 360, height: 780 });
  await checkLayout(page, 'timeline-session-360');
  await shot(page, '92-timeline-session-360');
});

test('US91 写真を拡大でき、種類で絞り込める', async ({ page }) => {
  await seed(page);
  await day(page, '11/30');
  await page.getByTestId('tl-filter-photo').click();
  await expect(rows(page)).toHaveCount(2); // memo photo + camera shot
  await expect(rows(page).locator('img.tl-photo')).toHaveCount(2);
  await row(page, 'qa-tl-photo-1').getByRole('button').first().click();
  const big = page.getByTestId('tl-photo-big');
  await expect(big).toBeVisible();
  expect(await big.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0)).toBe(true);
  // The photo opens in the zoom viewer (US136).
  await page.getByTestId('tl-detail').getByTestId('zoom-open').click();
  await expect(page.locator('dialog.astryx-lightbox')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('dialog.astryx-lightbox')).toHaveCount(0);
  await closeSheet(page);
  await page.getByTestId('tl-filter-memo').click();
  await expect(rows(page)).toHaveCount(3);
  await page.getByTestId('tl-filter-session').click();
  await expect(rows(page)).toHaveCount(2);
  await page.getByTestId('tl-filter-move').click();
  await expect(rows(page).first()).toContainText(/滞在|会場|Venetian|Luxor|Forum|Wynn|移動/);
  await page.getByTestId('tl-filter-conv').click();
  await expect(page.getByTestId('tl-empty')).toBeVisible();
  await checkLayout(page, 'timeline-empty-filter');
});

test('US92 位置の記録がない時間は、写真の場所から推定した滞在として薄く出る', async ({ page }) => {
  await seed(page);
  await day(page, '11/30');
  const inferred = page.locator('[data-testid=tl-item][data-status=inferred]');
  await expect(inferred).toHaveCount(1);
  await expect(inferred.first()).toContainText('推定');
  await expect(inferred.first()).toContainText('Wynn');
  await shot(page, '93-timeline-inferred');
});

test('US93 予定のままのセッションは「参加しましたか?」と聞き、1 タップで参加済みにする', async ({ page }) => {
  await seed(page);
  await day(page, '11/26');
  const r = row(page, 'qa-tl 予定のみのセッション');
  await expect(r).toHaveAttribute('data-status', 'planned');
  await expect(r.getByTestId('tl-confirm')).toContainText('参加しましたか?');
  await r.getByTestId('tl-attended').click();
  await expect(r).toHaveAttribute('data-status', 'confirmed');
  await expect(r.getByTestId('tl-confirm')).toHaveCount(0);
  await goTab(page, 'events');
  await page.getByRole('tab', { name: /11\/26/ }).count(); // the events tab keeps its own day list
});

test('US94 メモの編集、時刻の修正、非表示、紐付けの解除と付け替え、削除、ここにいた', async ({ page }) => {
  await seed(page);
  await day(page, '11/30');
  // edit the memo text
  await page.getByTestId('tl-filter-memo').click();
  await row(page, 'qa-tl-memo-2').getByRole('button').first().click();
  await page.getByTestId('tl-edit-text').fill('編集後のメモ qa-tl-edited');
  await page.getByTestId('tl-edit-save').click();
  await expect(page.getByText('保存しました').first()).toBeVisible();
  await closeSheet(page);
  await expect(row(page, 'qa-tl-edited')).toBeVisible();
  // fix the time (memo 3 at 18:30 -> 18:45)
  await row(page, 'qa-tl-memo-3').getByRole('button').first().click();
  await page.getByTestId('tl-time-start').fill('18:45');
  await page.getByTestId('tl-time-save').click();
  await closeSheet(page);
  await expect(row(page, 'qa-tl-memo-3').locator('.tl-time')).toContainText('18:45');
  // hide, then show again
  await row(page, 'qa-tl-memo-3').getByRole('button').first().click();
  await page.getByTestId('tl-hide').click();
  await expect(row(page, 'qa-tl-memo-3')).toHaveCount(0);
  await page.getByTestId('tl-show-hidden').click();
  await expect(row(page, 'qa-tl-memo-3')).toHaveClass(/is-hidden/);
  await row(page, 'qa-tl-memo-3').getByRole('button').first().click();
  await page.getByTestId('tl-unhide').click();
  await closeSheet(page);
  await expect(row(page, 'qa-tl-memo-3')).not.toHaveClass(/is-hidden/);
  // detach memo 1 from its session: it becomes a row of its own
  await page.getByTestId('tl-filter-all').click();
  await row(page, 'SNR302').getByRole('button').first().click();
  await page.getByTestId('tl-detach').first().click();
  await expect(page.getByTestId('tl-kid')).toHaveCount(1);
  await closeSheet(page);
  await expect(row(page, 'qa-tl-memo-1')).toBeVisible();
  // attach it again to the workshop
  await row(page, 'qa-tl-memo-1').getByRole('button').first().click();
  await page.getByTestId('tl-attach').click();
  await page.getByRole('option', { name: /DVT409-R|Build your own crew/ }).click();
  await closeSheet(page);
  await expect(row(page, 'DVT409-R').getByTestId('tl-attached')).toHaveCount(2);
  // delete memo 3 for good
  const before = await storeCount(page, 'entries');
  await row(page, 'qa-tl-memo-3').getByRole('button').first().click();
  await page.getByTestId('tl-delete').click();
  await page.getByRole('button', { name: '削除', exact: true }).last().click();
  await expect.poll(() => storeCount(page, 'entries')).toBe(before - 1);
  await expect(row(page, 'qa-tl-memo-3')).toHaveCount(0);
  // "I was here"
  await page.getByTestId('tl-add').click();
  await page.getByTestId('tl-add-title').fill('qa-tl 同僚と夕食');
  await page.getByTestId('tl-add-place').click();
  await page.getByRole('option', { name: 'Wynn', exact: true }).click();
  await page.getByTestId('tl-add-start').fill('20:30');
  await page.getByTestId('tl-add-end').fill('21:30');
  await checkLayout(page, 'timeline-add');
  await page.getByTestId('tl-add-save').click();
  await expect(row(page, 'qa-tl 同僚と夕食')).toBeVisible();
  await expect(row(page, 'qa-tl 同僚と夕食')).toContainText('Wynn');
  // the manual entry can be deleted
  await row(page, 'qa-tl 同僚と夕食').getByRole('button').first().click();
  await page.getByTestId('tl-delete').click();
  await page.getByRole('button', { name: '削除', exact: true }).last().click();
  await expect(row(page, 'qa-tl 同僚と夕食')).toHaveCount(0);
});

test('US95 位置の記録は初期オフで、オンにする前に仕組みと限界を説明する', async ({ page }) => {
  await page.goto('/');
  await goTab(page, 'timeline');
  const sw = page.getByRole('switch', { name: '位置を記録して滞在を残す' });
  await expect(sw).not.toBeChecked();
  await expect(page.getByTestId('rec-box')).toContainText('オフです');
  await sw.click();
  const dlg = page.getByRole('alertdialog');
  await expect(dlg).toContainText('画面が点いている間だけ');
  await expect(dlg).toContainText('110 m');
  await expect(dlg).toContainText('電池');
  await expect(dlg).toContainText('サーバーやチームには送りません');
  await dlg.getByRole('button', { name: 'やめる' }).click();
  await expect(sw).not.toBeChecked();
  await checkLayout(page, 'timeline-rec-box');
  // the same switch is on データ管理
  await goTab(page, 'data');
  await expect(page.getByRole('switch', { name: '位置を記録して滞在を残す' })).not.toBeChecked();
  await expect(page.getByTestId('data-timeline')).toBeVisible();
});

test('US96 書き出し: 注意書き、HTML (写真つき・オフラインで開ける)、Markdown、JSON', async ({ page, browser }) => {
  await seed(page);
  await page.getByTestId('tl-export-open').click();
  const notice = page.getByTestId('tl-export-notice');
  await expect(notice).toContainText('写真と、会場単位の場所');
  await expect(notice).toContainText('座標は含みません');
  await expect(notice).toContainText('他の参加者');
  await expect(notice).toContainText('撮影が禁止');
  await expect(page.getByTestId('tl-export-count')).toContainText('写真 2 枚');
  await checkLayout(page, 'timeline-export');
  await shot(page, '94-timeline-export');

  await page.getByTestId('tl-export-both').click();
  const html = await download(page, 'tl-export-html');
  expect(html.name).toMatch(/\.html$/);
  const src = readFileSync(html.path, 'utf8');
  expect(src).toContain('data:image/jpeg;base64');
  expect(src).toContain('SNR302');
  expect(src).toContain('DVT409-R');
  expect(src).toContain('日本時間');
  expect(src).toContain('@media print');
  expect(src).not.toMatch(/36\.121|-115\.169/); // no coordinates
  expect(src).not.toMatch(/<script/i);

  // open the saved file with the network off: the photos are embedded
  const ctx = await browser.newContext({ offline: true });
  const off = await ctx.newPage();
  const external: string[] = [];
  off.on('request', (r) => { if (!r.url().startsWith('file:') && !r.url().startsWith('data:')) external.push(r.url()); });
  await off.goto(`file://${html.path}`);
  await expect(off.locator('h1')).toContainText('出張タイムライン');
  const imgs = await off.locator('img').evaluateAll((l) => (l as HTMLImageElement[]).map((i) => i.complete && i.naturalWidth > 0));
  expect(imgs.length).toBeGreaterThanOrEqual(2);
  expect(imgs.every(Boolean)).toBe(true);
  await off.setViewportSize({ width: 412, height: 915 });
  expect(await off.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await off.screenshot({ path: 'screenshots/95-timeline-export-html.png', fullPage: true });
  expect(external).toEqual([]);
  await ctx.close();

  const md = await download(page, 'tl-export-md');
  const mdText = readFileSync(md.path, 'utf8');
  expect(mdText).toContain('## 11/30 (月)');
  expect(mdText).toContain('SNR302');
  const js = await download(page, 'tl-export-json');
  const parsed = JSON.parse(readFileSync(js.path, 'utf8'));
  expect(parsed.schema).toBe('retranslate-timeline-export');
  expect(parsed.items.some((i: { id: string }) => i.id === `session:${KEY}`)).toBe(true);
});

test('US97 JSON を読み込める (往復で同じ内容)。壊れた JSON・大きすぎるファイルは断る', async ({ page }, info) => {
  await seed(page);
  await day(page, '11/30');
  const titles = async () => (await rows(page).locator('.tl-title').allInnerTexts()).join('|');
  const original = await titles();
  await page.getByTestId('tl-export-open').click();
  const js = await download(page, 'tl-export-json');
  const good = readFileSync(js.path, 'utf8');
  await page.getByTestId('tl-import-file').setInputFiles(js.path);
  await expect(page.getByTestId('tl-imported')).toBeVisible();
  await day(page, '11/30');
  expect(await titles()).toBe(original);
  await expect(rows(page).locator('img.tl-photo').first()).toBeVisible();
  await checkLayout(page, 'timeline-imported');
  await shot(page, '96-timeline-imported');
  await page.getByTestId('tl-imported-close').click();
  await expect(page.getByTestId('tl-imported')).toHaveCount(0);

  // malicious / broken inputs are refused and nothing changes
  const bad = async (name: string, body: string | Buffer, msg: RegExp) => {
    const f = info.outputPath(name);
    writeFileSync(f, body);
    await page.getByTestId('tl-export-open').click();
    await page.getByTestId('tl-import-file').setInputFiles(f);
    await expect(page.getByTestId('tl-export-error')).toContainText(msg);
    await expect(page.getByTestId('tl-imported')).toHaveCount(0);
    await page.keyboard.press('Escape');
  };
  const j = JSON.parse(good);
  await bad('notjson.json', '{"oops"', /JSON/);
  await bad('other.json', JSON.stringify({ schema: 'x', version: 1, items: [] }), /書き出した/);
  await bad('future.json', JSON.stringify({ ...j, version: 99 }), /版/);
  await bad('kind.json', JSON.stringify({ ...j, items: [{ ...j.items[0], kind: '<img src=x onerror=alert(1)>' }] }), /正しくありません/);
  await bad('photo.json', JSON.stringify({ ...j, items: [{ ...j.items[0], photo: 'javascript:alert(1)' }] }), /写真/);
  await bad('huge.json', Buffer.alloc(41 * 1024 * 1024, 32), /大きすぎ/);

  // markup inside text is shown as text, not run
  const xss = { ...j, items: [{ ...j.items[0], title: '<img src=x onerror="window.__pwn=1">qa-tl-xss', text: '<b>太字</b>', photo: undefined }] };
  const f = info.outputPath('xss.json');
  writeFileSync(f, JSON.stringify(xss));
  await page.getByTestId('tl-export-open').click();
  await page.getByTestId('tl-import-file').setInputFiles(f);
  await expect(page.getByTestId('tl-imported')).toBeVisible();
  await day(page, '11/26');
  await expect(page.getByText('qa-tl-xss').first()).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { __pwn?: number }).__pwn)).toBeUndefined();
  expect(await page.locator('.tl-list img[src="x"]').count()).toBe(0);
});

test('US98 データ管理の「一括削除」で位置の記録と編集内容が消える', async ({ page }) => {
  await seed(page);
  await day(page, '11/30');
  await page.getByTestId('tl-filter-memo').click();
  await row(page, 'qa-tl-memo-3').getByRole('button').first().click();
  await page.getByTestId('tl-hide').click();
  await goTab(page, 'data');
  await expect(page.getByTestId('data-timeline')).not.toContainText('0 件');
  await page.getByTestId('data-clear-timeline').click();
  await page.getByRole('button', { name: 'すべて削除' }).click();
  await expect(page.getByTestId('data-timeline')).toContainText('0 件');
  await goTab(page, 'timeline');
  await day(page, '11/30');
  await expect(row(page, 'qa-tl-memo-3')).toBeVisible(); // the edit is gone, the memo itself stays
  await expect(row(page, 'Luxor')).toHaveCount(0); // no more location stays
});

test('US99 実際の操作: 位置の記録をオンにして、メモの写真とカメラの写真がその会場で並ぶ', async ({ page, context }) => {
  await trackMedia(page);
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: VENETIAN.lat, longitude: VENETIAN.lng });
  await page.goto('/');
  await goTab(page, 'timeline');
  await page.getByRole('switch', { name: '位置を記録して滞在を残す' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'オンにする' }).click();
  await expect(page.getByRole('switch', { name: '位置を記録して滞在を残す' })).toBeChecked();
  // a fix is written to the separate database
  await expect.poll(() => page.evaluate(() => new Promise<number>((res) => {
    const q = indexedDB.open('retranslate-timeline');
    q.onsuccess = () => { const c = q.result.transaction('fixes').objectStore('fixes').count(); c.onsuccess = () => { res(c.result); q.result.close(); }; };
  })), { timeout: 40_000 }).toBeGreaterThan(0);
  // a memo photo
  await goTab(page, 'memo');
  await page.getByTestId('memo-new').click();
  await page.locator('input[type=file]:not([capture])').setInputFiles(photoFile);
  await expect(page.locator('.entry-photo')).toBeVisible();
  // a camera shot
  await goTab(page, 'cam');
  await expect(page.locator('.ar-label').first()).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('cam-shutter').click();
  await expect.poll(() => storeCount(page, 'camShots'), { timeout: 30_000 }).toBe(1);
  await goTab(page, 'timeline');
  // the memo photo keeps the picture file's own time, so it can sit on another day; today holds the camera shot
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' }).split('-').map(Number);
  await day(page, `${today[1]}/${today[2]}`);
  await expect(rows(page).filter({ hasText: 'The Venetian' }).first()).toBeVisible();
  await expect(rows(page).locator('img.tl-photo').first()).toBeVisible();
  await checkLayout(page, 'timeline-real');
  await shot(page, '97-timeline-real');
  // clean up what this test created
  await page.getByRole('switch', { name: '位置を記録して滞在を残す' }).click();
  await goTab(page, 'data');
  await page.getByTestId('data-clear-timeline').click();
  await page.getByRole('button', { name: 'すべて削除' }).click();
  await page.getByTestId('data-clear-cam').click();
  await page.getByRole('button', { name: 'すべて削除' }).click();
});

// US100-US101: AI 下書き (real Bedrock on prod). Assertions target the validator and the editor flow, never the model's exact words.
test('US100 報告書を作る: 下書き、検証の警告、編集、確認してから書き出し', async ({ page }) => {
  test.setTimeout(150_000);
  await seed(page);
  await page.getByTestId('tl-report-open').click();
  const sheetEl = page.getByTestId('tl-report-sheet');
  await expect(page.getByTestId('tl-report-notice')).toContainText('写真の画像と座標は送りません');
  await expect(page.getByTestId('tl-report-day-2026-11-30')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('tl-report-count')).toContainText('件を送ります');
  await checkLayout(page, 'timeline-report-start');
  await page.getByTestId('tl-report-generate').click();
  await expect(page.getByTestId('tl-report-cancel')).toBeVisible();
  await expect(page.getByTestId('tl-report-text')).toBeVisible({ timeout: 90_000 });
  await expect(page.getByTestId('tl-report-generate')).toBeVisible({ timeout: 90_000 });
  const ta = page.getByTestId('tl-report-text');
  expect((await ta.inputValue()).length).toBeGreaterThan(100);
  // either the validator is quiet or it shows what it found: both are a valid state, the check is that one of them is shown
  await expect(page.getByTestId('tl-report-ok').or(page.getByTestId('tl-report-warnings'))).toBeVisible();
  await expect(page.getByTestId('tl-report-html')).toBeDisabled(); // not confirmed yet

  // fabricated code, venue and date typed into the draft are flagged, and the flag goes away when removed
  const base = await ta.inputValue();
  await ta.fill(`${base}\nAIM999 に Bellagio で参加した。12月5日(土)に帰国した。`);
  const w = page.getByTestId('tl-report-warnings');
  await expect(w).toContainText('AIM999');
  await expect(w).toContainText('Bellagio');
  await expect(w).toContainText('12月5日');
  await ta.fill(base);
  await expect(page.getByTestId('tl-report-warnings').filter({ hasText: 'AIM999' })).toHaveCount(0);

  await ta.fill(`# qa-tl 報告\n## 概要\n編集後の本文である。SNR302 に参加した。\n`);
  await page.getByTestId('tl-report-preview').click();
  await expect(page.getByTestId('tl-report-md').locator('h2')).toContainText('概要');
  await checkLayout(page, 'timeline-report-preview');
  await shot(page, '98-timeline-report');
  await page.getByTestId('tl-report-confirm').click();
  const html = await download(page, 'tl-report-html');
  const src = readFileSync(html.path, 'utf8');
  expect(src).toContain('<section class="draft">');
  expect(src).toContain('編集後の本文である。');
  expect(src).toContain('AI が記録から下書き');
  expect(src).toContain('DVT409-R'); // the timeline itself follows the report
  expect(src).not.toMatch(/36\.121|-115\.169|<script/i);
  const md = readFileSync((await download(page, 'tl-report-md-export')).path, 'utf8');
  expect(md.indexOf('編集後の本文である。')).toBeGreaterThan(0);
  expect(md.indexOf('編集後の本文である。')).toBeLessThan(md.indexOf('DVT409-R'));
  await expect(sheetEl).toBeVisible();
});

test('US100b 下書きの作成を止められる。記録のない日だけでは作れない', async ({ page }) => {
  test.setTimeout(90_000);
  await seed(page);
  await page.getByTestId('tl-report-open').click();
  await page.getByTestId('tl-report-generate').click();
  await page.getByTestId('tl-report-cancel').click();
  await expect(page.getByTestId('tl-report-generate')).toBeVisible();
  await expect(page.getByTestId('tl-report-error')).toHaveCount(0);
  for (const d of ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-11-29']) {
    const b = page.getByTestId(`tl-report-day-${d}`);
    if (await b.count() && (await b.getAttribute('aria-pressed')) === 'true') await b.click();
  }
  await expect(page.getByTestId('tl-report-generate')).toBeDisabled();
});

test('US101 セッションの AI 要約は「AI による推定」と明示される', async ({ page }) => {
  test.setTimeout(90_000);
  await seed(page);
  await day(page, '11/30');
  await row(page, 'SNR302').getByRole('button').first().click();
  await expect(page.getByTestId('tl-ai')).toContainText('題名とメモだけを AI に送ります');
  await page.getByTestId('tl-ai-run').click();
  const r = page.getByTestId('tl-ai-result');
  await expect(r).toBeVisible({ timeout: 60_000 });
  await expect(r).toContainText('AI による推定');
  expect((await r.innerText()).length).toBeGreaterThan(40);
  await checkLayout(page, 'timeline-ai-summary');
});
