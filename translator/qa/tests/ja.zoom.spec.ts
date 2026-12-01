import { expect, type Page, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { goTab, shot, storeCount } from './helpers';

// US136: 画像を表示する場所では、タップして拡大 (ピンチ / ダブルタップ / ボタン) できる。
const photo = path.join(import.meta.dirname, '../media/menu.png');
const png64 = readFileSync(photo).toString('base64');

/** The fullscreen viewer: opens, zooms in on a double tap and back on another, closes with Escape. */
export async function checkZoomViewer(page: Page, tag: string) {
  const lb = page.locator('dialog.astryx-lightbox');
  await expect(lb).toBeVisible();
  const img = lb.locator('img').first();
  await expect(img).toBeVisible();
  expect(await img.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0)).toBe(true);
  const w0 = (await img.boundingBox())!.width;
  await img.dblclick();
  await expect.poll(async () => (await img.boundingBox())!.width, { timeout: 5000 }).toBeGreaterThan(w0 * 1.5);
  await shot(page, `136-zoom-${tag}`);
  await img.dblclick();
  await expect.poll(async () => (await img.boundingBox())!.width, { timeout: 5000 }).toBeLessThan(w0 * 1.2);
  await page.keyboard.press('Escape');
  await expect(lb).toBeHidden();
}

test('US136 メモの写真をタップすると拡大して見られる (ダブルタップで拡大・もう一度で戻る・Escape で閉じる)', async ({ page }) => {
  await page.goto('/');
  await goTab(page, 'memo');
  await page.getByTestId('memo-new').click();
  await page.locator('input[type=file]:not([capture])').setInputFiles(photo);
  await expect(page.locator('.entry-photo')).toBeVisible();
  const open = page.locator('.zoom-frame').filter({ has: page.locator('.entry-photo') }).getByTestId('zoom-open');
  await expect(open).toHaveAccessibleName(/拡大/);
  await open.click();
  await checkZoomViewer(page, 'memo');
});

test('US136b カメラの履歴の写真は、AR ラベルを押せるまま、角のボタンで拡大できる', async ({ page }) => {
  await page.goto('/');
  await goTab(page, 'memo'); // the memo tab opens (and creates) the shared database
  await expect.poll(() => page.evaluate(async () => (await indexedDB.databases()).some((d) => d.name === 'retranslate'))).toBe(true);
  await page.evaluate(async (b64) => {
    const blob = await fetch(`data:image/png;base64,${b64}`).then((r) => r.blob());
    const d = await new Promise<IDBDatabase>((res, rej) => { const q = indexedDB.open('retranslate'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    await new Promise<void>((res, rej) => {
      const tx = d.transaction('camShots', 'readwrite');
      tx.objectStore('camShots').put({ id: 'qa-zoom-1', at: Date.now(), image: blob, thumb: blob, width: 800, height: 600, boxes: [{ id: 1, text: 'Coffee', ja: 'コーヒー', x: 0.1, y: 0.2, w: 0.3, h: 0.1 }] });
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
    d.close();
  }, png64);
  await page.reload();
  await goTab(page, 'cam');
  await page.getByTestId('cam-history-open').click();
  const sheet = page.getByRole('dialog', { name: 'カメラの履歴' });
  await sheet.getByTestId('cam-shot').click();
  const stage = sheet.getByTestId('cam-shot-stage');
  await expect(stage.locator('img.bg-video')).toBeVisible();
  await stage.getByTestId('zoom-open').click();
  await checkZoomViewer(page, 'camera');
  expect(await storeCount(page, 'camShots')).toBe(1);
});
