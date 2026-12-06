import { expect, test } from '@playwright/test';
import { checkLayout, goTab, shot } from './helpers';

// US202 (Issue #28): runs with the English fake microphone (en.wav), so it lives in the en project.
const CONVERSE = /bedrock-runtime\.[a-z0-9-]+\.amazonaws\.com\/model\/.+\/converse$/;

test('US202 字幕を止めたあとのお知らせから、その字幕の「次のセッション」を開ける', async ({ page }) => {
  // Real captions run (fake microphone: en.wav), real clock; Bedrock is blocked (only the way in is tested here).
  await page.goto('/');
  await goTab(page, 'subs');
  const bodies: string[] = [];
  await page.route(CONVERSE, (route) => { bodies.push(route.request().postData() ?? ''); return route.abort('failed'); });
  await page.getByTestId('cap-toggle').click();
  await expect(page.locator('.status')).toHaveText(/LIVE/);
  // Long enough to read (120 English characters).
  await expect.poll(() => page.locator('.sub-line:not(.partial) .en').allTextContents().then((t) => t.join(' ').length), { timeout: 90_000 }).toBeGreaterThan(160);
  await page.getByTestId('cap-toggle').click();
  await expect(page.locator('.status')).toContainText('停止中');
  await expect(page.getByTestId('cap-toast')).toContainText('字幕を保存しました');
  await checkLayout(page, 'cap-toast-next');
  await page.getByTestId('cap-toast-next').click();
  await expect(page.getByTestId('next-view')).toBeVisible();
  // The real clock is after the conference here, so nothing is upcoming and the ended sessions can be searched instead.
  await expect(page.getByTestId('next-none').or(page.getByTestId('next-failed')).or(page.getByTestId('next-short')).first()).toBeVisible({ timeout: 30_000 });
  await shot(page, '202-next-from-toast');
  expect(bodies.length).toBeLessThanOrEqual(1);
});

