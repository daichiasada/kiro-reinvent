import { expect, type Page, test } from '@playwright/test';
import { checkLayout, goTab, hold, shot, storeCount, trackMedia } from './helpers';

// US39-US42: on-device history for 会話 and カメラ, and the データ管理 screen.
// Each test starts from a fresh browser context, so IndexedDB is empty and nothing leaves the device.

// Solo layout (default): 浅田's own line shows the English in .main and his Japanese in .sub.
const ownLines = (page: Page) => page.getByTestId('conv-timeline').locator('.bubble.own');
const convSheet = (page: Page) => page.getByRole('dialog', { name: '会話の履歴' });
// Finished conversation utterances go to Claude Haiku 4.5 first (lib/translate.ts translateUtterance), then
// Amazon Translate as fallback; a translation failure needs both to fail.
const CONV_LLM = /bedrock-runtime\.[a-z0-9-]+\.amazonaws\.com\/model\/[^/]*claude-haiku[^/]*\/converse$/;
const camSheet = (page: Page) => page.getByRole('dialog', { name: 'カメラの履歴' });

async function say(page: Page, text: string, expected: RegExp) {
  const input = page.getByTestId('conv-input');
  // Right after a sheet closes the page can still be inert for a moment, which drops typed text.
  await expect(async () => {
    await input.fill(text);
    await expect(input).toHaveValue(text, { timeout: 500 });
  }).toPass({ timeout: 10_000 });
  await input.press('Enter');
  await expect(ownLines(page).last().locator('.main')).toContainText(expected);
}

test('US39 会話: 確定した文が履歴に残り、検索・再表示・読み上げ・メモ送信・削除ができる', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('conv-saved')).toContainText('このスマホに保存');
  await say(page, 'お会いできてうれしいです', /nice|glad|pleased|meet/i);
  await say(page, 'このセッションの会場はどこですか?', /venue|where|session/i);
  await expect(page.getByTestId('conv-saved')).toContainText('保存中');
  await expect.poll(() => storeCount(page, 'convSessions')).toBe(1);

  // Leave the tab, come back, and reload: the session is still there.
  await goTab(page, 'cam');
  await goTab(page, 'conv');
  await page.reload();
  await page.getByTestId('conv-history-open').click();
  const sheet = convSheet(page);
  await expect(sheet.getByTestId('conv-session')).toHaveCount(1);
  await expect(sheet.getByTestId('conv-session')).toContainText('2 件');
  await expect(sheet.getByTestId('conv-session')).toContainText('お会いできて');
  await checkLayout(page, 'conv-history-list');

  // Search matches the original and the translation; a miss shows the empty state.
  await sheet.getByRole('searchbox', { name: '会話を検索' }).fill('会場');
  await expect(sheet.getByTestId('conv-session')).toHaveCount(1);
  await sheet.getByRole('searchbox', { name: '会話を検索' }).fill('zzzz-no-match');
  await expect(sheet.getByTestId('conv-history-empty')).toBeVisible();
  await sheet.getByRole('searchbox', { name: '会話を検索' }).fill('venue');
  await expect(sheet.getByTestId('conv-session')).toHaveCount(1);
  await shot(page, '40-conv-history');

  // Detail: both pairs, per-line read aloud (Polly), a name.
  await sheet.getByTestId('conv-session').click();
  const detail = sheet.getByTestId('conv-detail');
  await expect(detail.getByTestId('conv-line')).toHaveCount(2);
  await expect(detail.getByTestId('conv-line').first()).toContainText(/nice|glad|pleased|meet/i);
  const polly = page.waitForRequest((r) => r.url().includes('polly.us-west-2') && r.method() === 'POST', { timeout: 30_000 });
  await detail.getByTestId('conv-line-speak').first().click();
  await polly;
  await detail.getByTestId('conv-name').click();
  await detail.getByLabel('相手の名前').fill('Sarah');
  await detail.getByTestId('conv-name-save').click();
  await expect(detail.getByRole('heading', { name: 'Sarah さんとの会話' })).toBeVisible();
  await shot(page, '41-conv-history-detail');
  await checkLayout(page, 'conv-history-detail');

  // Send to メモ.
  await detail.getByTestId('conv-to-memo').click();
  await expect(page.getByText(/に保存しました/).first()).toBeVisible();

  // Delete with confirmation.
  await detail.getByTestId('conv-delete').click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('この会話を削除しますか');
  await dialog.getByRole('button', { name: '削除' }).click();
  await expect(sheet.getByTestId('conv-history-empty')).toBeVisible();
  await expect.poll(() => storeCount(page, 'convSessions')).toBe(0);
  await page.keyboard.press('Escape');

  // The transcript is in the memo (the メモ tab opens the current report, where it was saved).
  await goTab(page, 'memo');
  await expect(page.getByTestId('memo-entry').first().getByLabel('メモ')).toHaveValue(/\[会話\] Sarah さんとの会話[\s\S]*お会いできてうれしいです/);
});

