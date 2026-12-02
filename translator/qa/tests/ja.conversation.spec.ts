import { expect, type Page, test } from '@playwright/test';
import { checkLayout, goTab, hold, liveTracks, setConv, shot, trackMedia } from './helpers';

test.beforeEach(async ({ page }) => {
  await trackMedia(page);
  await page.goto('/');
  await expect(page.getByTestId('conv-btn-me')).toContainText('自分が話す (長押し)');
});

// Solo layout (default): one timeline, 浅田's own lines carry the English in .main and his Japanese in .sub.
const timeline = (page: Page) => page.getByTestId('conv-timeline');
const own = (page: Page) => timeline(page).locator('.bubble.own');
const isPolly = (r: import('@playwright/test').Request) => r.url().includes('polly.us-west-2') && r.method() === 'POST';

async function type(page: Page, text: string) {
  const input = page.getByTestId('conv-input');
  await input.fill(text);
  await input.press('Enter');
}

// US2 + US119: default is the unflipped one-person layout; 浅田 presses 自分が話す and the partner hears English.
test('US2 US119 solo: 自分が話す turns Japanese speech into English that is spoken', async ({ page }) => {
  await expect(page.getByTestId('conv-btn-partner')).toContainText('相手が話す (英語)');
  await expect(page.getByTestId('half-en-US')).toHaveCount(0);
  expect(await timeline(page).evaluate((el) => getComputedStyle(el.closest('.conv')!).transform)).toBe('none');
  await checkLayout(page, 'conversation-empty');
  const polly = page.waitForRequest(isPolly, { timeout: 40_000 });

  const me = page.getByTestId('conv-btn-me');
  const release = await hold(page); // push-to-talk: listening only while held
  await expect(me).toHaveAttribute('aria-pressed', 'true');
  await expect(me).toContainText(/聞き取り中/);
  await expect(own(page).first().locator('.sub')).toContainText(/基調講演|会場/, { timeout: 30_000 });
  await expect(own(page).first().locator('.main')).toContainText(/keynote|venue|where/i);
  await shot(page, '03-conversation-ja');
  await checkLayout(page, 'conversation-live');

  // The final translation is spoken with Polly.
  await polly;

  await release();
  await expect(me).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(() => liveTracks(page)).toEqual([]);
});

// US119: pressing the other button switches the listening language; holding 自分が話す replaces it and release stops.
test('US119 solo: switching between 相手が話す and 自分が話す', async ({ page }) => {
  const them = page.getByTestId('conv-btn-partner');
  const me = page.getByTestId('conv-btn-me');
  await them.click();
  await expect(them).toHaveAttribute('aria-pressed', 'true');
  await expect(them).toContainText(/聞き取り中/, { timeout: 15_000 });
  const release = await hold(page); // holding 自分が話す replaces the running 相手が話す session
  await expect(me).toHaveAttribute('aria-pressed', 'true');
  await expect(them).toHaveAttribute('aria-pressed', 'false');
  await expect(me).toContainText(/聞き取り中/, { timeout: 15_000 });
  await release();
  await expect(me).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(() => liveTracks(page)).toEqual([]);
});

// US4: typed input and quick phrases.
test('US4 typed text and quick phrases are translated for the partner', async ({ page }) => {
  const input = page.getByPlaceholder(/日本語で入力/);
  await expect(page.getByRole('button', { name: '送信' })).toBeDisabled();

  await type(page, 'お会いできてうれしいです');
  await expect(own(page).last().locator('.main')).toContainText(/nice|glad|pleased|meet/i);
  await expect(own(page).last().locator('.sub')).toHaveText('お会いできてうれしいです');
  await expect(input).toHaveValue('');

  await page.getByTestId('conv-phrases').click();
  await expect(page.getByTestId('conv-phrases')).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: /もう一度ゆっくり/ }).click();
  await expect(own(page).last().locator('.main')).toContainText(/again|slowly/i);
  await shot(page, '04-conversation-typed');
  await checkLayout(page, 'conversation-phrases');
});

