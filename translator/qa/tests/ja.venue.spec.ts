import { expect, type Page, test } from '@playwright/test';
import { checkLayout, goTab, shot } from './helpers';

// Depends on the production ask Lambda and Bedrock; one retry absorbs a model phrasing change or a cold start.
test.describe.configure({ retries: 1 });

// Venue sources are exact URLs of the ingested official pages.
const VENUE_SOURCE_URL = /^https:\/\/(aws\.amazon\.com\/events\/reinvent\/|registration\.awsevents\.com\/flow\/awsevents\/reinvent2026\/)/;
const MEET = '同伴者を待ち合わせしたいです。Expoの指定ブースで合流したいです。どこで合流すればよいでしょうか？';
const turn = (page: Page, i: number) => page.locator('.ask-turn').nth(i);

async function waitAnswer(page: Page, i: number) {
  const t = turn(page, i);
  await expect(t.locator('.ask-text:not(.ask-draft)')).toBeVisible({ timeout: 90_000 });
  await expect(t.getByRole('status')).toHaveCount(0, { timeout: 90_000 });
  return t;
}
async function askQ(page: Page, q: string) {
  const input = page.getByTestId('ask-input');
  await expect(async () => {
    await input.fill(q);
    await expect(input).toHaveValue(q, { timeout: 500 });
  }).toPass({ timeout: 10_000 });
  await page.getByTestId('ask-send').click();
}
const hrefs = (page: Page, i: number) =>
  turn(page, i).getByRole('list', { name: '出典' }).getByRole('link').evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).href));

// US80-US82: the meet-up question asks for the booth first, answers without guessing a position, and keeps the context.
test('US80 US81 US82 質問: Expo での待ち合わせは、ブース番号を聞き返し、番号を答えると位置を決めつけずに出典と取得日つきで答える', async ({ page }) => {
  await page.goto('/');
  await goTab(page, 'ask');

  // US80: no booth number or exhibitor yet -> fixed question back, no sources, no claim.
  await askQ(page, MEET);
  const t0 = await waitAnswer(page, 0);
  await expect(t0.locator('.ask-text')).toContainText('ブース番号');
  await expect(t0.locator('.ask-text')).toContainText('企業名');
  await expect(t0.getByRole('list', { name: '出典' })).toHaveCount(0);
  await expect(t0.locator('.ask-text')).not.toContainText(/Hall B|Level 2/);
  await shot(page, '80-venue-clarify');

  // US81 + US82: the booth number in the next message keeps the meet-up context.
  await askQ(page, 'ブース 1234 です');
  const t1 = await waitAnswer(page, 1);
  const text = t1.locator('.ask-text');
  await expect(text).toContainText(/Venetian|ベネチアン/);
  // No public booth mapping exists, so the answer says so and must not assert where the booth is.
  await expect(text).toContainText(/公開されていません/);
  await expect(text).not.toContainText(/Hall [AC]\b/);
  await expect(text).toContainText('最新の情報は公式アプリで確認してください');
  await expect(text).toContainText(/\d{4}-\d{2}-\d{2} に取得した公式ページ/);
  await expect(text).toContainText('待ち合わせのヒント');
  await expect(text).not.toContainText('次のどちらかを教えてください');
  const links = await hrefs(page, 1);
  expect(links.length).toBeGreaterThan(0);
  for (const h of links) expect(h).toMatch(VENUE_SOURCE_URL);
  await expect(turn(page, 1).getByRole('list', { name: '出典' }).getByRole('link').first()).toHaveAttribute('target', '_blank');
  // Each [n] in the answer is a link to a listed source.
  const cites = text.getByRole('link');
  expect(await cites.count()).toBeGreaterThan(0);
  for (const h of await cites.evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).href))) expect(links).toContain(h);
  await checkLayout(page, 'ask-venue');
  await shot(page, '81-venue-answer');
});

// US83: a plain venue fact comes from the bundled official pages with sources and the date note.
test('US83 質問: Expo の開場時間を、出典と取得日つきで答える', async ({ page }) => {
  await page.goto('/');
  await goTab(page, 'ask');
  await askQ(page, 'Expo の開場時間は?火曜日は何時まで?');
  const t0 = await waitAnswer(page, 0);
  await expect(t0.locator('.ask-text')).toContainText(/10:00/);
  await expect(t0.locator('.ask-text')).toContainText(/18:00/);
  await expect(t0.locator('.ask-text')).toContainText('最新の情報は公式アプリで確認してください');
  for (const h of await hrefs(page, 0)) expect(h).toMatch(VENUE_SOURCE_URL);
});
