import { expect, test } from '@playwright/test';
import { goTab, shot } from './helpers';

// US111: 字幕を実際に使うと、タイムラインに時間・行数・場所つきの項目が残り、本文を開ける (en.wav を英語の講演として流す)。
test('US111 字幕を使うと、時間と行数と場所つきでタイムラインに残り、本文を開ける', async ({ page }) => {
  await page.goto('/');
  await goTab(page, 'timeline');
  await expect.poll(() => page.evaluate(async () => (await indexedDB.databases()).some((d) => d.name === 'retranslate-oplog'))).toBe(true);
  // A recent location sample at the Venetian, so the item gets a place (the location log is otherwise off).
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((res, rej) => { const q = indexedDB.open('retranslate-timeline'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    await new Promise<void>((res, rej) => {
      const tx = db.transaction('fixes', 'readwrite');
      for (let i = -5; i <= 5; i++) tx.objectStore('fixes').put({ ts: Date.now() + i * 60_000, lat: 36.121, lng: -115.17, placeId: 'venetian' });
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
    db.close();
  });
  await goTab(page, 'subs');
  await page.getByTestId('cap-toggle').click();
  await expect(page.locator('.status')).toHaveText(/LIVE/);
  await expect(page.locator('.sub-line:not(.partial) .ja').first()).toContainText(/[ぁ-んァ-ン一-龥]/, { timeout: 40_000 });
  await page.getByTestId('cap-toggle').click();
  await expect(page.locator('.status')).toHaveText('停止中');

  await goTab(page, 'timeline');
  await page.getByTestId('tl-filter-usage').click();
  const item = page.getByTestId('tl-item').filter({ hasText: '字幕で聞いた' }).first();
  await expect(item).toBeVisible();
  await expect(item).toContainText(/\d+ 行/);
  await expect(item).not.toContainText('0 行');
  await expect(item).toContainText('The Venetian');
  await item.getByRole('button').first().click();
  await expect(page.getByTestId('tl-op-text')).toContainText(/welcome|invent/i);
  await shot(page, 'op06-real-captions');
  // clear は表示だけを消す: 記録の行数は残る。
});