test('US39b 会話: 「新しい会話」で次の発話は別の会話として保存される', async ({ page }) => {
  await page.goto('/');
  await say(page, 'おはようございます', /morning/i);
  await page.getByTestId('conv-history-open').click();
  await convSheet(page).getByTestId('conv-new').click();
  await expect(convSheet(page)).toHaveCount(0);
  await expect(page.locator('.bubble')).toHaveCount(0);
  await say(page, 'ありがとうございます', /thank/i);
  await expect.poll(() => storeCount(page, 'convSessions')).toBe(2);
});

test('US39c 会話: 翻訳に失敗した確定文も原文だけで履歴に残り、失敗が表示される', async ({ page }) => {
  await page.route(/translate\.[a-z0-9-]+\.amazonaws\.com/, (r) => r.abort());
  await page.route(CONV_LLM, (r) => r.abort());
  await page.goto('/');
  const input = page.getByTestId('conv-input');
  await expect(async () => {
    await input.fill('翻訳失敗のテストです');
    await expect(input).toHaveValue('翻訳失敗のテストです', { timeout: 500 });
  }).toPass({ timeout: 10_000 });
  await input.press('Enter');
  await expect(ownLines(page).last().locator('.main')).toHaveText('(翻訳できませんでした)', { timeout: 30_000 });
  await expect(ownLines(page).last().locator('.sub')).toHaveText('翻訳失敗のテストです');
  await expect(ownLines(page).last().getByTestId('conv-show')).toHaveCount(0);
  await expect.poll(() => storeCount(page, 'convSessions')).toBe(1);
  await page.getByTestId('conv-history-open').click();
  await convSheet(page).getByTestId('conv-session').click();
  const line = convSheet(page).getByTestId('conv-detail').getByTestId('conv-line');
  await expect(line).toHaveCount(1);
  await expect(line).toContainText('翻訳失敗のテストです');
  await expect(line).toContainText('(翻訳できませんでした)');
  await expect(line.getByTestId('conv-line-speak')).toHaveCount(0);
});

test('US39d 会話: 途中の訳が出たあとに確定文の翻訳が失敗すると、途中の訳を消して失敗と表示し、履歴は訳なしで残る', async ({ page }) => {
  // The first Translate call (a partial result of the spoken sentence) succeeds; every later one fails.
  let allowed = 0;
  let aborted = 0;
  await page.route(/translate\.[a-z0-9-]+\.amazonaws\.com/, (r) => {
    if (r.request().method() === 'OPTIONS') return r.continue();
    if (allowed === 0) { allowed++; return r.continue(); }
    aborted++;
    return r.abort();
  });
  await page.route(CONV_LLM, (r) => r.abort());
  await page.goto('/');
  const release = await hold(page); // 自分が話す is push-to-talk (Issue #21)
  const first = ownLines(page).first();
  // The partial translation is shown first (this is what used to stay on screen)...
  await expect(first.locator('.main')).toContainText(/[A-Za-z]/, { timeout: 30_000 });
  // ...and is replaced by the failure label once the final translation fails.
  await expect(first.locator('.main')).toHaveText('(翻訳できませんでした)', { timeout: 30_000 });
  await expect(first.locator('.sub')).toContainText(/基調講演|会場/);
  await expect(first.getByTestId('conv-speak-en')).toHaveCount(0);
  await expect(first.getByTestId('conv-show')).toHaveCount(0);
  expect(allowed).toBe(1);
  expect(aborted).toBeGreaterThan(0);
  await release();
  await expect(page.getByTestId('conv-btn-me')).toHaveAttribute('aria-pressed', 'false');
  // History: the line is stored with an empty translation (HISTORY_STORAGE.md), never the partial one.
  await expect.poll(() => storeCount(page, 'convSessions')).toBe(1);
  const items = await page.evaluate(() => new Promise<{ original: string; translated: string }[]>((resolve) => {
    const q = indexedDB.open('retranslate');
    q.onsuccess = () => {
      const g = q.result.transaction('convSessions').objectStore('convSessions').getAll();
      g.onsuccess = () => { resolve(g.result[0].items); q.result.close(); };
    };
  }));
  expect(items.length).toBeGreaterThan(0);
  expect(items[0].original).toMatch(/基調講演|会場/);
  expect(items[0].translated).toBe('');
  await page.getByTestId('conv-history-open').click();
  const line = convSheet(page).getByTestId('conv-session');
  await line.click();
  await expect(convSheet(page).getByTestId('conv-detail').getByTestId('conv-line').first()).toContainText('(翻訳できませんでした)');
});

