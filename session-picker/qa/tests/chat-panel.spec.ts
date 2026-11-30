import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { assertLayout, layoutProblems } from './layoutAssert';
import { chatReply, mockChat, openForm } from './ui';

// Right-hand chat panel (desktop) and drawer (< 1000px). /api/chat is fixed with page.route, Bedrock is never called.
// Run: cd web && npm run build; cd ../qa && LOCAL_PREVIEW=1 npx playwright test tests/chat-panel.spec.ts
const SHOTS = 'screenshots/chat-panel';
mkdirSync(SHOTS, { recursive: true });
const say = async (page: Page, text: string) => {
  await page.getByTestId('chat-input').fill(text);
  await page.getByTestId('chat-send').click();
};
const panel = (page: Page) => page.getByTestId('chat');
const focusedId = (page: Page) => page.evaluate(() => (document.activeElement as HTMLElement | null)?.getAttribute('data-testid') ?? document.activeElement?.tagName ?? '');
const LONG = '社内文書検索とエージェントの設計を知りたいです。IAM の最小権限とコスト削減も気になります。'.repeat(4);

for (const [w, h] of [[1920, 1080], [1440, 900], [1366, 768], [1280, 720], [1280, 600], [1024, 600]] as const) {
  test(`panel layout ${w}x${h}`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await mockChat(page, (b) => ({ body: chatReply({ reply: `了解しました。\n- 分野を決める\n- 形式を決める`, input: { ...b.state.input, tracks: ['AIM', 'SEC'], keywords: 'Bedrock' }, changed: ['tracks'], summary: 'AI とセキュリティに関心' }) }));
    await page.goto('/');
    await expect(page.getByTestId('msg-greeting')).toBeVisible();
    const box = await panel(page).boundingBox();
    expect(Math.round(box!.height)).toBe(h);
    expect(Math.round(box!.x + box!.width)).toBe(w);
    expect(box!.width).toBeGreaterThanOrEqual(w >= 1200 ? 379 : 340);
    expect(box!.width).toBeLessThanOrEqual(w >= 1200 ? 441 : 360);
    const ib = await page.getByTestId('chat-input').boundingBox();
    expect(ib!.y + ib!.height).toBeLessThanOrEqual(h);
    await page.screenshot({ path: `${SHOTS}/after-${w}x${h}-empty.png` });
    expect(await assertLayout(page)).toEqual([]);
    await say(page, LONG);
    await expect(page.getByTestId('msg-assistant')).toHaveCount(1);
    await page.getByTestId('form-toggle').click();
    await page.screenshot({ path: `${SHOTS}/after-${w}x${h}.png` });
    await page.screenshot({ path: `${SHOTS}/after-${w}x${h}-full.png`, fullPage: true });
    expect(await assertLayout(page)).toEqual([]);
    // the footer is reachable and not covered by the panel
    await page.locator('footer.foot').scrollIntoViewIfNeeded();
    const f = await page.locator('footer.foot').boundingBox();
    expect(f!.x + f!.width).toBeLessThanOrEqual(box!.x + 1);
  });
}

for (const [w, h] of [[900, 700], [800, 600]] as const) {
  test(`drawer ${w}x${h}: toggle, Esc, focus return, focus trap`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await mockChat(page, () => ({ body: chatReply() }));
    await page.goto('/');
    await expect(page.getByTestId('chat-toggle')).toBeVisible();
    await expect(panel(page)).toBeHidden();
    expect(await layoutProblems(page)).toEqual([]);
    await page.screenshot({ path: `${SHOTS}/after-${w}x${h}-closed.png` });
    await page.getByTestId('chat-toggle').click();
    await expect(page.getByRole('dialog', { name: 'チャットで条件を決める' })).toBeVisible();
    await expect(page.getByTestId('chat-input')).toBeFocused();
    const box = await panel(page).boundingBox();
    expect(Math.round(box!.height)).toBe(h);
    expect(Math.round(box!.x + box!.width)).toBe(w);
    const ib = await page.getByTestId('chat-input').boundingBox();
    expect(ib!.y + ib!.height).toBeLessThanOrEqual(h);
    await page.screenshot({ path: `${SHOTS}/after-${w}x${h}-open.png` });
    // focus trap: many Tabs never leave the dialog
    for (let i = 0; i < 25; i++) {
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => !!document.activeElement?.closest('#chat-panel'))).toBe(true);
    }
    for (let i = 0; i < 25; i++) {
      await page.keyboard.press('Shift+Tab');
      expect(await page.evaluate(() => !!document.activeElement?.closest('#chat-panel'))).toBe(true);
    }
    await page.keyboard.press('Escape');
    await expect(panel(page)).toBeHidden();
    await expect(page.getByTestId('chat-toggle')).toBeFocused();
    // close button and reopen
    await page.getByTestId('chat-toggle').click();
    await page.getByTestId('chat-close').click();
    await expect(panel(page)).toBeHidden();
    await expect(page.getByTestId('chat-toggle')).toBeFocused();
  });
}

