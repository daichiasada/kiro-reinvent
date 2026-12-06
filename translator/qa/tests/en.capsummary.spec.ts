import { expect, test } from '@playwright/test';
import { checkLayout, goTab, shot } from './helpers';

// US212 (Issue #30): live captions (fake microphone, en.wav). The summary is reachable while the captions run, in the 過去の字幕
// sheet (the toolbar and footer are not changed), is not offered in focus mode, and is saved with the run.
const CONVERSE = /bedrock-runtime\.[a-z0-9-]+\.amazonaws\.com\/model\/.+\/converse$/;

test('US212 字幕の実行中に「いまの字幕を要約」でき、止めて開き直しても要約が残る。集中表示では出ない', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/');
  await goTab(page, 'subs');
  const bodies: string[] = [];
  await page.route(CONVERSE, async (route) => {
    bodies.push(route.request().postData() ?? '');
    const input = { overview: '登壇者が re:Invent について話した字幕です。', points: ['歓迎のあいさつ'], announcements: [] };
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ output: { message: { role: 'assistant', content: [{ toolUse: { toolUseId: 't', name: 'caption_summary', input } }] } }, stopReason: 'tool_use', usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 }, metrics: { latencyMs: 1 } }) });
  });
  // Before anything is heard there is nothing to summarize.
  await page.getByTestId('cap-past').click();
  await expect(page.getByTestId('cap-live-sum-open')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.getByTestId('cap-toggle').click();
  await expect(page.locator('.status')).toHaveText(/LIVE/);
  await expect.poll(() => page.locator('.sub-line:not(.partial) .en').allTextContents().then((t) => t.join(' ').length), { timeout: 90_000 }).toBeGreaterThan(160);
  // While running: open the sheet, summarize, the captions keep running.
  await page.getByTestId('cap-past').click();
  await page.getByTestId('cap-live-sum-open').click();
  await expect(page.getByTestId('sum-start')).toBeVisible();
  expect(bodies).toHaveLength(0);
  await page.getByTestId('sum-start').click();
  await expect(page.getByTestId('sum-overview')).toContainText('re:Invent');
  expect(bodies).toHaveLength(1);
  const text: string = JSON.parse(bodies[0]).messages[0].content[0].text;
  expect(text).toMatch(/welcome|invent/i);
  expect(text.split('</transcript>')[0]).not.toMatch(/[\u3040-\u30ff\u4e00-\u9fff]/); // English lines only
  await shot(page, '212-summary-live');
  await checkLayout(page, 'summary-live-360');
  await expect(page.locator('.status')).toHaveText(/LIVE/);
  await page.keyboard.press('Escape');
  // Focus mode hides the history button (and with it the summary entry), like the other chrome.
  await page.getByTestId('cap-focus').click();
  await expect(page.getByTestId('cap-past')).toBeHidden();
  await page.getByTestId('cap-focus-exit').click();
  await expect(page.getByTestId('cap-past')).toBeVisible();
  // Stop, reload: the summary is saved with the run and shown at the top of its detail.
  await page.getByTestId('cap-toggle').click();
  await expect(page.locator('.status')).toContainText('停止中');
  await page.waitForTimeout(800);
  await page.reload();
  await goTab(page, 'subs');
  await page.getByTestId('cap-past').click();
  await page.getByTestId('cap-hist-run').first().click();
  await expect(page.getByTestId('sum-overview')).toContainText('re:Invent');
});
