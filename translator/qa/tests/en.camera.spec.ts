import { expect, test } from '@playwright/test';
import { checkLayout, goTab, liveTracks, shot, trackMedia } from './helpers';

test.beforeEach(async ({ page }) => {
  await trackMedia(page);
  await page.goto('/');
  await goTab(page, 'cam');
});

// US6: live AR overlay.
test('US6 live overlay shows Japanese on top of English lines', async ({ page }) => {
  const labels = page.locator('.ar-label');
  await expect(labels.first()).toBeVisible({ timeout: 30_000 });
  expect(await labels.count()).toBeGreaterThanOrEqual(4);
  await expect(labels.filter({ hasText: /朝食|メニュー|コーヒー|トースト|ジュース/ }).first()).toBeVisible();

  // Every label must sit inside the visible stage.
  const stage = await page.locator('.stage').boundingBox();
  for (const b of await labels.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().toJSON()))) {
    expect.soft(b.left >= stage!.x - 1 && b.top >= stage!.y - 1 && b.bottom <= stage!.y + stage!.height + 1, 'label inside stage').toBe(true);
  }
  await checkLayout(page, 'camera-live');
  await shot(page, '10-camera-live');
});

// US7: freeze, tap a label, hear it.
test('US7 freeze frame, inspect a label and play it aloud', async ({ page }) => {
  await expect(page.locator('.ar-label').first()).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'シャッター' }).click();
  await expect(page.locator('img.bg-video')).toBeVisible();
  await expect(page.getByRole('button', { name: /カメラに戻る/ })).toBeVisible();
  const label = page.locator('.ar-label').filter({ hasText: /コーヒー/ }).first();
  await expect(label).toBeVisible({ timeout: 20_000 });
  await label.click();
  const card = page.getByTestId('cam-card');
  await expect(card).toContainText(/Coffee/);
  await shot(page, '11-camera-card');
  await checkLayout(page, 'camera-card');

  const polly = page.waitForRequest((r) => r.url().includes('polly.us-west-2'));
  await card.getByRole('button', { name: /英語を再生/ }).click();
  await polly;

  // The card has a real close button (keyboard reachable), not only a tap-anywhere target.
  await card.getByRole('button', { name: '閉じる' }).click();
  await expect(card).toHaveCount(0);
  await label.click();
  await expect(card).toBeVisible();

  // US12: keep the photo (with its translation) in the memo.
  await page.getByTestId('cam-save-photo').click();
  await expect(page.getByText(/に保存しました/).first()).toBeVisible();

  await page.getByRole('button', { name: /カメラに戻る/ }).click();
  await expect(page.locator('img.bg-video')).toHaveCount(0);

  await goTab(page, 'memo');
  await expect(page.locator('.entry-photo')).toBeVisible();
  await expect(page.getByLabel('写真の説明')).toHaveValue(/コーヒー/);
});

// Regression: tapping AI right after opening the tab (camera still warming up)
// must give immediate feedback instead of silently doing nothing.
test('US8 early tap on AI shows feedback immediately', async ({ page }) => {
  await page.getByRole('button', { name: /AI 解説/ }).click();
  await expect(page.getByTestId('cam-sheet')).toBeVisible({ timeout: 1000 });
  await expect(page.locator('.sheet-body')).toContainText(/[ぁ-んァ-ン一-龥]{4,}/, { timeout: 40_000 });
});

// US8: ask the AI.
test('US8 AI explanation streams in Japanese', async ({ page }) => {
  await page.getByPlaceholder(/質問/).fill('おすすめは?');
  await page.getByRole('button', { name: /AI 解説/ }).click();
  const body = page.locator('.sheet-body');
  await expect(body).toBeVisible();
  await expect(body).toContainText(/ベネディクト|アボカド|コーヒー|メニュー/, { timeout: 40_000 });
  await expect(page.locator('.sheet-body .caret')).toHaveCount(0, { timeout: 40_000 });
  const text = await body.innerText();
  expect.soft(text, 'no raw markdown').not.toMatch(/\*\*|^#/m);
  await checkLayout(page, 'camera-ai');
  await shot(page, '12-camera-ai');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('cam-sheet')).toHaveCount(0);

  // US9
  await goTab(page, 'conv');
  await expect.poll(() => liveTracks(page)).toEqual([]);
});