test('US40 カメラ: シャッターの写真だけが履歴に残り、再読み込み後も AR ラベルが保存データから再表示される', async ({ page }) => {
  await trackMedia(page);
  await page.goto('/');
  await goTab(page, 'cam');

  // LIVE scanning alone saves nothing.
  await expect(page.locator('.ar-label').first()).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(3000); // a few more LIVE scans
  expect(await storeCount(page, 'camShots')).toBe(0);
  await page.getByTestId('cam-history-open').click();
  await expect(camSheet(page).getByTestId('cam-history-empty')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(camSheet(page)).toHaveCount(0);

  // Shutter: one shot is saved after detection.
  await page.getByRole('button', { name: 'シャッター' }).click();
  await expect(page.locator('.stage .ar-label').filter({ hasText: /コーヒー/ }).first()).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => storeCount(page, 'camShots')).toBe(1);
  const size = await page.evaluate(() => new Promise<{ image: number; thumb: number; w: number; h: number; boxes: number }>((resolve) => {
    const q = indexedDB.open('retranslate');
    q.onsuccess = () => {
      const g = q.result.transaction('camShots').objectStore('camShots').getAll();
      g.onsuccess = () => {
        const s = g.result[0];
        resolve({ image: s.image.size, thumb: s.thumb.size, w: s.width, h: s.height, boxes: s.boxes.length });
        q.result.close();
      };
    };
  }));
  console.log('[camShot size]', JSON.stringify(size));
  test.info().annotations.push({ type: 'camShot size', description: JSON.stringify(size) });
  expect(Math.max(size.w, size.h)).toBeLessThanOrEqual(1280);
  expect(size.thumb).toBeLessThan(size.image);
  await page.getByRole('button', { name: /カメラに戻る/ }).click();

  await page.getByTestId('cam-history-open').click();
  const sheet = camSheet(page);
  await expect(sheet.getByTestId('cam-shot')).toHaveCount(1);
  await expect(sheet.getByTestId('cam-shot').locator('img')).toBeVisible();
  await shot(page, '42-cam-history');
  await checkLayout(page, 'cam-history-list');

  // After a reload the labels come from storage (no new Rekognition call is needed).
  await page.reload();
  await goTab(page, 'cam');
  await page.getByTestId('cam-history-open').click();
  let rekognition = 0;
  page.on('request', (r) => { if (r.url().includes('rekognition.')) rekognition++; });
  await camSheet(page).getByTestId('cam-shot').click();
  const stage = camSheet(page).getByTestId('cam-shot-stage');
  await expect(stage.locator('img')).toBeVisible();
  const label = stage.locator('.ar-label').filter({ hasText: /コーヒー/ }).first();
  await expect(label).toBeVisible();
  expect(await stage.locator('.ar-label').count()).toBeGreaterThanOrEqual(4);
  expect(rekognition).toBe(0);
  await label.click();
  await expect(camSheet(page).getByTestId('cam-shot-line')).toContainText(/Coffee/);
  await expect(camSheet(page).getByTestId('cam-shot-speak')).toBeVisible();
  await shot(page, '43-cam-history-detail');
  await checkLayout(page, 'cam-history-detail');

  // Send to メモ, then delete.
  await camSheet(page).getByTestId('cam-shot-memo').click();
  await expect(page.getByText(/に保存しました/).first()).toBeVisible();
  await camSheet(page).getByTestId('cam-shot-delete').click();
  await page.getByRole('alertdialog').getByRole('button', { name: '削除' }).click();
  await expect(camSheet(page).getByTestId('cam-history-empty')).toBeVisible();
  expect(await storeCount(page, 'camShots')).toBe(0);
  await page.keyboard.press('Escape');

  await goTab(page, 'memo');
  await expect(page.locator('.entry-photo')).toBeVisible();
  await expect(page.getByLabel('写真の説明')).toHaveValue(/コーヒー/);
});