// US124: finished utterances are translated by Claude Haiku 4.5 with the previous turns as context
// (TRANSLATION_QUALITY.md); if the model call fails, Amazon Translate still translates the line.
const CONV_LLM = /bedrock-runtime\.[a-z0-9-]+\.amazonaws\.com\/model\/[^/]*claude-haiku[^/]*\/converse$/;
const isTranslate = (r: import('@playwright/test').Request) => /translate\.[a-z0-9-]+\.amazonaws\.com/.test(r.url()) && r.method() === 'POST';
test('US124 会話の確定文は文脈付きの Claude Haiku 4.5 で訳し、失敗したら Amazon Translate で訳す', async ({ page }) => {
  const bodies: string[] = [];
  page.on('request', (r) => { if (CONV_LLM.test(r.url()) && r.method() === 'POST') bodies.push(r.postData() ?? ''); });
  await type(page, 'キーロのデモはどこで見られますか');
  await expect(own(page).last().locator('.main')).toContainText(/Kiro/, { timeout: 30_000 });
  await type(page, '何時からですか');
  await expect(own(page).last().locator('.main')).toContainText(/time|when/i, { timeout: 30_000 });
  expect(bodies).toHaveLength(2);
  expect(bodies[0]).toContain('[Translate]');
  expect(bodies[0]).not.toContain('[Previous turns]');
  // The second request carries the first turn (Japanese and its English) as context.
  expect(bodies[1]).toContain('[Previous turns]');
  expect(bodies[1]).toContain('キーロのデモはどこで見られますか');

  await page.route(CONV_LLM, (r) => r.abort());
  const tr = page.waitForRequest(isTranslate, { timeout: 30_000 });
  await type(page, 'ありがとうございます');
  await tr;
  await expect(own(page).last().locator('.main')).toContainText(/thank/i, { timeout: 30_000 });
});

// US2 (auto): multi-language identification picks up Japanese.
test('US2 auto language mode detects Japanese', async ({ page }) => {
  await page.getByTestId('conv-btn-auto').click();
  await expect(page.getByTestId('conv-btn-auto')).toHaveAttribute('aria-pressed', 'true');
  await expect(own(page).first().locator('.sub')).toContainText(/基調講演|会場/, { timeout: 30_000 });
  // US9: leaving the tab releases the mic.
  await goTab(page, 'subs');
  // The captions tab starts its own AR camera; the microphone from this tab must be gone.
  await expect.poll(async () => (await liveTracks(page)).filter((k) => k === 'audio')).toEqual([]);
});

// US120: 相手に見せる opens a full-screen card with large English, rotates 180 degrees, closes with Escape and the button.
test('US120 相手に見せる card opens, rotates and closes (412px and 360px)', async ({ page }) => {
  await type(page, 'このセッションの会場はどこですか?');
  await expect(own(page).last().locator('.main')).toContainText(/venue|where|session/i);
  await page.getByTestId('conv-show').last().click();
  const card = page.getByTestId('conv-show-card');
  await expect(card).toBeVisible();
  await expect(card.locator('.show-en')).toContainText(/venue|where|session/i);
  const big = await card.locator('.show-en').evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  const small = await card.locator('.show-ja').evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  expect(big).toBeGreaterThanOrEqual(32);
  expect(big).toBeGreaterThan(small * 2);
  await checkLayout(page, 'conv-show-card-412', { tabbar: false });

  const rotate = page.getByTestId('conv-show-rotate');
  await rotate.click();
  await expect(rotate).toHaveAttribute('aria-pressed', 'true');
  // matrix(-1, 0, 0, -1, 0, 0) = rotate(180deg); wait for the 0.2s transition.
  await expect.poll(() => page.getByTestId('conv-show-text').evaluate((el) => getComputedStyle(el).transform)).toMatch(/^matrix\(-1, 0, 0, -1/);
  await shot(page, '42-conv-show-card');
  await page.keyboard.press('Escape');
  await expect(card).toHaveCount(0);

  await page.setViewportSize({ width: 360, height: 780 });
  await page.getByTestId('conv-show').last().click();
  await expect(card).toBeVisible();
  // Reopened: rotation starts upright again.
  await expect(page.getByTestId('conv-show-rotate')).toHaveAttribute('aria-pressed', 'false');
  await checkLayout(page, 'conv-show-card-360', { tabbar: false });
  await shot(page, '42b-conv-show-card-360');
  await page.getByTestId('conv-show-close').click();
  await expect(card).toHaveCount(0);
  await shot(page, '43-conv-solo-360');
  await checkLayout(page, 'conversation-solo-360');
});

// US121: reply style 自分で読む shows a katakana reading and does not speak the English.
test('US121 reply style 自分で読む shows katakana and makes no Polly request', async ({ page }) => {
  await setConv(page, { reply: 'self' });
  let polly = 0;
  page.on('request', (r) => isPolly(r) && polly++);
  await type(page, 'お会いできてうれしいです');
  await expect(own(page).last().locator('.main')).toContainText(/nice|glad|pleased|meet/i);
  await expect(own(page).last().getByTestId('conv-kana')).toHaveText(/^[\u30A0-\u30FF\s、。?!,.ー・]+$/, { timeout: 20_000 });
  await page.waitForTimeout(1500);
  expect(polly, 'no automatic English TTS in 自分で読む').toBe(0);
  await shot(page, '44-conv-reply-self');
  await checkLayout(page, 'conversation-reply-self');
});

// US122: settings persist across reload (this device, localStorage).
test('US122 会話の設定: defaults, then changes survive a reload', async ({ page }) => {
  await page.getByTestId('conv-settings').click();
  const sheet = page.getByRole('dialog', { name: '会話の設定' });
  await expect(sheet.getByRole('radio', { name: 'ひとりで操作' })).toBeChecked();
  await expect(sheet.getByRole('radio', { name: 'アプリに話させる' })).toBeChecked();
  await expect(sheet.getByRole('switch', { name: /相手の言葉を日本語で読み上げ/ })).not.toBeChecked();
  // Let the sheet finish sliding up before hit-testing and the screenshot (its position stops changing).
  await expect.poll(async () => {
    const a = (await sheet.boundingBox())?.y;
    await page.waitForTimeout(200);
    return a === (await sheet.boundingBox())?.y;
  }).toBe(true);
  await shot(page, '45-conv-settings');
  await checkLayout(page, 'conv-settings');
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);

  await setConv(page, { layout: 'facing', reply: 'self', readJa: true });
  await expect(page.getByTestId('half-en-US')).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('half-en-US')).toBeVisible();
  await expect(page.getByTestId('conv-btn-me')).toHaveCount(0);
  await page.getByTestId('conv-settings').click();
  await expect(sheet.getByRole('radio', { name: '向かい合わせ' })).toBeChecked();
  await expect(sheet.getByRole('radio', { name: '自分で読む' })).toBeChecked();
  await expect(sheet.getByRole('switch', { name: /相手の言葉を日本語で読み上げ/ })).toBeChecked();
});

