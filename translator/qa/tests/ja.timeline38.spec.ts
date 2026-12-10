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
  test(`US306 写真のズームバッジ: 開くボタンは無く、バッジで拡大する (${vp.w}x${vp.h})`, async ({ page }) => {
    await page.setViewportSize({ width: vp.w, height: vp.h });
    await seedDay(page);
    // no button nests another button, and no photo has an 開く button
    expect(await page.locator('.tl-list button button').count()).toBe(0);
    const photoRow = page.getByTestId('tl-item').filter({ hasText: 'qa-i38-p2' });
    await photoRow.scrollIntoViewIfNeeded();
    const badge = photoRow.getByTestId('zoom-open').first();
    await expect(badge).toBeVisible();
    const box = (await badge.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(40);
    expect(box.height).toBeGreaterThanOrEqual(40);
    // the full image is not loaded until the viewer opens: only thumbnails are object URLs while the list is shown
    await badge.click();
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
    // a burst: the grid tiles zoom too
    await page.keyboard.press('Escape');
    const burst = page.getByTestId('tl-item').filter({ hasText: 'qa-i38-b0' });
    await burst.scrollIntoViewIfNeeded();
    const tiles = burst.getByTestId('zoom-open');
    expect(await tiles.count()).toBeGreaterThanOrEqual(5);
    await tiles.nth(2).click();
    await expect(page.locator('dialog[open] img, [role="dialog"] img').last()).toBeVisible();
    await page.keyboard.press('Escape');
    await checkLayout(page, `306-${vp.w}`);
  });
}
