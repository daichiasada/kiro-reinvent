import { expect, test, devices, type BrowserContext, type Page } from '@playwright/test';
import { checkLayout, goTab, shot } from './helpers';

// US84-US87: the three stay hotels (Luxor, Excalibur, Harrah's) on the venue map. They are not venues:
// no floor map, no stamps, and the six venue labels stay as they were.
const LUXOR = { latitude: 36.0957, longitude: -115.176, accuracy: 10 };
const EXCALIBUR = { latitude: 36.0987, longitude: -115.176, accuracy: 10 };
const HARRAHS = { latitude: 36.11964, longitude: -115.17006, accuracy: 10 };

test.describe.configure({ mode: 'serial' });
let ctx: BrowserContext, page: Page;
const name = () => process.env.QA_EMAIL_A!.split('@')[0].split('+')[0];

test.beforeAll(async ({ browser }) => {
  ctx = await browser.newContext({ ...devices['Pixel 7'], locale: 'ja-JP', geolocation: LUXOR, permissions: ['geolocation'] });
  page = await ctx.newPage();
  await page.goto('/');
  await page.getByLabel('メールアドレス').fill(process.env.QA_EMAIL_A!);
  await page.getByLabel('パスワード', { exact: true }).fill(process.env.QA_PASSWORD_A!);
  await page.getByRole('button', { name: 'サインイン' }).click();
  await goTab(page, 'map');
  await expect(page.locator('.venue-label').filter({ hasText: 'Venetian' })).toBeVisible({ timeout: 30_000 });
});
test.afterAll(async () => {
  await ctx?.close();
});

test('US84 地図に宿泊先のホテル 3 か所が、会場とは別の見た目で出る。会場は 6 か所のまま', async () => {
  await expect(page.locator('.hotel-label')).toHaveCount(3);
  await expect(page.locator('.venue-label')).toHaveCount(6);
  for (const n of ['Luxor', 'Excalibur', "Harrah's"]) await expect(page.locator('.hotel-label').filter({ hasText: n })).toBeVisible();
  // Initial view fits all three hotels, fully inside the map, tap targets >= 44px.
  const map = (await page.getByTestId('map').boundingBox())!;
  for (const l of await page.locator('.hotel-label').all()) {
    const b = (await l.boundingBox())!;
    expect(b.x).toBeGreaterThanOrEqual(map.x);
    expect(b.x + b.width).toBeLessThanOrEqual(map.x + map.width);
    expect(b.y).toBeGreaterThanOrEqual(map.y);
    expect(b.y + b.height).toBeLessThanOrEqual(map.y + map.height);
    expect(b.height).toBeGreaterThanOrEqual(44);
    expect(b.width).toBeGreaterThanOrEqual(44);
  }
  // No hotel label hides another label.
  const boxes = await page.locator('.hotel-label, .venue-label').evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { t: e.textContent, x: r.x, y: r.y, w: r.width, h: r.height }; }));
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const a = boxes[i], b = boxes[j];
    if (!a.t?.match(/Luxor|Excalibur|Harrah/) && !b.t?.match(/Luxor|Excalibur|Harrah/)) continue; // venue labels already crowd each other (pre-existing)
    const overlap = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    expect(overlap, `${a.t} overlaps ${b.t}`).toBe(false);
  }
  await checkLayout(page, 'map-hotels');
  await shot(page, '84-map-hotels');
});

test('US85 ホテルをタップすると名前と住所の案内が出て、フロア図には移動しない', async () => {
  await page.locator('.hotel-label').filter({ hasText: 'Excalibur' }).click();
  const card = page.getByTestId('hotel-card');
  await expect(card).toContainText('Excalibur Hotel & Casino');
  await expect(card).toContainText('3850 S Las Vegas Blvd');
  await expect(card).toContainText('宿泊先 (会議の会場ではありません)');
  await expect(page.getByTestId('map-mode-map')).toBeVisible();
  await expect(page.getByTestId('floor-back')).toHaveCount(0);
  await shot(page, '85-hotel-card');
});

test('US86 ホテルの中で位置を共有すると、メンバー一覧と履歴にホテル名が出る', async () => {
  test.setTimeout(150_000);
  await page.getByRole('switch', { name: '位置を共有する' }).click();
  await expect(page.getByTestId('team-handle')).toContainText(/位置を共有中 ±10m · Luxor/, { timeout: 20_000 });
  const btn = page.getByRole('button', { name: 'パネルを開く' });
  if (await btn.isVisible()) await btn.click();
  const row = page.getByTestId('member-row').filter({ hasText: name() }).first();
  await expect(row).toContainText('Luxor', { timeout: 25_000 });
  await shot(page, '86-members-luxor');
  await page.waitForTimeout(16_000);
  await ctx.setGeolocation(EXCALIBUR);
  await expect(page.getByTestId('team-handle')).toContainText(/Excalibur/, { timeout: 30_000 });
  await page.waitForTimeout(16_000);
  await ctx.setGeolocation(HARRAHS);
  await expect(page.getByTestId('team-handle')).toContainText(/Harrah's/, { timeout: 30_000 });
  await expect(row).toContainText("Harrah's", { timeout: 25_000 });
  await page.getByTestId('team-tab-history').click();
  await expect(page.locator('.history')).toContainText(`${name()} Luxor に入場`, { timeout: 25_000 });
  await expect(page.locator('.history')).toContainText(`${name()} Excalibur に入場`);
  await expect(page.locator('.history')).toContainText(`${name()} Harrah's に入場`);
  await shot(page, '87-history-hotels');
});

test('US87 ホテルにいても、スタンプと会場バッジは増えない', async () => {
  await goTab(page, 'events');
  await expect(page.getByText(/^スタンプ \d+\/\d+$/)).toBeVisible();
  const before = await page.getByLabel('会場バッジ').locator('.vbadge.on').count();
  for (const g of [LUXOR, EXCALIBUR, HARRAHS]) {
    await ctx.setGeolocation(g);
    await page.getByTestId('check-here').click();
    await expect(page.getByText(/現在地: /)).toBeVisible();
    await expect(page.getByTestId('stamp-prompt')).toHaveCount(0);
  }
  await expect(page.getByLabel('会場バッジ').locator('.vbadge.on')).toHaveCount(before);
  await shot(page, '88-events-at-hotel');
});