// US2 (facing layout, selectable): the previous face-to-face behavior with half-* test ids.
test('US2 facing layout: speak Japanese, partner sees and hears English (412px and 360px)', async ({ page }) => {
  await setConv(page, { layout: 'facing' });
  const me = page.getByTestId('half-ja-JP');
  const partner = page.getByTestId('half-en-US');
  expect(await partner.evaluate((el) => getComputedStyle(el).transform)).toMatch(/^matrix\(-1, 0, 0, -1/);
  await checkLayout(page, 'conversation-facing-empty');
  const polly = page.waitForRequest(isPolly, { timeout: 40_000 });

  await me.getByRole('button', { name: /タップして日本語で話す/ }).click();
  await expect(me.getByText(/聞き取り中/)).toBeVisible();
  await expect(me.locator('.bubble.own .main').first()).toContainText(/基調講演|会場/, { timeout: 30_000 });
  await expect(partner.locator('.bubble.theirs .main').first()).toContainText(/keynote|venue|where/i);
  await shot(page, '03b-conversation-facing');
  await checkLayout(page, 'conversation-facing-live');
  await polly;

  await me.getByRole('button', { name: /聞き取り中/ }).click();
  await expect(me.getByText('タップして日本語で話す')).toBeVisible();
  await expect.poll(() => liveTracks(page)).toEqual([]);
  await page.setViewportSize({ width: 360, height: 780 });
  await shot(page, '03c-conversation-facing-360');
  await checkLayout(page, 'conversation-facing-360');
});

// US145: 「会話する」 is the primary button. One tap, no language choice; Japanese speech lands on 浅田's side with English.
test('US145 solo: 会話する detects Japanese by itself and stays on until stopped', async ({ page }) => {
  const auto = page.getByTestId('conv-btn-auto');
  await expect(auto).toContainText('会話する');
  await expect(auto).toContainText('自動判定');
  await checkLayout(page, 'conversation-auto-empty');
  await auto.click();
  await expect(auto).toHaveAttribute('aria-pressed', 'true');
  await expect(auto).toContainText(/聞き取り中/, { timeout: 15_000 });
  await expect(page.getByTestId('conv-btn-me')).toHaveAttribute('aria-pressed', 'false');
  await expect(own(page).first().locator('.sub')).toContainText(/基調講演|会場/, { timeout: 30_000 });
  await expect(own(page).first().locator('.main')).toContainText(/keynote|venue|where/i);
  await checkLayout(page, 'conversation-auto-live');
  // Still listening after a final result (no tap needed for the next turn).
  await expect(auto).toHaveAttribute('aria-pressed', 'true');
  // Manual override: 自分が話す switches to a fixed language; tapping 会話する again returns to auto.
  await (await hold(page))(); // a short hold: switches away from auto, stops again on release
  await expect(auto).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByTestId('conv-btn-me')).toHaveAttribute('aria-pressed', 'false');
  await auto.click();
  await expect(auto).toHaveAttribute('aria-pressed', 'true');
  await auto.click();
  await expect(auto).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(() => liveTracks(page)).toEqual([]);
});
