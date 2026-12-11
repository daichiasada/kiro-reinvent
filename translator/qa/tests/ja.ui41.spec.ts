import { expect, type Page, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { checkLayout, goTab, shot } from './helpers';

// Issue #41 (US329-US333): captions are centered with their transcript, photos open as a gallery, and the
// thumbnail has no zoom badge. Crop/rotate overlays stay. Seeded directly in the app's IndexedDB schema.
const png64 = readFileSync(path.join(import.meta.dirname, '../media/menu.png')).toString('base64');
const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const LINES = Array.from({ length: 30 }, (_, i) => ({ at: i * 2, ja: `qa41-ja${i} 日本語の字幕`, en: `qa41-en${i} english line` }));

async function seed(page: Page, photoCount = 2, burst = true) {
  await page.goto('/');
  await goTab(page, 'timeline');
  await expect(page.getByTestId('timeline')).toBeVisible();
  await expect.poll(() => page.evaluate(async () => (await indexedDB.databases()).some((d) => d.name === 'retranslate-oplog'))).toBe(true);
  await page.evaluate(async ({ b64, lines, count, burst }) => {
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
    await put(main, 'reports', [{ id: 'qa41-r', title: 'qa41 メモ', createdAt: T('08:00:00'), updatedAt: T('18:00:00') }]);
    const entries = [
      { id: 'qa41-p1', reportId: 'qa41-r', at: T('13:00:07'), kind: 'photo', photo, caption: 'qa41-p1' },
      { id: 'qa41-p2', reportId: 'qa41-r', at: T('13:00:50'), kind: 'photo', photo, caption: 'qa41-p2' },
    ].slice(0, count);
    // A separate unlinked burst exercises the timeline detail's photo-group provider.
    if (count > 1 && burst) entries.push(
      { id: 'qa41-g1', reportId: 'qa41-r', at: T('14:00:00'), kind: 'photo', photo, caption: 'qa41-g1' },
      { id: 'qa41-g2', reportId: 'qa41-r', at: T('14:00:05'), kind: 'photo', photo, caption: 'qa41-g2' },
      { id: 'qa41-g3', reportId: 'qa41-r', at: T('14:00:10'), kind: 'photo', photo, caption: 'qa41-g3' },
    );
    await put(main, 'entries', entries);
    main.close();
    const op = await open('retranslate-oplog');
    await put(op, 'ops', [{ id: 'qa41-cap', kind: 'captions', at: T('13:00:00'), end: T('13:01:00'), updatedAt: T('13:01:00'), done: true, v: 1, data: { lines: lines.length, ar: false, textSaved: true, photoIds: entries.filter((e) => e.id.startsWith('qa41-p')).map((e) => e.id) } }]);
    await put(op, 'texts', [{ id: 'qa41-cap', at: T('13:00:00'), lines: lines.map((l) => ({ ...l, at: T('13:00:00') + l.at * 1000 })), bytes: 2000 }]);
    op.close();
  }, { b64: png64, lines: LINES, count: photoCount, burst });
  await page.reload();
  await goTab(page, 'timeline');
  await page.getByRole('tab', { name: /^12\/1/ }).click();
  await expect(page.getByTestId('tl-item').first()).toBeVisible();
}

const currentSrc = (page: Page) => page.locator('[data-lightbox-page][data-current] img').getAttribute('src');

async function openRun(page: Page) {
  await page.locator('[data-item-id="op:qa41-cap"]').locator('.tl-main').click();
  const run = page.getByTestId('tl-detail').getByTestId('cap-run');
  await expect(run).toBeVisible();
  return run;
}

for (const vp of [{ w: 412, h: 915 }, { w: 1280, h: 800 }]) {
  test.describe(`US329 ${vp.w}`, () => {
    if (vp.w >= 900) test.use({ isMobile: false, hasTouch: false, userAgent: DESKTOP_UA });
    test(`US329 字幕は中央の写真と文字起こしが対応し、拡大表示も次の写真へ進める (${vp.w}x${vp.h})`, async ({ page }) => {
      await page.setViewportSize({ width: vp.w, height: vp.h });
      await seed(page);
      const run = await openRun(page);
      await expect(run).toHaveAttribute('data-layout', 'stack');
      await expect(run).not.toHaveClass(/two/);
      if (vp.w >= 900) {
        await expect(page.getByTestId('tl-cap-full')).toBeVisible();
        await expect(page.getByTestId('timeline')).toHaveCount(0); // the list is hidden, not a squeezed side pane
      }
      await expect(run.getByTestId('cap-run-photo')).toHaveCount(1);
      await expect(run.getByTestId('tl-op-line')).toHaveCount(30);
      await expect(run.locator('.zoom-hit .zoom-badge')).toHaveCount(0);
      const [pb, sb] = await page.evaluate(([a, b]) => [a, b].map((id) => { const r = document.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; }), ['tl-op-photos', 'tl-op-text']);
      const runWidth = (await run.boundingBox())!.width;
      if (runWidth >= 768) {
        // Wide container (48rem): photo on the left, lines on the right, same top, no horizontal overflow.
        expect(pb.x + pb.width).toBeLessThanOrEqual(sb.x + 1);
        expect(Math.abs(pb.y - sb.y)).toBeLessThanOrEqual(2);
        expect(sb.x + sb.width).toBeLessThanOrEqual(page.viewportSize()!.width + 1);
      } else {
        // Narrow container: stacked, photo above the lines, centered on each other.
        expect(pb.y + pb.height).toBeLessThanOrEqual(sb.y + 1);
        expect(Math.abs((pb.x + pb.width / 2) - (sb.x + sb.width / 2))).toBeLessThanOrEqual(2);
      }
      const photoBox = (await run.getByTestId('cap-run-photo').boundingBox())!;
      const detailBox = (await page.getByTestId('tl-detail').boundingBox())!;
      expect(photoBox.width).toBeGreaterThanOrEqual(detailBox.width * (runWidth >= 768 ? 0.3 : 0.5) - 1);
      await expect(run.locator('[data-testid="tl-op-line"][data-near="true"]').nth(2)).toContainText('qa41-ja3');
      // The photo itself opens Astryx gallery mode, starting at the current photo.
      await run.getByTestId('zoom-open').click();
      const dialog = page.locator('dialog.astryx-lightbox');
      await expect(dialog).toBeVisible();
      const next = dialog.getByRole('button', { name: 'Next' });
      await expect(next).toBeVisible();
      const first = await currentSrc(page);
      await next.click();
      await expect.poll(() => currentSrc(page)).not.toBe(first);
      const second = await currentSrc(page);
      await page.keyboard.press('ArrowLeft');
      await expect.poll(() => currentSrc(page)).not.toBe(second);
      await page.keyboard.press('Escape');
      // The run's own previous/next controls keep the photo and transcript in step.
      await run.getByTestId('cap-run-next').click();
      await expect(run.getByTestId('cap-run-photo')).toHaveAttribute('data-photo-index', '1');
      await expect(run.locator('[data-testid="tl-op-line"][data-near="true"]').nth(2)).toContainText('qa41-ja25');
      await shot(page, `i41-captions-${vp.w}`);
      await checkLayout(page, `i41-captions-${vp.w}`, { tabbar: vp.w < 900 });
    });
  });
}

for (const vp of [{ w: 360, h: 780 }, { w: 1280, h: 800 }]) {
  test.describe(`US330 ${vp.w}`, () => {
    if (vp.w >= 900) test.use({ isMobile: false, hasTouch: false, userAgent: DESKTOP_UA });
    test(`US330 タイムラインの写真群は左右ボタンと矢印キーで次へ進める (${vp.w}x${vp.h})`, async ({ page }) => {
      await page.setViewportSize({ width: vp.w, height: vp.h });
      await seed(page);
      const card = page.locator('[data-item-id="op:qa41-cap"]');
      await expect(card.getByTestId('tl-run-photo')).toHaveCount(2);
      await card.getByTestId('tl-run-photo').first().getByTestId('zoom-open').click();
      let dialog = page.locator('dialog.astryx-lightbox');
      await expect(dialog).toBeVisible();
      let next = dialog.getByRole('button', { name: 'Next' });
      await expect(next).toBeVisible();
      const box = (await next.boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(40);
      expect(box.height).toBeGreaterThanOrEqual(40);
      const first = await currentSrc(page);
      await next.click();
      await expect.poll(() => currentSrc(page)).not.toBe(first);
      await page.keyboard.press('Escape');

      // The detail's burst/photo-group grid is also one gallery.
      const burst = page.locator('[data-item-id="entry:qa41-g1"]');
      await burst.scrollIntoViewIfNeeded();
      await burst.locator('.tl-main').click();
      const group = page.getByTestId('tl-group');
      await expect(group).toBeVisible();
      await expect(group.getByTestId('tl-group-photo')).toHaveCount(3);
      await group.getByTestId('zoom-open').first().click();
      dialog = page.locator('dialog.astryx-lightbox');
      await expect(dialog).toBeVisible();
      next = dialog.getByRole('button', { name: 'Next' });
      await expect(next).toBeVisible();
      const groupFirst = await currentSrc(page);
      await page.keyboard.press('ArrowRight');
      await expect.poll(() => currentSrc(page)).not.toBe(groupFirst);
      await page.keyboard.press('Escape');
      await shot(page, `i41-timeline-${vp.w}`);
      await checkLayout(page, `i41-timeline-${vp.w}`, { tabbar: vp.w < 900 });
    });
  });
}

for (const vp of [{ w: 412, h: 915 }, { w: 1280, h: 800 }]) {
  test.describe(`US331 ${vp.w}`, () => {
    if (vp.w >= 900) test.use({ isMobile: false, hasTouch: false, userAgent: DESKTOP_UA });
    test(`US331 メモの写真もギャラリーで、トリミング・回転アイコンは残る (${vp.w}x${vp.h})`, async ({ page }) => {
      await page.setViewportSize({ width: vp.w, height: vp.h });
      await seed(page, 2, false);
      await goTab(page, 'memo');
      const row = page.getByRole('button', { name: /qa41 メモ/ });
      await expect(row).toBeVisible();
      await row.click();
      const entries = page.getByTestId('memo-entry');
      await expect(entries).toHaveCount(2);
      await expect(page.locator('.zoom-hit .zoom-badge')).toHaveCount(0);
      const firstEntry = entries.first();
      await expect(firstEntry.getByTestId('memo-entry-rotate-right')).toBeVisible();
      await firstEntry.getByTestId('memo-entry-rotate-right').click();
      await expect(firstEntry.getByTestId('memo-entry-restore')).toBeVisible();
      await firstEntry.getByTestId('memo-entry-restore').click();
      await expect(firstEntry.getByTestId('memo-entry-restore')).toHaveCount(0);
      await firstEntry.getByTestId('memo-entry-crop').click();
      await expect(page.getByTestId('memo-crop')).toBeVisible();
      await page.keyboard.press('Escape');
      if (await page.getByTestId('memo-crop').isVisible().catch(() => false)) {
        await page.getByTestId('memo-crop').getByRole('button', { name: /キャンセル|閉じる|戻る/ }).first().click();
      }
      await expect(page.getByTestId('memo-crop')).toHaveCount(0);
      await firstEntry.getByTestId('zoom-open').click();
      const dialog = page.locator('dialog.astryx-lightbox');
      await expect(dialog).toBeVisible();
      const next = dialog.getByRole('button', { name: 'Next' });
      await expect(next).toBeVisible();
      const first = await currentSrc(page);
      await next.click();
      await expect.poll(() => currentSrc(page)).not.toBe(first);
      await page.keyboard.press('Escape');
      await shot(page, `i41-memo-${vp.w}`);
      await checkLayout(page, `i41-memo-${vp.w}`, { tabbar: vp.w < 900 });
    });
  });
}

for (const vp of [{ w: 360, h: 780 }, { w: 1280, h: 800 }]) {
  test.describe(`US332 ${vp.w}`, () => {
    if (vp.w >= 900) test.use({ isMobile: false, hasTouch: false, userAgent: DESKTOP_UA });
    test(`US332 過去の字幕も中央の写真と本文で、写真を左右に送れる (${vp.w}x${vp.h})`, async ({ page }) => {
      await page.setViewportSize({ width: vp.w, height: vp.h });
      await seed(page);
      await goTab(page, 'subs');
      await page.getByTestId('cap-past').click();
      await page.getByTestId('cap-hist-run').first().click();
      const run = page.getByTestId('cap-hist-detail').getByTestId('cap-run');
      await expect(run).toBeVisible();
      await expect(run).toHaveAttribute('data-layout', 'stack');
      await expect(run).not.toHaveClass(/two/);
      await expect(run.getByTestId('cap-run-photo')).toHaveCount(1);
      await expect(run.locator('.zoom-hit .zoom-badge')).toHaveCount(0);
      const [pb, sb] = await page.evaluate(([a, b]) => [a, b].map((id) => { const r = document.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; }), ['cap-hist-photos', 'cap-hist-lines']);
      expect(pb.y + pb.height).toBeLessThanOrEqual(sb.y + 1);
      expect(Math.abs((pb.x + pb.width / 2) - (sb.x + sb.width / 2))).toBeLessThanOrEqual(2);
      await run.getByTestId('zoom-open').click();
      const dialog = page.locator('dialog.astryx-lightbox');
      await expect(dialog).toBeVisible();
      const next = dialog.getByRole('button', { name: 'Next' });
      await expect(next).toBeVisible();
      const first = await currentSrc(page);
      await next.click();
      await expect.poll(() => currentSrc(page)).not.toBe(first);
      await page.keyboard.press('Escape');
      await shot(page, `i41-history-${vp.w}`);
      await checkLayout(page, `i41-history-${vp.w}`, { tabbar: vp.w < 900 });
    });
  });
}

test('US333 写真が1枚だけのときはギャラリーの矢印を出さない', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await seed(page, 1);
  await goTab(page, 'subs');
  await page.getByTestId('cap-past').click();
  await page.getByTestId('cap-hist-run').first().click();
  const run = page.getByTestId('cap-hist-detail').getByTestId('cap-run');
  await run.getByTestId('zoom-open').click();
  const dialog = page.locator('dialog.astryx-lightbox');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Next' })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Previous' })).toHaveCount(0);
  await page.keyboard.press('Escape');
});
