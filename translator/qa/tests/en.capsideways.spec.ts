import { expect, test } from '@playwright/test';
import { goTab, trackMedia } from './helpers';

// Issue #18: 字幕の横向き表示ボタン、日本語を英語より 3 割大きく。
test('US165 captions: sideways button rotates the subtitles and ja is 30% larger than en', async ({ page }) => {
  await trackMedia(page);
  await page.goto('/');
  await goTab(page, 'subs');
  await page.getByTestId('cap-toggle').click();
  await expect(page.locator('.sub-line .ja').first()).toBeVisible({ timeout: 30_000 });

  const px = (sel: string) => page.locator(sel).first().evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  for (let i = 0; i < 4; i++) {
    expect((await px('.sub-line .ja')) / (await px('.sub-line .en'))).toBeCloseTo(1.3, 2);
    await page.getByTestId('cap-larger').click();
  }
  for (let i = 0; i < 8; i++) await page.getByTestId('cap-smaller').click();
  expect((await px('.sub-line .ja')) / (await px('.sub-line .en'))).toBeCloseTo(1.3, 2);

  const vp = page.viewportSize()!;
  const root = page.getByTestId('cap-root');
  const rotate = page.getByTestId('cap-rotate');
  await expect(root).not.toHaveClass(/sideways/);
  const before = await page.locator('.subs').boundingBox();
  expect(before!.width).toBeGreaterThan(before!.height * 0.5);
  await rotate.click();
  await expect(root).toHaveClass(/sideways/);
  const box = (await page.locator('.subs').boundingBox())!;
  // Rotated 90deg: it now fills the screen's height and sits inside the screen.
  expect(box.height).toBeGreaterThan(vp.height * 0.8);
  expect(box.x).toBeGreaterThanOrEqual(-1);
  expect(box.x + box.width).toBeLessThanOrEqual(vp.width + 1);
  await expect(page.locator('.subs .sub-line').first()).toBeVisible();
  // Toolbar and footer stay usable.
  await expect(page.getByTestId('cap-toggle')).toBeVisible();
  await rotate.click();
  await expect(root).not.toHaveClass(/sideways/);
});
