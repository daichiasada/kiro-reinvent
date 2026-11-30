import { expect, test } from '@playwright/test';
import { checkLayout, goTab, liveTracks, shot, trackMedia } from './helpers';

// US5: keynote captions.
test('US5 live Japanese captions for an English talk', async ({ page }) => {
  await trackMedia(page);
  await page.goto('/');
  await goTab(page, 'subs');
  await expect(page.getByText(/下の再生ボタンを押すと/)).toBeVisible();
  await checkLayout(page, 'captions-idle');
  await shot(page, '06-captions-idle');

  await page.getByTestId('cap-toggle').click();
  await expect(page.locator('.status')).toHaveText(/LIVE/);

  // A partial line shows up while the sentence is still being spoken…
  await expect(page.locator('.sub-line.partial').first()).toBeVisible({ timeout: 20_000 });
  await shot(page, '07-captions-partial');
  // …and becomes a final Japanese subtitle.
  await expect(page.locator('.sub-line:not(.partial) .ja').first()).toContainText(/[ぁ-んァ-ン一-龥]/, { timeout: 30_000 });
  await expect(page.locator('.sub-line .en').first()).toContainText(/welcome|invent/i);
  // Regression: the event name must not be translated literally (再発明).
  await expect(page.locator('.sub-line:not(.partial) .ja').first()).toContainText('re:Invent');
  await expect(page.locator('.subs')).not.toContainText('再発明');
  await checkLayout(page, 'captions-live');
  await shot(page, '08-captions-final');

  // Font size control changes the subtitle size.
  const size = () => page.locator('.subs').evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  const before = await size();
  await page.getByRole('button', { name: '文字を大きく' }).click();
  expect(await size()).toBeGreaterThan(before);

  // History and copy.
  await page.getByTestId('cap-history').click();
  await expect(page.locator('.subs.history')).toBeVisible();
  await shot(page, '09-captions-history');
  await page.getByTestId('cap-copy').click();
  await expect(page.getByRole('button', { name: /コピー済/ })).toBeVisible();
  const clip = await page.evaluate(() => navigator.clipboard.readText());
  expect(clip).toMatch(/welcome|invent/i);

  // Stop.
  await page.getByTestId('cap-toggle').click();
  await expect(page.locator('.status')).toHaveText('停止中');
  // Camera is still on as AR background; switching tabs must release everything (US9).
  await goTab(page, 'conv');
  await expect.poll(() => liveTracks(page)).toEqual([]);
});
