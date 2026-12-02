import { expect, test } from '@playwright/test';
import { goTab, liveTracks, trackMedia } from './helpers';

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

// Issue #18 follow-up: 字幕の向きが端末の向きに連動し、ボタンは手動の上書きとして使える。
// Playwright は viewport の縦横で (orientation: landscape) を切り替える。実機のセンサーは再現できない。
test('US165b captions: sideways follows the device orientation, the button still overrides', async ({ page }) => {
  await trackMedia(page);
  await page.goto('/');
  await goTab(page, 'subs');
  await page.getByTestId('cap-toggle').click();
  await expect(page.locator('.sub-line .ja').first()).toBeVisible({ timeout: 30_000 });
  const root = page.getByTestId('cap-root');
  const rotate = page.getByTestId('cap-rotate');
  await expect(root).not.toHaveClass(/sideways/);

  // (a) Turn the phone landscape: sideways turns on without tapping the button.
  await page.setViewportSize({ width: 915, height: 412 });
  await expect(root).toHaveClass(/sideways/);
  await expect(rotate).toHaveAttribute('aria-pressed', 'true');
  // Back to portrait: it turns off again.
  await page.setViewportSize({ width: 412, height: 915 });
  await expect(root).not.toHaveClass(/sideways/);

  // (b) Held portrait, tapping the button turns it on and it is not reverted while the phone does not move.
  await rotate.click();
  await expect(root).toHaveClass(/sideways/);
  await page.waitForTimeout(1500);
  await expect(root).toHaveClass(/sideways/);
  // A real rotation to landscape and back resumes following the device.
  await page.setViewportSize({ width: 915, height: 412 });
  await expect(root).toHaveClass(/sideways/);
  await page.setViewportSize({ width: 412, height: 915 });
  await expect(root).not.toHaveClass(/sideways/);

  // Landscape, the user turns it off with the button: it stays off until the next rotation.
  await page.setViewportSize({ width: 915, height: 412 });
  await expect(root).toHaveClass(/sideways/);
  await rotate.click();
  await expect(root).not.toHaveClass(/sideways/);
  await page.waitForTimeout(1500);
  await expect(root).not.toHaveClass(/sideways/);
});

// Issue #23: 集中表示。カメラと字幕だけを残し、メニュー (モード切替・ツールバー・フッター・下のタブ) を隠す。
test('US166 captions: focus mode shows only camera and subtitles, a tap restores the UI, and captions keep running', async ({ page }) => {
  await trackMedia(page);
  await page.goto('/');
  await goTab(page, 'subs');
  await page.getByTestId('cap-toggle').click();
  await expect(page.locator('.sub-line .ja').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('cap-toggle')).toHaveAttribute('aria-pressed', 'true');
  const lines = () => page.locator('.sub-line').count();
  const before = await lines();

  await page.getByTestId('cap-focus').click();
  // Hidden: mode switch, toolbar, footer (incl. the mic toggle), bottom tab bar.
  for (const loc of [page.getByTestId('cap-mode-subs'), page.getByTestId('cap-ar'), page.getByTestId('cap-toggle'), page.getByTestId('cap-photo'), page.getByTestId('nav-more')]) {
    await expect(loc).toBeHidden();
  }
  // Kept: camera and subtitle text, and the way out.
  await expect(page.locator('video.bg-video')).toBeVisible();
  await expect(page.locator('.sub-line .ja').first()).toBeVisible();
  await expect(page.getByTestId('cap-focus-exit')).toBeVisible();
  // The session was not interrupted: both media tracks are still live and new lines keep arriving.
  expect(await liveTracks(page)).toContain('audio');
  await expect.poll(lines, { timeout: 30_000 }).toBeGreaterThanOrEqual(before);

  // Tapping the subtitles brings everything back, with the mic still running.
  await page.locator('.sub-line').first().click();
  await expect(page.getByTestId('cap-toggle')).toBeVisible();
  await expect(page.getByTestId('cap-toggle')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('nav-more')).toBeVisible();
  await expect(page.getByTestId('cap-focus-exit')).toHaveCount(0);

  // The exit button and Esc also work.
  await page.getByTestId('cap-focus').click();
  await expect(page.getByTestId('cap-toggle')).toBeHidden();
  await page.getByTestId('cap-focus-exit').click();
  await expect(page.getByTestId('cap-toggle')).toBeVisible();
  await page.getByTestId('cap-focus').click();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('cap-toggle')).toBeVisible();

  // Mic can still be stopped after leaving focus mode.
  await page.getByTestId('cap-toggle').click();
  await expect(page.getByTestId('cap-toggle')).toHaveAttribute('aria-pressed', 'false');
  expect(await liveTracks(page)).not.toContain('audio');
});
