import { expect, test } from '@playwright/test';
import { checkLayout, liveTracks, setConv, shot, trackMedia } from './helpers';

const isPolly = (r: import('@playwright/test').Request) => r.url().includes('polly.us-west-2') && r.method() === 'POST';

test.beforeEach(async ({ page }) => {
  await trackMedia(page);
  await page.goto('/');
  await expect(page.getByTestId('conv-btn-partner')).toBeVisible();
});

// US3 + US119: the partner speaks English; 浅田 presses 相手が話す himself and reads the Japanese.
test('US3 US119 solo: 相手が話す turns English speech into Japanese for Takashi', async ({ page }) => {
  const them = page.getByTestId('conv-btn-partner');
  const theirs = page.getByTestId('conv-timeline').locator('.bubble.theirs:not(.partial)');

  await them.click();
  await expect(them).toHaveAttribute('aria-pressed', 'true');
  await expect(them).toContainText(/聞き取り中/);
  await expect(theirs.first().locator('.sub')).toContainText(/welcome|invent/i, { timeout: 30_000 });
  await expect(theirs.first().locator('.main')).toContainText(/re:Invent/, { timeout: 30_000 });
  await shot(page, '05-conversation-en');
  await checkLayout(page, 'conversation-en-solo');

  // Japanese is not auto-spoken by default (keeps the mic open for the partner)...
  let polly = 0;
  page.on('request', (r) => r.url().includes('polly.us-west-2') && polly++);
  await page.waitForTimeout(2500);
  expect(polly, 'no automatic Japanese TTS').toBe(0);
  // ...but can be replayed on demand.
  const replay = page.waitForRequest((r) => r.url().includes('polly.us-west-2'));
  await theirs.first().getByRole('button', { name: 'もう一度再生' }).click();
  await replay;

  await them.click();
  await expect(them).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(() => liveTracks(page)).toEqual([]);
});

// US123: with 相手の言葉を日本語で読み上げ on, the partner's Japanese translation is spoken (ja-JP Polly request).
test('US123 readPartnerJa on: partner English is read aloud in Japanese', async ({ page }) => {
  await setConv(page, { readJa: true });
  const ja = page.waitForRequest((r) => isPolly(r) && /ja-JP|Kazuha/.test(r.postData() ?? ''), { timeout: 45_000 });
  await page.getByTestId('conv-btn-partner').click();
  await expect(page.getByTestId('conv-timeline').locator('.bubble.theirs:not(.partial) .main').first()).toContainText(/re:Invent/, { timeout: 30_000 });
  await ja;
  await page.getByTestId('conv-btn-partner').click();
  await expect.poll(() => liveTracks(page)).toEqual([]);
});

// US3 (facing layout, selectable): the partner taps their own upside-down button.
test('US3 facing layout: partner speaks English, Takashi reads Japanese', async ({ page }) => {
  await setConv(page, { layout: 'facing' });
  const partner = page.getByTestId('half-en-US');
  const me = page.getByTestId('half-ja-JP');

  await partner.getByRole('button', { name: /Tap to speak English/ }).click();
  await expect(partner.getByText(/Listening/)).toBeVisible();
  await expect(partner.locator('.bubble.own .main').first()).toContainText(/welcome|invent/i, { timeout: 30_000 });
  await expect(me.locator('.bubble.theirs:not(.partial) .main').first()).toContainText(/re:Invent/, { timeout: 30_000 });
  await shot(page, '05b-conversation-en-facing');

  let polly = 0;
  page.on('request', (r) => r.url().includes('polly.us-west-2') && polly++);
  await page.waitForTimeout(2500);
  expect(polly, 'no automatic Japanese TTS').toBe(0);
  const replay = page.waitForRequest((r) => r.url().includes('polly.us-west-2'));
  await me.locator('.bubble.theirs:not(.partial) .replay').getByRole('button', { name: 'もう一度再生' }).first().click();
  await replay;

  await partner.getByRole('button', { name: /Listening/ }).click();
  await expect.poll(() => liveTracks(page)).toEqual([]);
});

// US145: the same 会話する button puts English speech on the partner's side, without choosing 相手が話す.
test('US145 solo: 会話する detects English by itself', async ({ page }) => {
  const auto = page.getByTestId('conv-btn-auto');
  await auto.click();
  await expect(auto).toHaveAttribute('aria-pressed', 'true');
  const theirs = page.getByTestId('conv-timeline').locator('.bubble.theirs:not(.partial)');
  await expect(theirs.first().locator('.sub')).toContainText(/welcome|invent/i, { timeout: 30_000 });
  await expect(theirs.first().locator('.main')).toContainText(/re:Invent/, { timeout: 30_000 });
  await auto.click();
  await expect.poll(() => liveTracks(page)).toEqual([]);
});