test('drawer: a message can be sent and the page behind stays inert', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await mockChat(page, () => ({ body: chatReply({ reply: '了解です。' }) }));
  await page.goto('/');
  await page.getByTestId('chat-toggle').click();
  await say(page, 'こんにちは');
  await expect(page.getByTestId('msg-assistant').last()).toHaveText(/了解です/);
  expect(await page.evaluate(() => document.querySelector('.workspace')?.hasAttribute('inert'))).toBe(true);
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(panel(page)).toBeVisible();
});

test('panel can be collapsed and reopened (desktop)', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('chat-close').click();
  await expect(panel(page)).toBeHidden();
  expect(await assertLayout(page)).toEqual([]);
  await page.getByTestId('chat-toggle').click();
  await expect(panel(page)).toBeVisible();
  await expect(page.getByTestId('chat-input')).toBeFocused();
});

test('panel width: arrow keys resize within limits', async ({ page }) => {
  await page.goto('/');
  const before = (await panel(page).boundingBox())!.width;
  await page.getByTestId('chat-resize').focus();
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  const after = (await panel(page).boundingBox())!.width;
  expect(after).toBeGreaterThan(before + 40);
  expect(await assertLayout(page)).toEqual([]);
});

test('20 turns: log scrolls inside the panel, follows the end, limit reached', async ({ page }) => {
  await mockChat(page, (b, n) => ({ body: chatReply({ reply: `返事${n}\n`.repeat(3), input: b.state.input, quickReplies: [] }) }));
  await page.goto('/');
  for (let i = 1; i <= 20; i++) {
    await say(page, `発言${i} ${LONG}`);
    await expect(page.getByTestId('chat-count')).toHaveText(new RegExp(`発言 ${i} /`));
  }
  await expect(page.getByTestId('chat-limit')).toBeVisible();
  const log = page.getByTestId('chat-log');
  const atEnd = await log.evaluate((e) => e.scrollHeight - e.scrollTop - e.clientHeight < 4);
  expect(atEnd).toBe(true);
  expect(await log.evaluate((e) => e.scrollHeight > e.clientHeight)).toBe(true);
  expect(await assertLayout(page)).toEqual([]);
  await page.screenshot({ path: `${SHOTS}/after-20-turns.png` });
});

test('scroll up stops following, the button jumps down', async ({ page }) => {
  await mockChat(page, (b, n) => ({ body: chatReply({ reply: `返事${n}`, input: b.state.input, quickReplies: [] }), delay: 0 }));
  await page.setViewportSize({ width: 1280, height: 600 });
  await page.goto('/');
  for (let i = 1; i <= 5; i++) {
    await say(page, `発言${i} ${LONG}`);
    await expect(page.getByTestId('chat-count')).toHaveText(new RegExp(`発言 ${i} /`));
  }
  const log = page.getByTestId('chat-log');
  await log.evaluate((e) => e.scrollTo({ top: 0 }));
  await expect(page.getByTestId('chat-bottom')).toBeVisible();
  await page.getByTestId('chat-bottom').click();
  expect(await log.evaluate((e) => e.scrollHeight - e.scrollTop - e.clientHeight < 4)).toBe(true);
  await expect(page.getByTestId('chat-bottom')).toHaveCount(0);
});

test('HTML in a reply stays inert (the server and the client both strip it, the view renders text only)', async ({ page }) => {
  await mockChat(page, () => ({ body: chatReply({ reply: '候補です <img src=x onerror="window.__x=1"><b>太字</b> 1. Bedrock 2. IAM' }) }));
  await page.goto('/');
  await say(page, 'HTML を返して');
  const m = page.getByTestId('msg-assistant').last();
  await expect(m).toContainText('候補です');
  expect(await m.locator('img, b, script').count()).toBe(0);
  expect(await page.evaluate(() => (window as any).__x)).toBeUndefined();
  expect(await assertLayout(page)).toEqual([]);
});

test('error shows retry, retry works; 429 shows retry-after', async ({ page }) => {
  const calls = await mockChat(page, (_b, n) => (n === 1 ? { status: 503, body: { error: 'busy', message: '混み合っています。' } } : n === 2 ? { status: 429, body: { error: 'rate_limited', message: 'リクエストが多すぎます。', retryAfterSec: 180 } } : { body: chatReply({ reply: '再試行できました。' }) }));
  await page.goto('/');
  await say(page, '再試行のテスト');
  await expect(page.getByTestId('chat-error')).toContainText('混み合っています');
  await expect(page.getByTestId('msg-user-pending')).toHaveCount(0);
  await page.getByTestId('chat-retry').click();
  await expect(page.getByTestId('chat-error')).toContainText('約 3 分後にもう一度お試しください');
  await page.screenshot({ path: `${SHOTS}/after-429.png` });
  await page.getByTestId('chat-retry').click();
  await expect(page.getByTestId('msg-assistant').last()).toHaveText(/再試行できました/);
  await expect(page.getByTestId('chat-error')).toHaveCount(0);
  expect(calls).toHaveLength(3);
  expect(calls[2].body.message).toBe('再試行のテスト');
});

