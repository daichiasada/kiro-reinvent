import { expect, type Page, test } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { checkLayout, goTab, shot } from './helpers';

// US216-US218: タイムラインの空白を減らし、写真を 1 行 5 枚のサムネイルで見せる (Issue #33)。
// Seed data is written straight into IndexedDB like ja.timeline.spec.ts. Photos are real 1600x1200 JPEGs made in the page,
// so "no full-size decoding" can be told from the pixel size of what the grid actually decodes.

const catalog = JSON.parse(readFileSync(path.join(import.meta.dirname, '../../web/src/data/events.json'), 'utf8')) as { events: { id: string; code?: string }[] };
const eid = (code: string) => catalog.events.find((e) => e.code === code && e.id.includes('2026-11-30'))!.id;
const KEY = eid('SNR302'); // 11/30 9:00-10:00 Venetian
const WS = eid('DVT409-R'); // 11/30 15:00-17:00 Caesars Forum

const VIEWPORTS = [{ width: 412, height: 915 }, { width: 360, height: 780 }];

/** A realistic 11/30: two sessions with photos, bursts, lone photos, memos, a hidden photo, stays and moves from the location log. */
async function seed(page: Page, opts: { extraPhotos?: number } = {}) {
  await page.goto('/?qa=1');
  await goTab(page, 'timeline');
  await expect(page.getByTestId('timeline')).toBeVisible();
  await page.evaluate(async ({ key, ws, extra }) => {
    const open = (name: string) => new Promise<IDBDatabase>((res, rej) => { const q = indexedDB.open(name); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    const put = (db: IDBDatabase, store: string, rows: unknown[]) => new Promise<void>((res, rej) => {
      const tx = db.transaction(store, 'readwrite');
      rows.forEach((r) => tx.objectStore(store).put(r));
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
    const jpeg = (n: number) => {
      const c = document.createElement('canvas');
      c.width = 1600; c.height = 1200;
      const g = c.getContext('2d')!;
      const grad = g.createLinearGradient(0, 0, 1600, 1200);
      grad.addColorStop(0, `hsl(${(n * 47) % 360} 70% 45%)`);
      grad.addColorStop(1, `hsl(${(n * 47 + 120) % 360} 70% 70%)`);
      g.fillStyle = grad; g.fillRect(0, 0, 1600, 1200);
      g.fillStyle = '#fff'; g.font = 'bold 400px sans-serif'; g.fillText(String(n), 500, 700);
      return new Promise<Blob>((res) => c.toBlob((b) => res(b!), 'image/jpeg', 0.85));
    };
    const t = (s: string) => +new Date(s);
    const main = await open('retranslate');
    await put(main, 'reports', [{ id: 'qa-th-r1', title: 'qa-th 出張メモ', createdAt: t('2026-11-30T09:00:00-08:00'), updatedAt: t('2026-11-30T17:00:00-08:00') }]);
    const rows: unknown[] = [];
    let n = 0;
    const photo = async (id: string, hm: string, extra: object = {}) => rows.push({ id, reportId: 'qa-th-r1', at: t(`2026-11-30T${hm}:00-08:00`), kind: 'photo', photo: await jpeg(++n), caption: id, ...extra });
    const memo = (id: string, hm: string, text: string) => rows.push({ id, reportId: 'qa-th-r1', at: t(`2026-11-30T${hm}:00-08:00`), kind: 'text', text });
    // keynote 9:00-10:00: five photos and a memo
    for (let i = 0; i < 5; i++) await photo(`qa-th-s${i + 1}`, `09:${10 + i * 10}`);
    memo('qa-th-m1', '09:30', 'qa-th-memo-1 基調の要点');
    // burst of 6 at 11:00-11:10, burst of 8 at 12:00-12:14, two lone photos
    for (let i = 0; i < 6; i++) await photo(`qa-th-a${i + 1}`, `11:${String(i * 2).padStart(2, '0')}`);
    for (let i = 0; i < 8; i++) await photo(`qa-th-b${i + 1}`, `12:${String(i * 2).padStart(2, '0')}`);
    await photo('qa-th-one1', '13:30');
    await photo('qa-th-one2', '14:10');
    memo('qa-th-m2', '14:30', 'qa-th-memo-2 昼のメモ');
    // workshop 15:00-17:00: three photos
    for (let i = 0; i < 3; i++) await photo(`qa-th-w${i + 1}`, `15:${String(10 + i * 20)}`);
    // evening burst of 5 and a memo
    for (let i = 0; i < 5; i++) await photo(`qa-th-e${i + 1}`, `19:${String(i * 3).padStart(2, '0')}`);
    memo('qa-th-m3', '19:40', 'qa-th-memo-3 夜のメモ');
    // one hidden photo that must never show
    await photo('qa-th-hidden', '13:45');
    await put(main, 'entries', rows);
    await put(main, 'plans', [
      { eventId: key, status: 'attended', stampedAt: t('2026-11-30T09:02:00-08:00'), via: 'geofence', stampVenue: 'venetian' },
      { eventId: ws, status: 'attended', stampedAt: t('2026-11-30T15:05:00-08:00'), via: 'geofence', stampVenue: 'caesars-forum' },
    ]);
    // a lot of extra photos on another day (performance)
    if (extra) {
      const many: unknown[] = [];
      const base = await jpeg(1);
      for (let i = 0; i < extra; i++) many.push({ id: `qa-th-x${i}`, reportId: 'qa-th-r1', at: t('2026-12-01T08:00:00-08:00') + i * 20_000, kind: 'photo', photo: base, caption: `x${i}` });
      await put(main, 'entries', many);
    }
    main.close();
    const tl = await open('retranslate-timeline');
    const fixes: object[] = [];
    const run = (from: string, to: string, p: { lat: number; lng: number; id: string }) => {
      for (let ms = t(from); ms <= t(to); ms += 5 * 60_000) fixes.push({ ts: ms, lat: p.lat, lng: p.lng, placeId: p.id });
    };
    run('2026-11-30T08:30:00-08:00', '2026-11-30T10:00:00-08:00', { lat: 36.12117, lng: -115.16965, id: 'venetian' });
    run('2026-11-30T14:50:00-08:00', '2026-11-30T17:10:00-08:00', { lat: 36.11837, lng: -115.16628, id: 'caesars-forum' });
    run('2026-11-30T18:00:00-08:00', '2026-11-30T20:00:00-08:00', { lat: 36.0957, lng: -115.176, id: 'luxor' });
    await put(tl, 'fixes', fixes);
    await put(tl, 'overrides', [{ id: 'entry:qa-th-hidden', hidden: true }]);
    tl.close();
  }, { key: KEY, ws: WS, extra: opts.extraPhotos ?? 0 });
  await page.reload();
  await goTab(page, 'timeline');
}

const day = (page: Page, d: string) => page.getByRole('tab', { name: new RegExp(`^${d}`) }).click();
const rows = (page: Page) => page.getByTestId('tl-item');
const closeSheet = (page: Page) => expect(async () => {
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('tl-detail')).toHaveCount(0, { timeout: 1500 });
}).toPass({ timeout: 15_000 });

/** Scrolls through the whole list once (rows off screen skip layout, so their size is only known after they were seen), then measures. */
async function measure(page: Page) {
  await page.addStyleTag({ content: '.tl-row { content-visibility: visible !important; }' }); // true heights, not the estimate of skipped rows
  await page.evaluate(async () => {
    const sc = document.querySelector<HTMLElement>('[data-testid=timeline]')!;
    for (let y = 0; y < sc.scrollHeight; y += sc.clientHeight / 2) { sc.scrollTop = y; await new Promise((r) => setTimeout(r, 60)); }
    sc.scrollTop = 0;
    await new Promise((r) => setTimeout(r, 300));
  });
  return page.evaluate(() => {
    const sc = document.querySelector<HTMLElement>('[data-testid=timeline]')!;
    const list = sc.querySelector<HTMLElement>('.tl-list')!;
    const lr = list.getBoundingClientRect();
    const rowEls = [...list.querySelectorAll<HTMLElement>(':scope > li.tl-row')];
    const heights = rowEls.map((r) => r.getBoundingClientRect().height);
    const sum = heights.reduce((a, b) => a + b, 0);
    const imgs = [...list.querySelectorAll<HTMLImageElement>('img')];
    const imgArea = imgs.reduce((a, i) => { const b = i.getBoundingClientRect(); return a + b.width * b.height; }, 0);
    const cardH = rowEls.map((r) => r.querySelector('.tl-card')?.getBoundingClientRect().height ?? 0);
    const byKind: Record<string, number[]> = {};
    rowEls.forEach((r, i) => (byKind[r.dataset.kind!] ??= []).push(Math.round(heights[i])));
    return {
      viewport: `${innerWidth}x${innerHeight}`,
      scrollHeight: sc.scrollHeight,
      aboveList: Math.round(lr.top - sc.getBoundingClientRect().top + sc.scrollTop),
      listHeight: Math.round(lr.height),
      listWidth: Math.round(lr.width),
      rows: rowEls.length,
      meanRow: Math.round(sum / Math.max(1, rowEls.length)),
      tallestRow: Math.round(Math.max(...heights)),
      meanCard: Math.round(cardH.reduce((a, b) => a + b, 0) / Math.max(1, cardH.length)),
      photos: imgs.length,
      photoAreaShare: +(imgArea / (lr.width * lr.height)).toFixed(3),
      photosPerScreen: +(imgs.length / (lr.height / innerHeight)).toFixed(1),
      screens: +(sc.scrollHeight / innerHeight).toFixed(2),
      byKind,
      imgSizes: [...new Set(imgs.map((i) => { const b = i.getBoundingClientRect(); return `${Math.round(b.width)}x${Math.round(b.height)}`; }))],
    };
  });
}

test('measure: 空白の測定 (結果をファイルに書く)', async ({ page }) => {
  const out: Record<string, unknown> = {};
  await seed(page);
  for (const vp of VIEWPORTS) {
    await page.setViewportSize(vp);
    await day(page, '11/30');
    await expect(rows(page).first()).toBeVisible();
    out[`${vp.width}`] = await measure(page);
    await shot(page, `216-measure-${vp.width}`);
    for (let k = 1; k <= 3; k++) {
      await page.getByTestId('timeline').evaluate((e, y) => { e.scrollTop = y; }, 380 + (k - 1) * vp.height * 0.8);
      await page.waitForTimeout(250);
      await shot(page, `216-measure-${vp.width}-s${k}`);
    }
    await page.getByTestId('timeline').evaluate((e) => { e.scrollTop = 0; });
  }
  if (process.env.QA_MEASURE_OUT) writeFileSync(process.env.QA_MEASURE_OUT, JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 1));
});


// Layout of this day before the change (production, measured with this spec's seed and the measure test above).
const BEFORE_LIST = { 412: 2344, 360: 2217 } as Record<number, number>;
const rowOf = (page: Page, id: string) => page.locator(`[data-testid="tl-item"][data-item-id="entry:${id}"]`);
const sessionRow = (page: Page) => rows(page).filter({ hasText: 'SNR302' }).first();
const boxes = (loc: ReturnType<Page['locator']>) => loc.evaluateAll((els) => els.map((e) => { const b = e.getBoundingClientRect(); return { x: Math.round(b.left), y: Math.round(b.top + scrollY), w: Math.round(b.width), h: Math.round(b.height) }; }));

for (const vp of VIEWPORTS) {
  test(`US216 写真は 1 行 5 枚のサムネイル、余白が減る (${vp.width}px)`, async ({ page }) => {
    await seed(page);
    await page.setViewportSize(vp);
    await day(page, '11/30');
    await expect(rows(page).first()).toBeVisible();

    // The keynote's five photos sit on one line: same top, five different left positions, one cover first. "+4枚" stays.
    const sess = sessionRow(page);
    await expect(sess.getByTestId('tl-attached').filter({ has: page.getByTestId('tl-photo-count') })).toHaveCount(1);
    await expect(sess.getByTestId('tl-photo-count')).toHaveText('+4枚');
    const five = sess.locator('[data-testid=tl-grid] > *');
    await expect(five).toHaveCount(5);
    const f = await boxes(five);
    expect(new Set(f.map((b) => b.y)).size).toBe(1);
    expect(new Set(f.map((b) => b.x)).size).toBe(5);

    // The burst of six wraps after five: the 6th starts under the 1st.
    const burst = rowOf(page, 'qa-th-a1');
    await expect(burst.getByTestId('tl-photo-count')).toHaveText('+5枚');
    const six = burst.locator('[data-testid=tl-grid] > *');
    await expect(six).toHaveCount(6);
    const b = await boxes(six);
    expect(new Set(b.slice(0, 5).map((x) => x.y)).size).toBe(1);
    expect(b[5].x).toBe(b[0].x);
    expect(b[5].y).toBeGreaterThan(b[0].y);

    // Small tiles: at least 40px (readable, and the card around them is the tap target), at most a quarter of the screen width.
    for (const t of [...f, ...b]) {
      expect(t.w).toBeGreaterThanOrEqual(40);
      expect(t.w).toBeLessThanOrEqual(vp.width * 0.25);
      expect(t.h).toBe(t.w);
    }

    // The hidden photo is not shown, and the day has all 29 others.
    await expect(rowOf(page, 'qa-th-hidden')).toHaveCount(0);
    let m = await measure(page);
    await expect(async () => { m = await measure(page); expect(m.photos).toBe(29); }).toPass();
    // Nothing decodes at full size: the grid shows images of at most 240px although the stored photos are 1600x1200.
    const sizes = await page.locator('.tl-list img').evaluateAll((els) => els.map((e) => (e as HTMLImageElement).naturalWidth));
    expect(sizes.length).toBeGreaterThan(0);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(240);

    expect(m.imgSizes.every((z) => parseInt(z, 10) <= vp.width * 0.25)).toBe(true);
    // Less empty space: the same day is at least 20% shorter than before although it now shows every photo.
    expect(m.listHeight).toBeLessThanOrEqual(BEFORE_LIST[vp.width] * 0.8);
    console.log(`US216 ${vp.width}: list ${BEFORE_LIST[vp.width]} -> ${m.listHeight}px, controls ${m.aboveList}px, ${m.photos} photos`);
    await shot(page, `216-grid-${vp.width}`);
    await checkLayout(page, `thumbs-${vp.width}`);

    // Issue #38: tapping a thumbnail zooms it (the zoom badge covers the tile); tapping the card's text opens the detail.
    await page.getByTestId('timeline').evaluate((e) => { e.scrollTop = 0; });
    await burst.locator('[data-testid=tl-grid] [data-testid=zoom-open]').nth(2).click();
    await expect(page.locator('dialog[open] img, [role="dialog"] img').last()).toBeVisible();
    await page.keyboard.press('Escape');
    await burst.locator('.tl-main').click();
    await expect(page.getByTestId('tl-detail')).toBeVisible();
    await expect(page.getByTestId('tl-group-photo')).toHaveCount(6);
    await closeSheet(page);
  });
}

test('US217 500 枚でも軽い: 画面の近くだけ読み込み、小さく縮め、同時に 3 つまで、URL は解放する', async ({ page }) => {
  await seed(page, { extraPhotos: 500 });
  const t0 = Date.now();
  await day(page, '12/1');
  await expect(page.locator('.tl-list img').first()).toBeVisible();
  const ms = Date.now() - t0;
  await expect(async () => {
    const s = await page.evaluate(() => (window as unknown as { __tlThumbStats: { shrunk: number; reused: number } }).__tlThumbStats);
    expect(s.shrunk + s.reused).toBeGreaterThan(0);
  }).toPass();
  await page.waitForTimeout(800);
  const st = await page.evaluate(() => {
    const s = (window as unknown as { __tlThumbStats: Record<string, number> }).__tlThumbStats;
    const tiles = document.querySelectorAll('.tl-list .tl-grid > *').length;
    const imgs = [...document.querySelectorAll<HTMLImageElement>('.tl-list img')];
    return { ...s, tiles, imgs: imgs.length, maxNatural: Math.max(...imgs.map((i) => i.naturalWidth)) };
  });
  console.log(`US217 first thumbnail after ${ms}ms; ${JSON.stringify(st)}`);
  expect(st.tiles).toBeGreaterThan(st.imgs); // tiles far from the screen are still placeholders: lazy
  expect(st.shrunk).toBeLessThanOrEqual(st.imgs + 5); // one shrink per shown thumbnail, never one per stored photo (500)
  expect(st.maxConcurrent).toBeLessThanOrEqual(3);
  expect(st.maxNatural).toBeLessThanOrEqual(240);

  // Leaving the day releases the object URLs.
  await day(page, '11/30');
  await expect(rows(page).first()).toBeVisible();
  await expect(async () => {
    const s = await page.evaluate(() => (window as unknown as { __tlThumbStats: Record<string, number> }).__tlThumbStats);
    expect(s.urlsRevoked).toBeGreaterThanOrEqual(st.urlsCreated);
  }).toPass();

  // The 写真 filter lists 500 rows, 60 at a time, each as a small thumbnail.
  await day(page, '12/1');
  await page.getByTestId('tl-filter-photo').click();
  await expect(rows(page)).toHaveCount(60);
  expect(await page.locator('.tl-list img').count()).toBeLessThanOrEqual(60);
});

test('US218 共有ページでも写真はサムネイルのグリッド、あふれない', async ({ page, browser }) => {
  await seed(page);
  await day(page, '11/30');
  await page.getByTestId('tl-share-open').click();
  const sheet = page.getByTestId('tl-share-sheet');
  await sheet.getByTestId('tl-share-publish').click();
  await expect(page.getByTestId('tl-share-new-url')).toBeVisible({ timeout: 30_000 });
  const url = (await page.getByTestId('tl-share-new-url').textContent())!.match(/https?:\/\/\S+/)![0];
  const viewer = await browser.newContext({ viewport: { width: 360, height: 780 }, locale: 'ja-JP' });
  const vp = await viewer.newPage();
  await vp.goto(url);
  await expect(vp.getByText('共有されたタイムライン')).toBeVisible();
  await vp.getByRole('tab', { name: /^11\/30/ }).click();
  await expect(vp.locator('.tl-grid img').first()).toBeVisible({ timeout: 20_000 });
  const first = await boxes(vp.locator('.tl-grid').filter({ has: vp.locator('.tl-kid-photo') }).first().locator('img'));
  expect(first.length).toBeGreaterThanOrEqual(5);
  expect(new Set(first.slice(0, 5).map((x) => x.y)).size).toBe(1);
  expect(await vp.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await shot(vp, '218-share-grid');
  // revoke
  await sheet.getByTestId('tl-share-revoke').first().click();
  await page.getByRole('alertdialog').getByRole('button', { name: '取り消す' }).click();
  await viewer.close();
});
