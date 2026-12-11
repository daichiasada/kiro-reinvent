import { expect, type Page, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { checkLayout, goTab, shot } from './helpers';

// Issue #38 items 1 and 2 (US303, US304): resident all-day listings (SWAG) are not shown as timeline rows unless
// stamped (then a single point), and captions and photos taken during the keynote attach to the keynote, not SWAG.
// Real catalog entries: re:Invent SWAG (ACT068-R1, 12/1 6:30-18:30) and the CEO Keynote (12/1 8:30-10:45), both Venetian.
// Seed data is written straight into IndexedDB with the app's real schema; each test starts from an empty context.

const png64 = readFileSync(path.join(import.meta.dirname, '../media/menu.png')).toString('base64');
const catalog = JSON.parse(readFileSync(path.join(import.meta.dirname, '../../web/src/data/events.json'), 'utf8')) as { events: { id: string; code?: string }[] };
const SWAG = catalog.events.find((e) => e.code === 'ACT068-R1')!.id;
const KEY = catalog.events.find((e) => e.code === 'KEY002')!.id;
const PICK = catalog.events.find((e) => e.code === 'TNC322-R')!.id; // 12/1 08:00-09:30, overlaps the seeded run (08:40-09:50)

async function seed(page: Page, o: { stampSwag?: boolean } = {}) {
  await page.goto('/');
  await goTab(page, 'timeline');
  await expect(page.getByTestId('timeline')).toBeVisible();
  await expect.poll(() => page.evaluate(async () => (await indexedDB.databases()).some((d) => d.name === 'retranslate-oplog'))).toBe(true);
  await page.evaluate(async ({ b64, swag, key, stamp }) => {
    const open = (name: string) => new Promise<IDBDatabase>((res, rej) => { const q = indexedDB.open(name); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    const put = (db: IDBDatabase, store: string, rows: unknown[]) => new Promise<void>((res, rej) => {
      const tx = db.transaction(store, 'readwrite');
      rows.forEach((r) => tx.objectStore(store).put(r));
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
    const T = (s: string) => +new Date(`2026-12-01T${s}-08:00`);
    const photo = await fetch(`data:image/png;base64,${b64}`).then((r) => r.blob());
    const main = await open('retranslate');
    await put(main, 'plans', [
      { eventId: swag, status: stamp ? 'attended' : 'planned', ...(stamp ? { stampedAt: T('06:40:00'), via: 'manual' } : {}) },
      { eventId: key, status: 'planned' },
    ]);
    await put(main, 'reports', [{ id: 'qa-i38-r', title: 'qa-i38 出張メモ', createdAt: T('08:00:00'), updatedAt: T('10:00:00') }]);
    await put(main, 'entries', [
      { id: 'qa-i38-photo', reportId: 'qa-i38-r', at: T('09:10:00'), kind: 'photo', photo, caption: 'qa-i38-photo' },
      { id: 'qa-i38-memo', reportId: 'qa-i38-r', at: T('09:30:00'), kind: 'text', text: 'qa-i38-memo 基調講演のメモ' },
    ]);
    main.close();
    const tl = await open('retranslate-timeline');
    const fixes: object[] = [];
    for (let ms = T('06:30:00'); ms <= T('11:00:00'); ms += 5 * 60_000) fixes.push({ ts: ms, lat: 36.12117, lng: -115.16965, placeId: 'venetian' });
    await put(tl, 'fixes', fixes);
    tl.close();
    const op = await open('retranslate-oplog');
    await put(op, 'ops', [{ id: 'qa-i38-cap', kind: 'captions', at: T('08:40:00'), end: T('09:50:00'), updatedAt: T('09:50:00'), done: true, v: 1, data: { lines: 3, ar: true, textSaved: true, stability: 'high' } }]);
    op.close();
  }, { b64: png64, swag: SWAG, key: KEY, stamp: !!o.stampSwag });
  await page.reload();
  await goTab(page, 'timeline');
  await page.getByRole('tab', { name: /^12\/1/ }).click();
}

const swagRows = (page: Page) => page.getByTestId('tl-item').filter({ hasText: 'ACT068-R1' });

test('US303 常駐枠 (SWAG) は予定にしただけではタイムラインに出ない', async ({ page }) => {
  await seed(page);
  const key = page.locator(`[data-item-id="session:${KEY}"]`);
  await expect(key).toBeVisible();
  await expect(page.locator(`[data-item-id="session:${SWAG}"]`)).toHaveCount(0);
  await expect(swagRows(page)).toHaveCount(0);
  await expect(page.getByTestId('tl-item').filter({ hasText: '6:30 - 18:30' })).toHaveCount(0);
});

test('US303 押印した常駐枠は時間の幅を持たない 1 点として残る', async ({ page }) => {
  await seed(page, { stampSwag: true });
  const swag = page.locator(`[data-item-id="session:${SWAG}"]`);
  await expect(swag).toHaveCount(1);
  await expect(swag).not.toContainText('6:30 - 18:30');
  await expect(swag).not.toContainText('18:30');
  await shot(page, '303-stamped-resident');
});

test('US304 基調講演中の字幕と写真は基調講演に付き、SWAG には付かない', async ({ page }) => {
  await seed(page);
  const key = page.locator(`[data-item-id="session:${KEY}"]`);
  await expect(key.getByTestId('tl-attached').filter({ hasText: '字幕で聞いた' })).toHaveCount(1);
  await expect(key).toContainText('qa-i38-memo');
  await key.getByRole('button').first().click();
  await expect(page.getByTestId('tl-detail')).toContainText('qa-i38-photo');
  await shot(page, '304-keynote-detail');
  // nothing is left loose at the top level
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('tl-item').filter({ hasText: 'qa-i38-memo' })).toHaveCount(1); // the one nested in the keynote card
  await expect(swagRows(page)).toHaveCount(0);
});


// ---------------------------------------------------------------------------------------------------------------------
// Issue #38 items 3 and 4 (US305 spacing, US306 zoom badge). A realistic 12/1: stays and moves between three venues,
// the keynote with a memo and a photo, a burst of photos, a stamped session, loose memos.
// ---------------------------------------------------------------------------------------------------------------------

async function seedDay(page: Page) {
  await page.goto('/');
  await goTab(page, 'timeline');
  await expect(page.getByTestId('timeline')).toBeVisible();
  await expect.poll(() => page.evaluate(async () => (await indexedDB.databases()).some((d) => d.name === 'retranslate-oplog'))).toBe(true);
  await page.evaluate(async ({ b64, key }) => {
    const open = (name: string) => new Promise<IDBDatabase>((res, rej) => { const q = indexedDB.open(name); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    const put = (db: IDBDatabase, store: string, rows: unknown[]) => new Promise<void>((res, rej) => {
      const tx = db.transaction(store, 'readwrite');
      rows.forEach((r) => tx.objectStore(store).put(r));
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
    const T = (s: string) => +new Date(`2026-12-01T${s}-08:00`);
    const photo = await fetch(`data:image/png;base64,${b64}`).then((r) => r.blob());
    const main = await open('retranslate');
    await put(main, 'plans', [{ eventId: key, status: 'planned' }]);
    await put(main, 'reports', [{ id: 'qa-i38-r', title: 'qa-i38 出張メモ', createdAt: T('08:00:00'), updatedAt: T('18:00:00') }]);
    const e = (id: string, at: string, extra: object) => ({ id, reportId: 'qa-i38-r', at: T(at), ...extra });
    await put(main, 'entries', [
      e('qa-i38-m1', '07:55:00', { kind: 'text', text: 'qa-i38-m1 朝のメモ' }),
      e('qa-i38-p1', '09:10:00', { kind: 'photo', photo, caption: 'qa-i38-p1' }),
      e('qa-i38-m2', '09:30:00', { kind: 'text', text: 'qa-i38-m2 基調講演のメモ' }),
      ...[0, 1, 2, 3, 4, 5].map((i) => e(`qa-i38-b${i}`, `12:0${i}:00`, { kind: 'photo', photo, caption: `qa-i38-b${i}` })),
      e('qa-i38-m3', '13:30:00', { kind: 'text', text: 'qa-i38-m3 昼のメモ' }),
      e('qa-i38-p2', '15:20:00', { kind: 'photo', photo, caption: 'qa-i38-p2' }),
      e('qa-i38-m4', '17:30:00', { kind: 'text', text: 'qa-i38-m4 夕方のメモ' }),
    ]);
    main.close();
    const tl = await open('retranslate-timeline');
    const fixes: object[] = [];
    const run = (from: string, to: string, lat: number, lng: number, placeId: string) => { for (let ms = T(from); ms <= T(to); ms += 5 * 60_000) fixes.push({ ts: ms, lat, lng, placeId }); };
    run('07:30:00', '10:50:00', 36.12117, -115.16965, 'venetian');
    run('10:55:00', '14:30:00', 36.0957, -115.176, 'luxor');
    run('14:35:00', '17:50:00', 36.11837, -115.16628, 'caesars-forum');
    await put(tl, 'fixes', fixes);
    tl.close();
  }, { b64: png64, key: KEY });
  await page.reload();
  await goTab(page, 'timeline');
  await page.getByRole('tab', { name: /^12\/1/ }).click();
  await expect(page.getByTestId('tl-item').first()).toBeVisible();
}

/** Scrolls every row into view so content-visibility rows are rendered, then measures them (px). */
async function measureRows(page: Page) {
  return page.evaluate(async () => {
    const list = document.querySelector<HTMLElement>('.tl-list')!;
    const rows = [...list.querySelectorAll<HTMLElement>('.tl-row')];
    const before = list.getBoundingClientRect().height;
    for (const r of rows) { r.scrollIntoView({ block: 'center' }); await new Promise((res) => requestAnimationFrame(() => res(null))); }
    for (const r of rows) { r.scrollIntoView({ block: 'center' }); await new Promise((res) => requestAnimationFrame(() => res(null))); }
    const after = list.getBoundingClientRect().height;
    const out = rows.map((r, i) => {
      const rb = r.getBoundingClientRect();
      const card = r.querySelector<HTMLElement>('.tl-card')!.getBoundingClientRect();
      const ask = r.querySelector<HTMLElement>('.tl-ask')?.getBoundingClientRect();
      const tt = [...r.querySelector<HTMLElement>('.tl-time')!.children].map((c) => c.getBoundingClientRect());
      const time = { height: Math.max(...tt.map((b) => b.bottom)) - r.getBoundingClientRect().top };
      const bodyBottom = ask ? ask.bottom : card.bottom;
      const next = rows[i + 1]?.querySelector<HTMLElement>('.tl-card')?.getBoundingClientRect();
      return { kind: r.dataset.kind, h: Math.round(rb.height), card: Math.round(card.height), time: Math.round(time.height), slack: Math.round(rb.height - Math.max(bodyBottom - rb.top, time.height)), gap: next ? Math.round(next.top - bodyBottom) : null };
    });
    return { before: Math.round(before), after: Math.round(after), rows: out };
  });
}

for (const vp of [{ w: 412, h: 915 }, { w: 1280, h: 800 }]) {
  test(`US305 間隔: 隣り合う行の間は 4px 以上 12px 以下で、行は中身より余分に高くない (${vp.w}x${vp.h})`, async ({ page }) => {
    await page.setViewportSize({ width: vp.w, height: vp.h });
    await seedDay(page);
    const m = await measureRows(page);
    console.log(`[spacing ${vp.w}] list ${m.before} -> ${m.after}px (before/after scrolling every row into view)`, JSON.stringify(m.rows));
    expect(m.rows.length).toBeGreaterThanOrEqual(8);
    expect(new Set(m.rows.map((r) => r.kind)).has('move')).toBe(true);
    for (const r of m.rows) {
      // padding below the card is the only slack a row may have; the time column is never taller than the card
      expect(r.slack, `${r.kind} row has ${r.slack}px of slack`).toBeLessThanOrEqual(8);
      if (r.gap !== null) { expect(r.gap, `${r.kind} gap`).toBeGreaterThanOrEqual(4); expect(r.gap, `${r.kind} gap`).toBeLessThanOrEqual(12); }
    }
    // off-screen rows are estimated close to their real height: the list does not jump when it is scrolled
    expect(Math.abs(m.after - m.before)).toBeLessThanOrEqual(Math.max(80, m.after * 0.12));
    await shot(page, `305-spacing-${vp.w}`);
  });
}

for (const vp of [{ w: 412, h: 915 }, { w: 1280, h: 800 }]) {
  test(`US306 写真はアイコンなしで拡大でき、ボタンの中にボタンが入らない (${vp.w}x${vp.h})`, async ({ page }) => {
    await page.setViewportSize({ width: vp.w, height: vp.h });
    await seedDay(page);
    // no button nests another button, and no photo has an 開く button or a zoom badge icon
    expect(await page.locator('.tl-list button button').count()).toBe(0);
    expect(await page.locator('.zoom-hit .zoom-badge').count()).toBe(0);
    const photoRow = page.getByTestId('tl-item').filter({ hasText: 'qa-i38-p2' });
    await photoRow.scrollIntoViewIfNeeded();
    const zoom = photoRow.getByTestId('zoom-open').first();
    await expect(zoom).toBeVisible();
    const box = (await zoom.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(40);
    expect(box.height).toBeGreaterThanOrEqual(40);
    // the full image is not loaded until the viewer opens: only thumbnails are object URLs while the list is shown
    await zoom.click();
    const big = page.locator('dialog[open] img, [role="dialog"] img').last();
    await expect(big).toBeVisible();
    expect(await big.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0);
    await shot(page, `306-lightbox-${vp.w}`);
    await page.keyboard.press('Escape');
    await expect(big).toHaveCount(0);
    // the text of the card still opens the detail; the detail's group list has no 開く button
    await photoRow.getByRole('button').first().click();
    await expect(page.getByTestId('tl-detail')).toBeVisible();
    await expect(page.getByRole('button', { name: '開く', exact: true })).toHaveCount(0);
    // a burst: the grid tiles open one gallery, with next/previous controls and arrow keys
    await page.keyboard.press('Escape');
    const burst = page.getByTestId('tl-item').filter({ hasText: 'qa-i38-b0' });
    await burst.scrollIntoViewIfNeeded();
    const tiles = burst.getByTestId('zoom-open');
    expect(await tiles.count()).toBeGreaterThanOrEqual(5);
    await tiles.nth(2).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Next' })).toBeVisible();
    const currentSrc = () => page.locator('[data-lightbox-page][data-current] img').getAttribute('src');
    const first = await currentSrc();
    await dialog.getByRole('button', { name: 'Next' }).click();
    await expect.poll(currentSrc).not.toBe(first);
    const second = await currentSrc();
    await page.keyboard.press('ArrowLeft');
    await expect.poll(currentSrc).not.toBe(second);
    await page.keyboard.press('Escape');
    await checkLayout(page, `306-${vp.w}`);
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Issue #38 items 5 and 6 (US307 conversation contents and summary line, US308 captions detail: photos and subtitles in step).
// ---------------------------------------------------------------------------------------------------------------------

const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const CAP_LINES = Array.from({ length: 30 }, (_, i) => i).map((i) => ({ at: i * 2, ja: `qa-i38-ja${i} 日本語の字幕`, en: `qa-i38-en${i} english line` }));

async function seedConvCaps(page: Page) {
  await page.goto('/');
  await goTab(page, 'timeline');
  await expect(page.getByTestId('timeline')).toBeVisible();
  await expect.poll(() => page.evaluate(async () => (await indexedDB.databases()).some((d) => d.name === 'retranslate-oplog'))).toBe(true);
  await page.evaluate(async ({ b64, lines }) => {
    const open = (name: string) => new Promise<IDBDatabase>((res, rej) => { const q = indexedDB.open(name); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    const put = (db: IDBDatabase, store: string, rows: unknown[]) => new Promise<void>((res, rej) => {
      const tx = db.transaction(store, 'readwrite');
      rows.forEach((r) => tx.objectStore(store).put(r));
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
    const T = (s: string) => +new Date(`2026-12-01T${s}-08:00`);
    const photo = await fetch(`data:image/png;base64,${b64}`).then((r) => r.blob());
    const main = await open('retranslate');
    await put(main, 'reports', [{ id: 'qa-i38-r', title: 'qa-i38 出張メモ', createdAt: T('08:00:00'), updatedAt: T('18:00:00') }]);
    // photos at 13:00:07 (after line 3, at 6 s) and 13:00:50 (after line 25, at 50 s); lines every 2 s
    await put(main, 'entries', [
      { id: 'qa-i38-cp1', reportId: 'qa-i38-r', at: T('13:00:07'), kind: 'photo', photo, caption: 'qa-i38-cp1' },
      { id: 'qa-i38-cp2', reportId: 'qa-i38-r', at: T('13:00:50'), kind: 'photo', photo, caption: 'qa-i38-cp2' },
    ]);
    const utt = (k: number, lang: string, original: string, translated: string) => ({ at: T('11:00:00') + k * 20_000, lang, original, translated });
    await put(main, 'convSessions', [
      { id: 'qa-i38-c1', startedAt: T('11:00:00'), endedAt: T('11:02:00'), title: 'qa-i38 ランチの相談', titleSource: 'ai', partner: 'Alex', langs: ['ja-JP', 'en-US'], items: [
        utt(0, 'ja-JP', 'qa-i38 こんにちは', 'qa-i38 Hello'),
        utt(1, 'en-US', 'qa-i38 Nice to meet you', 'qa-i38 はじめまして'),
        utt(2, 'ja-JP', 'qa-i38 昼は何にしますか', 'qa-i38 What for lunch?'),
      ] },
      { id: 'qa-i38-c2', startedAt: T('11:30:00'), endedAt: T('11:31:00'), langs: ['en-US'], items: [{ at: T('11:30:00'), lang: 'en-US', original: 'qa-i38 untitled talk', translated: 'qa-i38 無題の会話' }] },
      { id: 'qa-i38-c3', startedAt: T('14:00:00'), endedAt: T('15:00:00'), title: 'qa-i38 長い会話', titleSource: 'ai', langs: ['en-US'], items: Array.from({ length: 230 }, (_, i) => ({ at: T('14:00:00') + i * 1000, lang: 'en-US', original: `qa-i38-long ${i}`, translated: `訳 ${i}` })) },
    ]);
    main.close();
    const op = await open('retranslate-oplog');
    await put(op, 'ops', [{ id: 'qa-i38-cap', kind: 'captions', at: T('13:00:00'), end: T('13:01:00'), updatedAt: T('13:01:00'), done: true, v: 1, data: { lines: lines.length, ar: false, textSaved: true, photoIds: ['qa-i38-cp1', 'qa-i38-cp2'] } }]);
    await put(op, 'texts', [{ id: 'qa-i38-cap', at: T('13:00:00'), lines: lines.map((l: { at: number; ja: string; en: string }) => ({ ...l, at: T('13:00:00') + l.at * 1000 })), bytes: 2000, summary: { overview: 'qa-i38 概要: 基調講演の要点', points: ['p1'], notes: [], createdAt: T('13:02:00'), model: 'qa', sampled: false } }]);
    op.close();
  }, { b64: png64, lines: CAP_LINES });
  await page.reload();
  await goTab(page, 'timeline');
  await page.getByRole('tab', { name: /^12\/1/ }).click();
  await expect(page.getByTestId('tl-item').first()).toBeVisible();
}

for (const vp of [{ w: 412, h: 915 }, { w: 1280, h: 800 }]) {
  test.describe(`US307 ${vp.w}`, () => {
  if (vp.w >= 900) test.use({ isMobile: false, hasTouch: false, userAgent: DESKTOP_UA });
  test(`US307 会話の内容が詳細に出て、カードに要約 (AI の題名) が出る (${vp.w}x${vp.h})`, async ({ page }) => {
    await page.setViewportSize({ width: vp.w, height: vp.h });
    await seedConvCaps(page);
    const c1 = page.locator('[data-item-id="conv:qa-i38-c1"]');
    await expect(c1.getByTestId('tl-summary')).toHaveText('qa-i38 ランチの相談');
    const c2 = page.locator('[data-item-id="conv:qa-i38-c2"]');
    await expect(c2.getByTestId('tl-summary-none')).toBeVisible();
    await expect(c2.getByTestId('tl-summary')).toHaveCount(0);
    const cap = page.locator('[data-item-id="op:qa-i38-cap"]');
    await expect(cap.getByTestId('tl-summary')).toContainText('qa-i38 概要');
    await c1.locator('.tl-main').click();
    const detail = page.getByTestId('tl-detail');
    await expect(detail).toBeVisible();
    const utts = detail.getByTestId('tl-utt');
    await expect(utts).toHaveCount(3);
    await expect(utts.nth(0)).toContainText('qa-i38 こんにちは');
    await expect(utts.nth(0)).toContainText('qa-i38 Hello');
    await expect(utts.nth(0)).toContainText('あなた');
    await expect(utts.nth(1)).toContainText('Alex');
    await expect(utts.nth(1)).toHaveAttribute('data-who', 'them');
    await expect(utts.nth(1)).toContainText(/\d{1,2}:\d{2}/);
    if (vp.w >= 900) await expect(page.getByTestId('tl-pane').getByTestId('tl-detail')).toBeVisible();
    await shot(page, `307-conv-${vp.w}`);
    await checkLayout(page, `307-${vp.w}`, { tabbar: vp.w < 900 });
    // a long conversation is paginated
    if (vp.w < 900) await page.keyboard.press('Escape');
    await page.locator('[data-item-id="conv:qa-i38-c3"]').locator('.tl-main').click();
    await expect(page.getByTestId('tl-utt')).toHaveCount(200);
    await page.getByTestId('tl-conv-more').click();
    await expect(page.getByTestId('tl-utt')).toHaveCount(230);
  });
  });
}

for (const vp of [{ w: 412, h: 915 }, { w: 1280, h: 800 }]) {
  test.describe(`US308 ${vp.w}`, () => {
  if (vp.w >= 900) test.use({ isMobile: false, hasTouch: false, userAgent: DESKTOP_UA });
  test(`US308 字幕の詳細: 中央の写真と字幕が対応し、写真を選ぶと近くの字幕が強調される (${vp.w}x${vp.h})`, async ({ page }) => {
    await page.setViewportSize({ width: vp.w, height: vp.h });
    await seedConvCaps(page);
    await page.locator('[data-item-id="op:qa-i38-cap"]').locator('.tl-main').click();
    const run = page.getByTestId('tl-detail').getByTestId('cap-run');
    await expect(run).toBeVisible();
    await expect(run).toHaveAttribute('data-layout', 'stack');
    await expect(run).not.toHaveClass(/two/);
    if (vp.w >= 900) {
      await expect(page.getByTestId('tl-cap-full')).toBeVisible();
      await expect(page.getByTestId('timeline')).toHaveCount(0); // the list is hidden so the reading surface is centered
    }
    const photos = run.getByTestId('tl-op-photos');
    const subs = run.getByTestId('tl-op-text');
    await expect(run.getByTestId('cap-run-photo')).toHaveCount(1); // one large current photo, not a strip
    await expect(run.locator('.cap-run-jump')).toHaveCount(0); // Issue #41: time is text, not a button
    await expect(run.getByTestId('tl-op-line')).toHaveCount(30);
    const [pb, sb] = await page.evaluate(([a, b]) => [a, b].map((id) => { const r = document.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; }), ['tl-op-photos', 'tl-op-text']);
    if ((await run.boundingBox())!.width >= 768) {
      expect(pb.x + pb.width).toBeLessThanOrEqual(sb.x + 1); // wide: photo left of the transcript
      expect(Math.abs(pb.y - sb.y)).toBeLessThanOrEqual(2);
    } else {
      expect(pb.y + pb.height).toBeLessThanOrEqual(sb.y + 1); // narrow: photo above the transcript
      expect(Math.abs((pb.x + pb.width / 2) - (sb.x + sb.width / 2))).toBeLessThanOrEqual(2); // both centered
    }
    expect(sb.x + sb.width).toBeLessThanOrEqual(vp.w);
    const photoBox = (await run.getByTestId('cap-run-photo').boundingBox())!;
    const detailBox = (await page.getByTestId('tl-detail').boundingBox())!;
    expect(photoBox.width).toBeGreaterThanOrEqual(detailBox.width * ((await run.boundingBox())!.width >= 768 ? 0.3 : 0.49));
    // ja is larger than en by 1.3
    const sizes = await run.getByTestId('tl-op-line').first().evaluate((el) => [parseFloat(getComputedStyle(el.querySelector('.ja')!).fontSize), parseFloat(getComputedStyle(el.querySelector('.en')!).fontSize)]);
    expect(sizes[0] / sizes[1]).toBeCloseTo(1.3, 1);
    // the first photo highlights lines around line 3; next moves to the second photo and line 25
    await expect(run.locator('[data-testid="tl-op-line"][data-near="true"]').nth(2)).toContainText('qa-i38-ja3');
    await run.getByTestId('cap-run-next').click();
    await expect(run.getByTestId('cap-run-photo')).toHaveAttribute('data-photo-index', '1');
    const near = run.locator('[data-testid="tl-op-line"][data-near="true"]');
    await expect(near).toHaveCount(5); // lines 23 to 27 around line 25
    await expect(near.nth(2)).toContainText('qa-i38-ja25');
    await expect(near.nth(2)).toBeInViewport();
    await run.getByTestId('cap-run-prev').click();
    await expect(run.getByTestId('cap-run-photo')).toHaveAttribute('data-photo-index', '0');
    await expect(run.locator('[data-testid="tl-op-line"][data-near="true"]').nth(2)).toContainText('qa-i38-ja3');
    // scrolling the subtitles to the end follows with the nearest photo (the later one). The move made by choosing a photo is
    // not mistaken for the reader's own scroll for a short quiet window, so scroll again until the highlight follows.
    await expect(async () => {
      await subs.evaluate((el) => { el.scrollTop = 0; el.scrollTop = el.scrollHeight; });
      await expect(run.getByTestId('cap-run-photo')).toHaveAttribute('data-photo-index', '1', { timeout: 1000 });
    }).toPass({ timeout: 10_000 });
    await shot(page, `308-capdetail-${vp.w}`);
    await checkLayout(page, `308-${vp.w}`, { tabbar: vp.w < 900 });
  });
  });
}

for (const vp of [{ w: 412, h: 915 }, { w: 1280, h: 800 }]) {
  test.describe(`US309 ${vp.w}`, () => {
  if (vp.w >= 900) test.use({ isMobile: false, hasTouch: false, userAgent: DESKTOP_UA });
  test(`US309 字幕の記録は写真をサムネイルで一緒に表示し、「写真 N」の文字を出さない (${vp.w}x${vp.h})`, async ({ page }) => {
    await page.setViewportSize({ width: vp.w, height: vp.h });
    await seedConvCaps(page);
    // a third photo in the run
    await page.evaluate(async (b64) => {
      const open = (name: string) => new Promise<IDBDatabase>((res, rej) => { const q = indexedDB.open(name); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
      const T = (s: string) => +new Date(`2026-12-01T${s}-08:00`);
      const photo = await fetch(`data:image/png;base64,${b64}`).then((r) => r.blob());
      const main = await open('retranslate');
      await new Promise<void>((res, rej) => { const tx = main.transaction('entries', 'readwrite'); tx.objectStore('entries').put({ id: 'qa-i38-cp3', reportId: 'qa-i38-r', at: T('13:00:30'), kind: 'photo', photo, caption: 'qa-i38-cp3' }); tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); });
      main.close();
      const op = await open('retranslate-oplog');
      await new Promise<void>((res, rej) => {
        const tx = op.transaction('ops', 'readwrite'); const st = tx.objectStore('ops');
        const g = st.get('qa-i38-cap');
        g.onsuccess = () => { const r = g.result; r.data.photoIds = ['qa-i38-cp1', 'qa-i38-cp3', 'qa-i38-cp2']; st.put(r); };
        tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error);
      });
      op.close();
    }, png64);
    await page.reload();
    await goTab(page, 'timeline');
    await page.getByRole('tab', { name: /^12\/1/ }).click();
    const card = page.locator('[data-item-id="op:qa-i38-cap"]');
    await expect(card.getByTestId('tl-run-photo')).toHaveCount(3);
    await expect(card.getByTestId('tl-summary')).toContainText('qa-i38 概要');
    await expect(card.getByTestId('tl-excerpt')).toContainText('qa-i38-ja0');
    await expect(card).not.toContainText(/写真\s?\d/);
    // not also loose rows while the operation log is shown
    for (const id of ['qa-i38-cp1', 'qa-i38-cp2', 'qa-i38-cp3']) await expect(page.locator(`[data-item-id="entry:${id}"]`)).toHaveCount(0);
    // thumbnails are 40px or larger and in time order
    await card.scrollIntoViewIfNeeded(); // thumbnails are lazy: they exist once the card is near the screen
    await expect(card.getByTestId('tl-run-photo').last().locator('img')).toBeVisible();
    const boxes = await card.getByTestId('tl-run-photo').evaluateAll((els) => els.map((e) => { const r = e.querySelector('img')!.getBoundingClientRect(); return { w: r.width, h: r.height }; }));
    for (const b of boxes) { expect(b.w).toBeGreaterThanOrEqual(40); expect(b.h).toBeGreaterThanOrEqual(40); }
    await expect(card.getByTestId('tl-run-photo').first()).toContainText('13:00');
    // the photo filter still lists them
    await page.getByTestId('tl-filter-photo').click();
    for (const id of ['qa-i38-cp1', 'qa-i38-cp2', 'qa-i38-cp3']) await expect(page.locator(`[data-item-id="entry:${id}"]`)).toHaveCount(1);
    await page.getByTestId('tl-filter-all').click();
    // clicking a thumbnail zooms (and does not open the detail)
    await card.scrollIntoViewIfNeeded();
    await expect(card.getByTestId('tl-run-photo').first().locator('img')).toBeVisible();
    await card.getByTestId('tl-run-photo').first().getByRole('button').click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    // the detail has no 写真 N labels either
    await card.locator('.tl-main').click();
    const detail = page.getByTestId('tl-detail');
    await expect(detail).toBeVisible();
    await expect(detail).not.toContainText(/写真\s?\d/);
    await expect(detail.getByTestId('tl-op-open-photo')).toHaveCount(3);
    for (const l of await detail.getByTestId('tl-op-open-photo').all()) await expect(l).not.toHaveAccessibleName(/写真\s?\d/);
    await shot(page, `309-capcard-${vp.w}`);
    await checkLayout(page, `309-${vp.w}`, { tabbar: vp.w < 900 });
    // with the operation log hidden the photos are loose rows again
    if (vp.w < 900) await page.keyboard.press('Escape');
    else await page.getByTestId('tl-pane-close').click();
    await page.getByTestId('tl-show-ops').click();
    await expect(card).toHaveCount(0);
    // (the three photos are one burst, so one row stands for them, as before)
    await expect(page.locator('[data-testid="tl-item"][data-kind="photo"]')).toHaveCount(1);
    await expect(page.getByTestId('tl-photo-count')).toContainText('+2枚');
  });
  });
}

// US311: a run photo that is hidden keeps its own row (with 非表示も表示 on), so it can be unhidden.
test.describe('US311', () => {
  test('US311 字幕の写真が非表示でも、非表示も表示で自分の行が出て、表示に戻せる', async ({ page }) => {
    await seedConvCaps(page);
    const card = page.locator('[data-item-id="op:qa-i38-cap"]');
    await expect(card.getByTestId('tl-run-photo')).toHaveCount(2);
    await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((res, rej) => { const q = indexedDB.open('retranslate-timeline'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
      await new Promise<void>((res, rej) => { const tx = db.transaction('overrides', 'readwrite'); tx.objectStore('overrides').put({ id: 'entry:qa-i38-cp1', hidden: true }); tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); });
      db.close();
    });
    await page.reload();
    await goTab(page, 'timeline');
    await page.getByRole('tab', { name: /^12\/1/ }).click();
    // hidden: no row and no thumbnail for it, the other photo stays on the card
    await expect(card.getByTestId('tl-run-photo')).toHaveCount(1);
    await expect(page.locator('[data-item-id="entry:qa-i38-cp1"]')).toHaveCount(0);
    await page.getByTestId('tl-show-hidden').click();
    const row = page.locator('[data-item-id="entry:qa-i38-cp1"]');
    await expect(row).toHaveCount(1); // the hidden photo is not swallowed by the run
    await expect(page.locator('[data-item-id="entry:qa-i38-cp2"]')).toHaveCount(0); // visible run photo is still owned by the run
    await row.locator('.tl-main').click();
    await page.getByTestId('tl-unhide').click();
    await expect(page.locator('[data-item-id="entry:qa-i38-cp1"]')).toHaveCount(0);
    await expect(card.getByTestId('tl-run-photo')).toHaveCount(2);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Issue #38 item 5b: a captions run's session (US310 in the plan's numbering for the link, US311 in the plan file).
// ---------------------------------------------------------------------------------------------------------------------
for (const vp of [{ w: 412, h: 915 }, { w: 1280, h: 800 }]) {
  test.describe(`US310 ${vp.w}`, () => {
  if (vp.w >= 900) test.use({ isMobile: false, hasTouch: false, userAgent: DESKTOP_UA });
  test(`US310 字幕のセッションは推定を表示し、選び直しで別のセッションのカードへ移り、再読み込み後も残る (${vp.w}x${vp.h})`, async ({ page }) => {
    await page.setViewportSize({ width: vp.w, height: vp.h });
    await seed(page);
    await page.evaluate(async (pick) => {
      const q = indexedDB.open('retranslate');
      const db = await new Promise<IDBDatabase>((res, rej) => { q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
      await new Promise<void>((res, rej) => { const tx = db.transaction('plans', 'readwrite'); tx.objectStore('plans').put({ eventId: pick, status: 'planned' }); tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); });
      db.close();
    }, PICK);
    await page.reload();
    await goTab(page, 'timeline');
    await page.getByRole('tab', { name: /^12\/1/ }).click();
    const keyCard = page.locator(`[data-item-id="session:${KEY}"]`);
    const pickCard = page.locator(`[data-item-id="session:${PICK}"]`);
    await expect(keyCard.getByTestId('tl-attached').filter({ hasText: '字幕で聞いた' })).toHaveCount(1);
    await expect(pickCard.getByTestId('tl-attached').filter({ hasText: '字幕で聞いた' })).toHaveCount(0);

    // the run on its own row (the 操作 filter lists it): the guess is the keynote
    const openRun = async () => {
      await page.getByTestId('tl-filter-usage').click();
      const card = page.locator('[data-item-id="op:qa-i38-cap"]');
      await expect(card.getByTestId('tl-linked')).toBeVisible();
      await card.locator('.tl-main').click();
      return page.getByTestId('tl-detail');
    };
    let detail = await openRun();
    if (vp.w >= 900) {
      await expect(detail.getByTestId('run-link-guess')).toBeVisible();
      await expect(detail.getByTestId('run-link-title')).toContainText(/./);
      await page.getByTestId('tl-pane-close').click();
      await expect(page.locator('[data-item-id="op:qa-i38-cap"]').getByTestId('tl-linked')).toContainText('(推定)');
      detail = await openRun();
    } else {
      await expect(page.locator('[data-item-id="op:qa-i38-cap"]').getByTestId('tl-linked')).toContainText('(推定)');
    }
    await expect(detail.getByTestId('run-link-guess')).toBeVisible();
    await expect(detail.getByTestId('run-link-title')).toContainText(/./);
    // pick another session (overlapping sessions are listed first)
    await detail.getByTestId('run-link-pick').click();
    await expect(detail.getByTestId('run-link-cand').first()).toBeVisible();
    await detail.getByRole('textbox', { name: 'セッションを検索' }).fill('TNC322');
    await detail.locator(`[data-testid="run-link-cand"][data-event-id="${PICK}"]`).click();
    await expect(detail.getByTestId('run-link-guess')).toHaveCount(0);
    await shot(page, `310-linked-${vp.w}`);
    await checkLayout(page, `310-${vp.w}`, { tabbar: vp.w < 900 });
    if (vp.w >= 900) await page.getByTestId('tl-pane-close').click(); else await page.keyboard.press('Escape');
    await expect(page.locator('[data-item-id="op:qa-i38-cap"]').getByTestId('tl-linked')).not.toContainText('(推定)');
    await page.getByTestId('tl-filter-all').click();
    await expect(pickCard.getByTestId('tl-attached').filter({ hasText: '字幕で聞いた' })).toHaveCount(1);
    await expect(keyCard.getByTestId('tl-attached').filter({ hasText: '字幕で聞いた' })).toHaveCount(0);

    // survives a reload
    await page.reload();
    await goTab(page, 'timeline');
    await page.getByRole('tab', { name: /^12\/1/ }).click();
    await expect(pickCard.getByTestId('tl-attached').filter({ hasText: '字幕で聞いた' })).toHaveCount(1);
    detail = await openRun();
    await expect(detail.getByTestId('run-link-guess')).toHaveCount(0);

    // clear: back to the guess (keynote)
    await detail.getByTestId('run-link-clear').click();
    await expect(detail.getByTestId('run-link-guess')).toBeVisible();
    if (vp.w >= 900) await page.getByTestId('tl-pane-close').click(); else await page.keyboard.press('Escape');
    await page.getByTestId('tl-filter-all').click();
    await expect(keyCard.getByTestId('tl-attached').filter({ hasText: '字幕で聞いた' })).toHaveCount(1);

    // "no session": no label and no card
    detail = await openRun();
    await detail.getByTestId('run-link-pick').click();
    await detail.getByTestId('run-link-null').click();
    await expect(detail.getByTestId('run-link-title')).toContainText('セッションなし');
    if (vp.w >= 900) await page.getByTestId('tl-pane-close').click(); else await page.keyboard.press('Escape');
    await expect(page.locator('[data-item-id="op:qa-i38-cap"]').getByTestId('tl-linked')).toHaveCount(0);
    await page.getByTestId('tl-filter-all').click();
    await expect(keyCard.getByTestId('tl-attached').filter({ hasText: '字幕で聞いた' })).toHaveCount(0);
    await expect(page.locator('[data-item-id="op:qa-i38-cap"]')).toHaveCount(1);
  });
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Issue #38 item 5a (S5): 要約を作る (one item) and 要約のないものをまとめて作る (batch). Bedrock is answered by page.route;
// nothing runs until a button is pressed. US312 per item, US313 batch (confirm, caps, cancel, failures), US314 user titles and the caption-text switch.
// ---------------------------------------------------------------------------------------------------------------------

const CONVERSE = /bedrock-runtime\.[a-z0-9-]+\.amazonaws\.com\/model\/.+\/converse$/;
const EN_LONG = 'The new service was announced today and it makes building agents faster and cheaper for every team. '.repeat(3);
const SUM_INPUT = { overview: 'qa-i38 要約: 新サービスの発表と、エージェント開発が速く安くなる話です。', points: ['発表'], announcements: [] };

type SeedConv = { id: string; min: number; title?: string; source?: string; text?: string };
type SeedCap = { id: string; min: number; short?: boolean; summary?: boolean };

async function seedSummaries(page: Page, o: { convs?: SeedConv[]; caps?: SeedCap[]; textOff?: boolean }) {
  await page.goto('/');
  await goTab(page, 'timeline');
  await expect(page.getByTestId('timeline')).toBeVisible();
  await expect.poll(() => page.evaluate(async () => (await indexedDB.databases()).some((d) => d.name === 'retranslate-oplog'))).toBe(true);
  await page.evaluate(async ({ convs, caps, en, textOff }) => {
    const open = (name: string) => new Promise<IDBDatabase>((res, rej) => { const q = indexedDB.open(name); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    const put = (db: IDBDatabase, store: string, rows: unknown[]) => new Promise<void>((res, rej) => {
      const tx = db.transaction(store, 'readwrite');
      rows.forEach((r) => tx.objectStore(store).put(r));
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
    const T = (min: number) => +new Date('2026-12-01T09:00:00-08:00') + min * 60_000;
    if (textOff) localStorage.setItem('oplogCaptionText', 'off');
    const main = await open('retranslate');
    await put(main, 'convSessions', convs.map((c: SeedConv) => ({
      id: c.id, startedAt: T(c.min), endedAt: T(c.min) + 60_000, langs: ['ja-JP', 'en-US'], partner: 'Alex',
      ...(c.title ? { title: c.title, titleSource: c.source ?? 'user' } : {}),
      items: [{ at: T(c.min), lang: 'ja-JP', original: c.text ?? `こんにちは ${c.id} の会話です`, translated: 'Hello' }, { at: T(c.min) + 5000, lang: 'en-US', original: 'Nice to meet you, how are you', translated: 'はじめまして' }],
    })));
    main.close();
    const op = await open('retranslate-oplog');
    await put(op, 'ops', caps.map((c: SeedCap) => ({ id: c.id, kind: 'captions', at: T(c.min), end: T(c.min) + 600_000, updatedAt: T(c.min) + 600_000, done: true, v: 1, data: { lines: 8, ar: false, textSaved: true } })));
    await put(op, 'texts', caps.map((c: SeedCap) => ({
      id: c.id, at: T(c.min), bytes: 1000,
      lines: Array.from({ length: 8 }, (_, i) => ({ at: T(c.min) + i * 1000, ja: `日本語 ${i}`, en: c.short ? `short ${i}` : `${en} ${i}` })),
      ...(c.summary ? { summary: { overview: 'qa-i38 既存の要約', points: [], notes: [], createdAt: 1, model: 'qa', sampled: false } } : {}),
    })));
    op.close();
  }, { convs: o.convs ?? [], caps: o.caps ?? [], en: EN_LONG, textOff: !!o.textOff });
  await page.reload();
  await goTab(page, 'timeline');
  await page.getByRole('tab', { name: /^12\/1/ }).click();
  await expect(page.getByTestId('tl-item').first()).toBeVisible();
}

/** Answers title requests (prompt has <conversation>) and summary requests (<transcript>). A prompt containing `failMark` is aborted. */
function fakeBedrock(page: Page, o: { failMark?: string; delay?: number } = {}) {
  const st = { conv: 0, caps: 0, failed: 0 };
  void page.route(CONVERSE, async (route: Route) => {
    if (route.request().method() === 'OPTIONS') return route.fallback();
    const body = route.request().postData() ?? '';
    if (o.failMark && body.includes(o.failMark)) { st.failed++; return route.abort('failed'); }
    if (o.delay) await new Promise((r) => setTimeout(r, o.delay));
    const json = (content: unknown[], stopReason: string) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ output: { message: { role: 'assistant', content } }, stopReason, usage: { inputTokens: 300, outputTokens: 30, totalTokens: 330 }, metrics: { latencyMs: 1 } }) });
    if (body.includes('<conversation>')) { st.conv++; return json([{ text: `qa-i38 作った題名 ${st.conv}` }], 'end_turn'); }
    if (body.includes('<transcript>')) { st.caps++; return json([{ toolUse: { toolUseId: 't1', name: 'caption_summary', input: SUM_INPUT } }], 'tool_use'); }
    return route.fallback();
  });
  return st;
}

const convRows = (page: Page) => page.evaluate(() => new Promise<{ id: string; title?: string; titleSource?: string }[]>((resolve, reject) => {
  const q = indexedDB.open('retranslate');
  q.onerror = () => reject(q.error);
  q.onsuccess = () => {
    const db = q.result;
    const g = db.transaction('convSessions').objectStore('convSessions').getAll();
    g.onsuccess = () => { resolve((g.result as any[]).map((s) => ({ id: s.id, title: s.title, titleSource: s.titleSource }))); db.close(); };
  };
}));

for (const vp of [{ w: 412, h: 915 }, { w: 1280, h: 800 }]) {
  test.describe(`US312 ${vp.w}`, () => {
  if (vp.w >= 900) test.use({ isMobile: false, hasTouch: false, userAgent: DESKTOP_UA });
  test(`US312 要約を作る: 1 件ずつ作り、失敗しても記録は変わらず、作った要約がカードに出る (${vp.w}x${vp.h})`, async ({ page }) => {
    await page.setViewportSize({ width: vp.w, height: vp.h });
    await seedSummaries(page, { convs: [{ id: 'qa-i38-s1', min: 0 }], caps: [{ id: 'qa-i38-k1', min: 30 }] });
    const conv = page.locator('[data-item-id="conv:qa-i38-s1"]');
    const cap = page.locator('[data-item-id="op:qa-i38-k1"]');
    await expect(conv.getByTestId('tl-summary-none')).toBeVisible();
    await expect(cap.getByTestId('tl-summary')).toHaveCount(0);
    const detail = page.getByTestId('tl-detail');

    // nothing runs on load; a failed call changes nothing and says why in Japanese
    const st = fakeBedrock(page, { failMark: 'qa-i38-s1' });
    expect(st.conv + st.caps + st.failed).toBe(0);
    await conv.locator('.tl-main').click();
    await expect(detail.getByTestId('tl-mksum-start')).toBeVisible();
    await detail.getByTestId('tl-mksum-start').click();
    await expect(detail.getByTestId('tl-mksum-error')).toContainText('要約を作れませんでした');
    await expect(detail.getByTestId('tl-mksum-start')).toBeVisible();
    expect((await convRows(page)).find((c) => c.id === 'qa-i38-s1')?.title).toBeUndefined();
    await shot(page, `312-error-${vp.w}`);
    await checkLayout(page, `312-${vp.w}`, { tabbar: vp.w < 900 });
    const box = await detail.getByTestId('tl-mksum-start').boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(40);

    // success: the title is stored as an AI title and shows on the card; the button is gone
    await page.unroute(CONVERSE);
    const ok = fakeBedrock(page);
    await detail.getByTestId('tl-mksum-start').click();
    await expect(conv.getByTestId('tl-summary')).toContainText('qa-i38 作った題名 1');
    await expect(detail.getByTestId('tl-mksum')).toHaveCount(0);
    expect((await convRows(page)).find((c) => c.id === 'qa-i38-s1')).toMatchObject({ title: 'qa-i38 作った題名 1', titleSource: 'ai' });
    expect(ok.conv).toBe(1);

    // a captions run: one call, the overview shows on the card and is kept after a reload
    if (vp.w < 900) await page.keyboard.press('Escape');
    await cap.locator('.tl-main').click();
    await detail.getByTestId('tl-mksum-start').click();
    if (vp.w >= 900) await page.getByTestId('tl-pane-close').click();
    await expect(cap.getByTestId('tl-summary')).toContainText('qa-i38 要約: 新サービス');
    expect(ok.caps).toBe(1);
    await page.reload();
    await goTab(page, 'timeline');
    await page.getByRole('tab', { name: /^12\/1/ }).click();
    await expect(page.locator('[data-item-id="op:qa-i38-k1"]').getByTestId('tl-summary')).toContainText('qa-i38 要約: 新サービス');
    await expect(page.getByTestId('tl-batch-open')).toHaveCount(0);
  });
  });
}

for (const vp of [{ w: 412, h: 915 }, { w: 1280, h: 800 }]) {
  test.describe(`US313 ${vp.w}`, () => {
  if (vp.w >= 900) test.use({ isMobile: false, hasTouch: false, userAgent: DESKTOP_UA });
  test(`US313 まとめて作る: 件数と費用を確認し、上限を守り、失敗と短い字幕は数えて報告する (${vp.w}x${vp.h})`, async ({ page }) => {
    await page.setViewportSize({ width: vp.w, height: vp.h });
    // 22 untitled conversations (the newest, s21, fails), 12 captions runs (the newest, k11, is too short), one run already summarized
    const convs = Array.from({ length: 22 }, (_, i) => ({ id: `qa-i38-s${i}`, min: i, text: i === 21 ? 'qa-i38-fail こんにちは' : undefined }));
    const caps = [...Array.from({ length: 12 }, (_, i) => ({ id: `qa-i38-k${i}`, min: 100 + i, short: i === 11 })), { id: 'qa-i38-kold', min: 200, summary: true }];
    await seedSummaries(page, { convs, caps });
    const st = fakeBedrock(page, { failMark: 'qa-i38-fail' });
    const open = page.getByTestId('tl-batch-open');
    await expect(open).toHaveText('要約のないものをまとめて作る (34)');
    expect((await open.boundingBox())!.height).toBeGreaterThanOrEqual(40);
    await shot(page, `313-open-${vp.w}`);
    await checkLayout(page, `313-${vp.w}`, { tabbar: vp.w < 900 });

    // the confirm shows the counts, the per-tap caps and a cost; "やめる" calls nothing
    await open.click();
    const dlg = page.getByRole('alertdialog');
    await expect(dlg).toContainText('会話 22 件と字幕 12 件');
    await expect(dlg).toContainText('会話 20 件と字幕 10 件');
    await expect(dlg).toContainText('Bedrock を 30 回');
    await expect(dlg).toContainText(/約 \d+ 円/);
    await shot(page, `313-confirm-${vp.w}`);
    await dlg.getByRole('button', { name: 'やめる' }).click();
    await expect(dlg).toHaveCount(0);
    expect(st.conv + st.caps + st.failed).toBe(0);

    await open.click();
    await page.getByRole('alertdialog').getByRole('button', { name: '作る' }).click();
    const result = page.getByTestId('tl-batch-result');
    await expect(result).toContainText('作成', { timeout: 60_000 });
    // newest 20 conversations s2..s21: 19 made, 1 failed. newest 10 runs k2..k11: 9 made, 1 skipped (short). Cap: s0, s1 and k0, k1 stay.
    await expect(result).toContainText('作成 28 件、スキップ 1 件、失敗 1 件');
    await expect(result).toContainText('字幕の英語が短いため 1 件');
    await expect(result).toContainText('AI を使えませんでした 1 件');
    expect(st.conv).toBe(19);
    expect(st.caps).toBe(9);
    const rows = await convRows(page);
    expect(rows.filter((c) => c.title).length).toBe(19);
    expect(rows.find((c) => c.id === 'qa-i38-s0')?.title).toBeUndefined();
    expect(rows.find((c) => c.id === 'qa-i38-s21')?.title).toBeUndefined();
    // still missing: s0, s1, s21 (failed), k0, k1, k11 (short) = 6
    await expect(open).toHaveText('要約のないものをまとめて作る (6)');
    await shot(page, `313-result-${vp.w}`);
    await checkLayout(page, `313r-${vp.w}`, { tabbar: vp.w < 900 });
  });

  test(`US313 まとめて作る: 途中でキャンセルすると、できた分は残り、新しい呼び出しは始まらない (${vp.w}x${vp.h})`, async ({ page }) => {
    await page.setViewportSize({ width: vp.w, height: vp.h });
    await seedSummaries(page, { convs: Array.from({ length: 6 }, (_, i) => ({ id: `qa-i38-s${i}`, min: i })) });
    const st = fakeBedrock(page, { delay: 700 });
    await page.getByTestId('tl-batch-open').click();
    await page.getByRole('alertdialog').getByRole('button', { name: '作る' }).click();
    await expect(page.getByTestId('tl-batch-progress')).toContainText(/ [1-3] \/ 6/, { timeout: 20_000 });
    await shot(page, `313-running-${vp.w}`);
    await page.getByTestId('tl-batch-cancel').click();
    const result = page.getByTestId('tl-batch-result');
    await expect(result).toContainText('中止しました。');
    const made = +/作成 (\d+) 件/.exec((await result.textContent()) ?? '')![1];
    expect(made).toBeGreaterThanOrEqual(1);
    expect(made).toBeLessThan(6);
    await page.waitForTimeout(1500); // no new call starts after cancel
    expect((await convRows(page)).filter((c) => c.title).length).toBe(made);
    expect(st.conv).toBeLessThanOrEqual(made + 1);
    await expect(page.getByTestId('tl-batch-open')).toHaveText(`要約のないものをまとめて作る (${6 - made})`);
  });
  });
}

for (const vp of [{ w: 412, h: 915 }, { w: 1280, h: 800 }]) {
  test.describe(`US314 ${vp.w}`, () => {
  if (vp.w >= 900) test.use({ isMobile: false, hasTouch: false, userAgent: DESKTOP_UA });
  test(`US314 自分で付けた題名と既存の要約は上書きされず、字幕の本文を保存しない設定では字幕は対象外 (${vp.w}x${vp.h})`, async ({ page }) => {
    await page.setViewportSize({ width: vp.w, height: vp.h });
    await seedSummaries(page, {
      convs: [{ id: 'qa-i38-u1', min: 0, title: '自分で付けた題名', source: 'user' }, { id: 'qa-i38-a1', min: 5, title: 'AI の題名', source: 'ai' }, { id: 'qa-i38-n1', min: 10 }],
      caps: [{ id: 'qa-i38-k1', min: 30 }, { id: 'qa-i38-k2', min: 40, summary: true }],
      textOff: true,
    });
    const st = fakeBedrock(page);
    // the caption-text switch is off: only the one untitled conversation is counted, and a run's detail has no button
    await expect(page.getByTestId('tl-batch-open')).toHaveText('要約のないものをまとめて作る (1)');
    await page.getByTestId('tl-batch-open').click();
    const dlg = page.getByRole('alertdialog');
    await expect(dlg).toContainText('会話 1 件と字幕 0 件');
    await expect(dlg).toContainText('字幕の本文を保存しない設定');
    await dlg.getByRole('button', { name: '作る' }).click();
    await expect(page.getByTestId('tl-batch-result')).toContainText('作成 1 件、スキップ 0 件、失敗 0 件');
    expect(st.conv).toBe(1);
    expect(st.caps).toBe(0);
    const rows = await convRows(page);
    expect(rows.find((c) => c.id === 'qa-i38-u1')).toMatchObject({ title: '自分で付けた題名', titleSource: 'user' });
    expect(rows.find((c) => c.id === 'qa-i38-a1')).toMatchObject({ title: 'AI の題名', titleSource: 'ai' });
    expect(rows.find((c) => c.id === 'qa-i38-n1')).toMatchObject({ title: 'qa-i38 作った題名 1', titleSource: 'ai' });
    await expect(page.getByTestId('tl-batch-open')).toHaveCount(0);

    // titled conversations and summarized runs have no 「要約を作る」; a run without a summary says why it cannot
    const detail = page.getByTestId('tl-detail');
    await page.locator('[data-item-id="conv:qa-i38-u1"] .tl-main').click();
    await expect(detail).toBeVisible();
    await expect(detail.getByTestId('tl-mksum')).toHaveCount(0);
    if (vp.w < 900) await page.keyboard.press('Escape');
    await page.locator('[data-item-id="op:qa-i38-k2"] .tl-main').click();
    await expect(detail.getByTestId('tl-mksum')).toHaveCount(0);
    if (vp.w < 900) await page.keyboard.press('Escape'); else await page.getByTestId('tl-pane-close').click();
    await page.locator('[data-item-id="op:qa-i38-k1"] .tl-main').click();
    await expect(detail.getByTestId('tl-mksum-off')).toBeVisible();
    await expect(detail.getByTestId('tl-mksum-start')).toHaveCount(0);
    expect(st.caps).toBe(0);
    await shot(page, `314-off-${vp.w}`);
    await checkLayout(page, `314-${vp.w}`, { tabbar: vp.w < 900 });
  });
  });
}

// US315: one real Bedrock call each (no mock): one untitled conversation and one captions run. Prints what the model wrote.
test('US315 実際の Bedrock で、会話の題名と字幕の要約を 1 件ずつ作る (412x915)', async ({ page }) => {
  await page.setViewportSize({ width: 412, height: 915 });
  await seedSummaries(page, {
    convs: [{ id: 'qa-i38-real', min: 0, text: 'すみません、このセッションの会場はどこですか? 午後のキーノートにも行きたいです。' }],
    caps: [{ id: 'qa-i38-realk', min: 30 }],
  });
  const conv = page.locator('[data-item-id="conv:qa-i38-real"]');
  const cap = page.locator('[data-item-id="op:qa-i38-realk"]');
  const detail = page.getByTestId('tl-detail');
  await conv.locator('.tl-main').click();
  await detail.getByTestId('tl-mksum-start').click();
  await expect(conv.getByTestId('tl-summary')).toBeVisible({ timeout: 30_000 });
  const title = (await conv.getByTestId('tl-summary').textContent()) ?? '';
  console.log('real conv title:', title, Array.from(title).length);
  expect(Array.from(title).length).toBeGreaterThanOrEqual(1);
  expect(Array.from(title).length).toBeLessThanOrEqual(30);
  await page.keyboard.press('Escape');
  await cap.locator('.tl-main').click();
  await detail.getByTestId('tl-mksum-start').click();
  await expect(cap.getByTestId('tl-summary')).toBeVisible({ timeout: 60_000 });
  console.log('real caps overview:', await cap.getByTestId('tl-summary').textContent());
});