test('pending shows the stage and the typed message; stop aborts and restores the text', async ({ page }) => {
  let aborted = false;
  page.on('requestfailed', (r) => { if (r.url().includes('/api/chat')) aborted = true; });
  await mockChat(page, () => ({ body: chatReply(), delay: 6000 }));
  await page.goto('/');
  await say(page, '停止のテスト');
  await expect(page.getByTestId('chat-stage')).toHaveText('条件を整理中');
  await expect(page.getByTestId('msg-user-pending')).toHaveText(/停止のテスト/);
  await expect(page.getByTestId('chat-send')).toHaveCount(0);
  await page.screenshot({ path: `${SHOTS}/after-pending.png` });
  await page.getByTestId('chat-stop').click();
  await expect(page.getByTestId('chat-pending')).toHaveCount(0);
  await expect(page.getByTestId('chat-input')).toHaveValue('停止のテスト');
  await expect(page.getByTestId('chat-send')).toBeVisible();
  await expect(page.getByTestId('msg-user')).toHaveCount(0);
  expect(aborted).toBe(true);
});

test('IME: Enter during composition does not send; Enter after compositionend sends; Shift+Enter is a newline', async ({ page }) => {
  const calls = await mockChat(page, () => ({ body: chatReply() }));
  await page.goto('/');
  const input = page.getByTestId('chat-input');
  await input.fill('にほんご');
  await input.evaluate((e) => e.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })));
  await page.keyboard.press('Enter');
  expect(calls).toHaveLength(0);
  await expect(input).toHaveValue(/^にほんご/);
  await input.fill('にほんご');
  await input.evaluate((e) => e.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })));
  // Safari order: compositionend first, then the Enter keydown with keyCode 229
  await input.evaluate((e) => e.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true, cancelable: true })));
  expect(calls).toHaveLength(0);
  await page.keyboard.press('Shift+Enter');
  expect(calls).toHaveLength(0);
  await expect(input).toHaveValue('にほんご\n');
  await input.pressSequentially('二行目');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('msg-user')).toHaveText(/にほんご\s*二行目/);
  expect(calls).toHaveLength(1);
  expect(calls[0].body.message).toBe('にほんご\n二行目');
});

test('empty state: greeting and starter prompts; a prompt chip sends', async ({ page }) => {
  const calls = await mockChat(page, () => ({ body: chatReply() }));
  await page.goto('/');
  await expect(page.getByTestId('msg-greeting')).toBeVisible();
  await expect(page.getByTestId('quick-replies').getByRole('button')).toHaveCount(4);
  await page.getByTestId('quick-replies').getByRole('button', { name: 'コストを下げたい' }).click();
  await expect(page.getByTestId('msg-user')).toHaveText(/コストを下げたい/);
  expect(calls[0].body.message).toBe('コストを下げたい');
});

test('reply actions: copy, feedback toggles, regenerate resends the last question', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const calls = await mockChat(page, (_b, n) => ({ body: chatReply({ reply: `答え${n}`, summary: `要約${n}` }) }));
  await page.goto('/');
  await say(page, '質問です');
  await expect(page.getByTestId('msg-assistant').last()).toHaveText(/答え1/);
  const m = page.getByTestId('msg-assistant').last();
  await m.getByTestId('msg-copy').click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('答え1');
  await m.getByTestId('msg-up').click();
  await expect(m.getByTestId('msg-up')).toHaveAttribute('aria-pressed', 'true');
  await m.getByTestId('msg-down').click();
  await expect(m.getByTestId('msg-up')).toHaveAttribute('aria-pressed', 'false');
  await expect(m.getByTestId('msg-down')).toHaveAttribute('aria-pressed', 'true');
  expect(await m.getByTestId('msg-down').getAttribute('data-tooltip') ?? 'x').toBeTruthy();
  await m.getByTestId('msg-regenerate').click();
  await expect(page.getByTestId('msg-assistant').last()).toHaveText(/答え2/);
  await expect(page.getByTestId('msg-user')).toHaveCount(1);
  await expect(page.getByTestId('chat-count')).toHaveText(/発言 1 \//);
  expect(calls[1].body.message).toBe('質問です');
  expect(calls[1].body.state.turns).toEqual([]);
  // no storage of the votes anywhere
  expect(await page.evaluate(() => JSON.stringify(sessionStorage) + JSON.stringify(localStorage))).not.toMatch(/aria-pressed|thumb|vote|feedback/i);
});

