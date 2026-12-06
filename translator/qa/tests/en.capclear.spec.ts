import { expect, test } from '@playwright/test';
import { goTab, shot } from './helpers';

// Issue #3: 「クリア」 is now 画面の字幕を消す, moved away from 写真を撮る, and asks before clearing because it wipes
// what this screen shows (the saved record and any photo are not touched).

test('US140 字幕のクリアは、写真を撮るボタンから離れていて、確認してから消える', async ({ page }) => {
  await page.goto('/');
  await goTab(page, 'subs');
  await page.getByTestId('cap-toggle').click();
  await expect(page.locator('.status')).toHaveText(/LIVE/);
  await expect(page.locator('.sub-line:not(.partial) .ja').first()).toContainText(/[ぁ-んァ-ン一-龥]/, { timeout: 40_000 });

  // The two buttons are not adjacent any more.
  const clearBox = (await page.getByTestId('cap-clear').boundingBox())!;
  const photoBox = (await page.getByTestId('cap-photo').boundingBox())!;
  const micBox = (await page.getByTestId('cap-toggle').boundingBox())!;
  // Issue #32: start/stop is at the left edge, 写真を撮る at the right edge; クリア sits between them, away from both.
  expect(clearBox.x).toBeGreaterThan(micBox.x + micBox.width + 16);
  expect(photoBox.x).toBeGreaterThan(clearBox.x + clearBox.width + 16);
  await shot(page, '140-footer');

  // Cancelling leaves the subtitles on screen.
  const dialog = page.getByRole('alertdialog', { name: '画面の字幕を消しますか?' });
  await page.getByTestId('cap-clear').click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText(/今この画面に出ている字幕だけ/)).toBeVisible();
  await dialog.getByRole('button', { name: 'キャンセル' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('.sub-line').first()).toBeVisible();

  // Confirming clears the on-screen feed (captions keep running).
  await page.getByTestId('cap-clear').click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: '消す' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('.sub-line')).toHaveCount(0);
  await expect(page.locator('.status')).toHaveText(/LIVE/); // captions keep running after a clear

  // Nothing to clear once the feed is empty.
  await expect(page.getByTestId('cap-clear')).toBeDisabled();
});