test('US40b カメラ: AI 解説は写真と一緒に履歴に残る', async ({ page }) => {
  await page.goto('/');
  await goTab(page, 'cam');
  await page.getByPlaceholder(/質問/).fill('おすすめは?');
  await page.getByRole('button', { name: /AI 解説/ }).click();
  await expect(page.locator('.sheet-body .caret')).toHaveCount(0, { timeout: 40_000 });
  await expect(page.locator('.sheet-body')).toContainText(/[ぁ-んァ-ン一-龥]{4,}/);
  await expect.poll(() => storeCount(page, 'camShots'), { timeout: 20_000 }).toBe(1);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /カメラに戻る/ }).click();
  await page.getByTestId('cam-history-open').click();
  await expect(camSheet(page).getByTestId('cam-shot')).toContainText('AI 解説あり');
  await camSheet(page).getByTestId('cam-shot').click();
  await expect(camSheet(page).getByTestId('cam-shot-explain')).toContainText(/[ぁ-んァ-ン一-龥]{4,}/);
  await expect(camSheet(page)).toContainText('質問: おすすめは?');
});

test('US41 データ管理: 種類ごとの使用量が出て、確認のうえ一括削除できる', async ({ page }) => {
  await page.goto('/');
  await say(page, 'お会いできてうれしいです', /nice|glad|pleased|meet/i);
  await expect.poll(() => storeCount(page, 'convSessions')).toBe(1);
  await goTab(page, 'cam');
  await page.getByRole('button', { name: 'シャッター' }).click();
  await expect.poll(() => storeCount(page, 'camShots'), { timeout: 30_000 }).toBe(1);

  await goTab(page, 'data');
  await expect(page.getByTestId('data-conv')).toContainText('1 件');
  await expect(page.getByTestId('data-cam')).toContainText('1 枚');
  await expect(page.getByTestId('data-cam')).toContainText(/約 \d+(\.\d)? (KB|MB)/);
  await expect(page.getByTestId('data-ask')).toContainText('0 件');
  await expect(page.getByTestId('data-clear-ask')).toBeDisabled();
  await expect(page.getByTestId('data-memo')).toBeVisible();
  await expect(page.getByTestId('data-clear-memo')).toHaveCount(0);
  await expect(page.getByTestId('data-total')).toContainText(/使用量 約/);
  await checkLayout(page, 'data');
  await shot(page, '44-data');

  // Cancel keeps the data; confirm deletes it.
  await page.getByTestId('data-clear-cam').click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('カメラの履歴をすべて削除しますか');
  // Let the dialog finish fading in so the screenshot shows the settled state.
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))));
  await shot(page, '45-data-confirm');
  await dialog.getByRole('button', { name: 'キャンセル' }).click();
  await expect(page.getByTestId('data-cam')).toContainText('1 枚');
  await page.getByTestId('data-clear-cam').click();
  await dialog.getByRole('button', { name: 'すべて削除' }).click();
  await expect(page.getByTestId('data-cam')).toContainText('0 枚');
  await page.getByTestId('data-clear-conv').click();
  await dialog.getByRole('button', { name: 'すべて削除' }).click();
  await expect(page.getByTestId('data-conv')).toContainText('0 件');
  expect(await storeCount(page, 'camShots')).toBe(0);
  expect(await storeCount(page, 'convSessions')).toBe(0);
});