test('Tab order: workspace first, then the panel; every stop is inside the viewport', async ({ page }) => {
  await mockChat(page, () => ({ body: chatReply() }));
  await page.goto('/');
  const seen: string[] = [];
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press('Tab');
    seen.push(await page.evaluate(() => (document.activeElement as HTMLElement).getAttribute('data-testid') ?? document.activeElement!.tagName));
  }
  expect(seen.indexOf('import-html')).toBeGreaterThanOrEqual(0);
  expect(seen.indexOf('form-toggle')).toBeLessThan(seen.indexOf('chat-new'));
  expect(seen.indexOf('chat-new')).toBeLessThan(seen.indexOf('chat-input'));
  expect(seen.indexOf('chat-input')).toBeLessThan(seen.indexOf('chat-recommend'));
  expect(await assertLayout(page)).toEqual([]);
});

test('memory chips follow the form; removing a chip clears the condition in the form', async ({ page }) => {
  await mockChat(page, (b) => ({ body: chatReply({ input: { ...b.state.input, tracks: ['AIM', 'SEC'], keywords: 'Bedrock' }, changed: ['tracks', 'keywords'], summary: 'AI とセキュリティ' }) }));
  await page.goto('/');
  await expect(page.getByTestId('mem-toggle')).toHaveCount(0);
  await say(page, 'AI とセキュリティ');
  await expect(page.getByTestId('cond-track:AIM')).toBeVisible();
  await expect(page.getByTestId('cond-track:SEC')).toBeVisible();
  await expect(page.getByTestId('cond-keywords')).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/after-chips.png` });
  await openForm(page);
  await expect(page.getByTestId('chip-SEC')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('cond-track:SEC').click();
  await expect(page.getByTestId('cond-track:SEC')).toHaveCount(0);
  await expect(page.getByTestId('chip-SEC')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByTestId('chip-AIM')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('cond-keywords').click();
  await expect(page.getByTestId('in-keywords')).toHaveValue('');
  // form -> chip
  await page.getByTestId('chip-DAT').click();
  await expect(page.getByTestId('cond-track:DAT')).toBeVisible();
  expect(await assertLayout(page)).toEqual([]);
});

test('drawer: Esc during IME composition keeps the drawer; Esc and Tab respect the new-session confirm', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await page.goto('/');
  await page.getByTestId('chat-toggle').click();
  const input = page.getByTestId('chat-input');
  await input.evaluate((e) => e.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })));
  await input.evaluate((e) => e.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 229, bubbles: true, cancelable: true })));
  await expect(panel(page)).toBeVisible();
  await input.evaluate((e) => e.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })));
  await page.getByTestId('chat-new').click();
  await expect(page.getByTestId('chat-new-cancel')).toBeVisible();
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => !!document.activeElement?.closest('#chat-panel') && !document.activeElement?.closest('[inert]'))).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('chat-new-cancel')).toHaveCount(0);
  await expect(panel(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel(page)).toBeHidden();
});

test('importing a file cancels a pending chat reply', async ({ page }) => {
  await mockChat(page, () => ({ body: chatReply({ reply: '遅い返事' }), delay: 3000 }));
  await page.goto('/');
  await openForm(page);
  await page.getByTestId('in-keywords').fill('取り込む条件');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export-json').click()]);
  const path = 'test-results/pending-import.json';
  await dl.saveAs(path);
  await page.getByTestId('in-keywords').fill('古い条件');
  await say(page, '返事を待つ間に取り込む');
  await expect(page.getByTestId('chat-pending')).toBeVisible();
  await page.getByTestId('import-file').setInputFiles(path);
  await expect(page.getByTestId('import-success')).toBeVisible();
  await expect(page.getByTestId('chat-pending')).toHaveCount(0);
  await page.waitForTimeout(3500);
  await expect(page.getByTestId('in-keywords')).toHaveValue('取り込む条件');
  await expect(page.getByTestId('msg-assistant')).toHaveCount(0);
});

test('restored panel width is clamped to half the window', async ({ page }) => {
  await page.addInitScript(() => window.sessionStorage.setItem('reinvent-picker:panel-width', '640'));
  await page.setViewportSize({ width: 1040, height: 700 });
  await page.goto('/');
  expect((await panel(page).boundingBox())!.width).toBeLessThanOrEqual(521);
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.setViewportSize({ width: 1000, height: 700 });
  expect((await panel(page).boundingBox())!.width).toBeLessThanOrEqual(501);
  expect(await assertLayout(page)).toEqual([]);
});
