import { expect, type Page, test } from '@playwright/test';
import { copyFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { checkLayout, goTab, shot } from './helpers';

// US149: 写真をグループにまとめ、タイムラインに出す代表写真を選べる (Issue #8)。
// Seed data is written straight into IndexedDB like ja.timeline.spec.ts.
const png64 = readFileSync(path.join(import.meta.dirname, '../media/menu.png')).toString('base64');
const catalog = JSON.parse(readFileSync(path.join(import.meta.dirname, '../../web/src/data/events.json'), 'utf8')) as { events: { id: string; code?: string }[] };
const KEY = catalog.events.find((e) => e.code === 'SNR302' && e.id.includes('2026-11-30'))!.id; // 11/30 9:00-10:00
const SESSION_PHOTOS = ['qa-pg-s1', 'qa-pg-s2', 'qa-pg-s3', 'qa-pg-s4', 'qa-pg-s5'];

async function seed(page: Page) {
  await page.goto('/');
  await goTab(page, 'timeline');
  await expect(page.getByTestId('timeline')).toBeVisible();
  await page.evaluate(async ({ b64, key }) => {
    const photo = await fetch(`data:image/png;base64,${b64}`).then((r) => r.blob());
    const open = (name: string) => new Promise<IDBDatabase>((res, rej) => { const q = indexedDB.open(name); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    const put = (db: IDBDatabase, store: string, rows: unknown[]) => new Promise<void>((res, rej) => {
      const tx = db.transaction(store, 'readwrite');
      rows.forEach((r) => tx.objectStore(store).put(r));
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
    const t = (s: string) => +new Date(s);
    const main = await open('retranslate');
    await put(main, 'reports', [{ id: 'qa-pg-r1', title: 'qa-pg 写真', createdAt: t('2026-11-30T09:00:00-08:00'), updatedAt: t('2026-11-30T17:00:00-08:00') }]);
    const p = (id: string, hm: string) => ({ id, reportId: 'qa-pg-r1', at: t(`2026-11-30T${hm}:00-08:00`), kind: 'photo', photo, caption: id });
    await put(main, 'entries', [
      // keynote session 9:00-10:00: five photos
      p('qa-pg-s1', '09:10'), p('qa-pg-s2', '09:20'), p('qa-pg-s3', '09:30'), p('qa-pg-s4', '09:40'), p('qa-pg-s5', '09:50'),
      // burst at 13:00 / 13:05 / 13:12 (each within 10 min of the previous)
      p('qa-pg-b1', '13:00'), p('qa-pg-b2', '13:05'), p('qa-pg-b3', '13:12'),
      // 11 min apart: stay separate
      p('qa-pg-x1', '15:00'), p('qa-pg-x2', '15:11'),
      // a lone photo
      p('qa-pg-one', '18:00'),
    ]);
    await put(main, 'plans', [{ eventId: key, status: 'attended', stampedAt: t('2026-11-30T09:02:00-08:00'), via: 'geofence', stampVenue: 'venetian' }]);
    main.close();
  }, { b64: png64, key: KEY });
  await page.reload();
  await goTab(page, 'timeline');
  await page.getByRole('tab', { name: /^11\/30/ }).click();
}

const rows = (page: Page) => page.getByTestId('tl-item');
const rowOf = (page: Page, id: string) => page.locator(`[data-testid="tl-item"][data-item-id="entry:${id}"]`);
const sessionRow = (page: Page) => rows(page).filter({ hasText: 'SNR302' }).first();
const closeSheet = (page: Page) => expect(async () => {
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('tl-detail')).toHaveCount(0, { timeout: 1500 });
}).toPass({ timeout: 15_000 });
const coverIdOfSession = (page: Page) => sessionRow(page).locator('[data-testid="tl-attached"] img').first().getAttribute('alt');

test('US149 写真のグループ: 1つの代表写真に畳む、バーストはまとまる、代表を選べて再読み込み後も残り、書き出しにも載る', async ({ page }, info) => {
  await seed(page);

  // Session card: one cover thumbnail with "+4枚" instead of five thumbnails.
  await expect(sessionRow(page).getByTestId('tl-attached')).toHaveCount(1);
  await expect(sessionRow(page).getByTestId('tl-photo-count')).toHaveText('+4枚');
  const firstAlt = await coverIdOfSession(page);
  expect(firstAlt).toContain('9:10');

  // Burst of 3 unattached photos collapses to one row; 11 min apart and a lone photo stay as they are.
  await expect(rowOf(page, 'qa-pg-b1')).toHaveCount(1);
  await expect(rowOf(page, 'qa-pg-b1').getByTestId('tl-photo-count')).toHaveText('+2枚');
  await expect(rowOf(page, 'qa-pg-b2')).toHaveCount(0);
  await expect(rowOf(page, 'qa-pg-b3')).toHaveCount(0);
  await expect(rowOf(page, 'qa-pg-x1')).toHaveCount(1);
  await expect(rowOf(page, 'qa-pg-x2')).toHaveCount(1);
  await expect(rowOf(page, 'qa-pg-one')).toHaveCount(1);
  await expect(rowOf(page, 'qa-pg-one').getByTestId('tl-photo-count')).toHaveCount(0);
  await expect(rowOf(page, 'qa-pg-x1').getByTestId('tl-photo-count')).toHaveCount(0);

  await shot(page, 'photogroup-timeline');
  await checkLayout(page, 'photogroup-timeline');

  // Detail: all five photos are listed, and the third becomes the cover.
  await sessionRow(page).getByRole('button').first().click();
  await expect(page.getByTestId('tl-detail')).toBeVisible();
  await expect(page.getByTestId('tl-group-photo')).toHaveCount(5);
  await expect(page.getByTestId('tl-cover-set')).toHaveCount(4); // the current cover has no button
  await shot(page, 'photogroup-detail');
  await checkLayout(page, 'photogroup-detail', { tabbar: false });
  await page.getByTestId('tl-group-photo').nth(2).getByTestId('tl-cover-set').click();
  await expect(page.getByTestId('tl-group-photo').nth(2)).toContainText('(代表)');
  await closeSheet(page);
  expect(await coverIdOfSession(page)).toContain('9:30');
  await expect(sessionRow(page).getByTestId('tl-photo-count')).toHaveText('+4枚');

  // Persists after reload.
  await page.reload();
  await goTab(page, 'timeline');
  await page.getByRole('tab', { name: /^11\/30/ }).click();
  expect(await coverIdOfSession(page)).toContain('9:30');

  // Burst: choose the last photo as cover; the single row now shows it.
  const burstImg = rowOf(page, 'qa-pg-b1').locator('img.tl-photo');
  const srcBefore = await burstImg.getAttribute('src');
  await rowOf(page, 'qa-pg-b1').getByRole('button').first().click();
  await expect(page.getByTestId('tl-group-photo')).toHaveCount(3);
  await page.getByTestId('tl-group-photo').nth(2).getByTestId('tl-cover-set').click();
  await expect(page.getByTestId('tl-group-photo').nth(2)).toContainText('(代表)');
  await closeSheet(page);
  await expect(burstImg).not.toHaveAttribute('src', srcBefore!); // the row now shows another photo (the new cover)
  await expect(rowOf(page, 'qa-pg-b1').getByTestId('tl-photo-count')).toHaveText('+2枚');

  // Export carries the cover flag and still every photo.
  await page.getByTestId('tl-export-open').click();
  const d = page.waitForEvent('download');
  await page.getByTestId('tl-export-json').click();
  const dl = await d;
  const out = path.join(path.dirname((await dl.path())!), `${Date.now()}-pg.json`);
  copyFileSync((await dl.path())!, out);
  const parsed = JSON.parse(readFileSync(out, 'utf8')) as { items: { id: string; kind: string; cover?: boolean }[] };
  const photos = parsed.items.filter((i) => i.kind === 'photo');
  expect(photos.length).toBeGreaterThanOrEqual(11);
  expect(photos.filter((i) => i.cover).map((i) => i.id).sort()).toEqual(['entry:qa-pg-b3', 'entry:qa-pg-s3']);
  void info;
});

test('US149 360px でも、グループの行が横にはみ出さず、押せる大きさ', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await seed(page);
  await shot(page, 'photogroup-timeline-360');
  await checkLayout(page, 'photogroup-timeline-360');
  await sessionRow(page).getByRole('button').first().click();
  await expect(page.getByTestId('tl-group-photo')).toHaveCount(5);
  await shot(page, 'photogroup-detail-360');
  await checkLayout(page, 'photogroup-detail-360', { tabbar: false });
  const over = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('[data-testid="tl-group-photo"]')].some((e) => e.scrollWidth > e.clientWidth + 1));
  expect(over).toBe(false);
});
