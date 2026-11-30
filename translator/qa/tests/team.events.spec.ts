import { expect, test, devices, type BrowserContext, type Page } from '@playwright/test';
import { checkLayout, goTab, pickVenue, shot } from './helpers';

// US25: the stamp prompt appears only at the right venue and inside the event's time window.
const VENETIAN = { latitude: 36.12117, longitude: -115.16965, accuracy: 10 };
const CAESARS = { latitude: 36.11601, longitude: -115.17474, accuracy: 10 };

test.describe.configure({ mode: 'serial' });
let ctx: BrowserContext, page: Page;

/** Las Vegas wall-clock date and "HH:MM" for now + minutes. */
function laNow(plusMin: number) {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(Date.now() + plusMin * 60_000));
  const g = (t: string) => p.find((x) => x.type === t)!.value;
  return { date: `${g('year')}-${g('month')}-${g('day')}`, time: `${g('hour')}:${g('minute')}` };
}

async function addEvent(title: string, venue: string, startMin: number, endMin: number) {
  const s = laNow(startMin);
  const e = laNow(endMin);
  test.skip(s.date !== e.date, 'crosses midnight in Las Vegas');
  await page.getByTestId('ev-add').click();
  await page.getByLabel('タイトル').fill(title);
  await page.getByLabel(/^日付 \(/).fill(s.date);
  await page.getByLabel('開始').fill(s.time);
  await page.getByLabel('終了').fill(e.time);
  await pickVenue(page, venue);
  await page.getByTestId('add-save').click();
  await expect(page.getByLabel('イベントを検索')).toHaveValue(title); // the app searches for the new title
  await page.getByLabel('イベントを検索').fill('qa-');
  const c = card(title);
  await c.getByRole('button', { name: '参加する' }).click();
  await expect(c).toHaveAttribute('data-status', 'planned');
}
const card = (title: string) => page.getByTestId('event-card').filter({ has: page.getByRole('heading', { name: title }) });

test.beforeAll(async ({ browser }) => {
  ctx = await browser.newContext({ ...devices['Pixel 7'], locale: 'ja-JP', geolocation: VENETIAN, permissions: ['geolocation'] });
  page = await ctx.newPage();
  await page.goto('/');
  await page.getByLabel('メールアドレス').fill(process.env.QA_EMAIL_A!);
  await page.getByLabel('パスワード', { exact: true }).fill(process.env.QA_PASSWORD_A!);
  await page.getByRole('button', { name: 'サインイン' }).click();
  await goTab(page, 'events');
  await expect(page.getByText(/^スタンプ \d+\/\d+$/)).toBeVisible();
});
test.afterAll(async () => {
  await ctx?.close();
});

test('US25 現在地が会場の中で、開催時間の 15 分前から終了までのときだけスタンプの案内が出る', async () => {
  await addEvent('qa-今ベネチアン', 'venetian', -5, 40);
  await addEvent('qa-今シーザース', 'caesars-palace', -5, 40);
  await addEvent('qa-まだ先ベネチアン', 'venetian', 120, 150);
  await expect(page.getByText('現在地: 未確認')).toBeVisible();
  await expect(page.getByTestId('stamp-prompt')).toHaveCount(0);

  // Position inside the Venetian: only the running Venetian event can be stamped.
  await page.getByTestId('check-here').click();
  await expect(page.getByText(/現在地: Venetian \(GPS\)/)).toBeVisible();
  await expect(page.getByTestId('stamp-prompt')).toBeVisible();
  await expect(card('qa-今ベネチアン').getByRole('button', { name: /スタンプを押す/ })).toBeVisible();
  await expect(card('qa-今シーザース').getByRole('button', { name: /スタンプを押す/ })).toHaveCount(0);
  await expect(card('qa-まだ先ベネチアン').getByRole('button', { name: /スタンプを押す/ })).toHaveCount(0); // outside the window
  await expect(card('qa-今ベネチアン').getByText('開催中')).toBeVisible();
  await shot(page, '25-events-stamp-prompt');
  await checkLayout(page, 'events-stamp-prompt');

  // Not silent: nothing is stamped until the button is pressed.
  await expect(card('qa-今ベネチアン')).toHaveAttribute('data-status', 'planned');
  await card('qa-今ベネチアン').getByRole('button', { name: /スタンプを押す/ }).click();
  await expect(card('qa-今ベネチアン')).toHaveAttribute('data-status', 'attended');
  await expect(card('qa-今ベネチアン')).toContainText('現在地');
  await expect(page.getByLabel('会場バッジ').locator('.vbadge.on')).toContainText('Venetian');

  // Move to Caesars Palace: the Caesars event becomes stampable.
  await ctx.setGeolocation(CAESARS);
  await page.getByTestId('check-here').click();
  await expect(page.getByText(/現在地: Caesars \(GPS\)/)).toBeVisible();
  await expect(card('qa-今シーザース').getByRole('button', { name: /スタンプを押す/ })).toBeVisible();
  await card('qa-今シーザース').getByRole('button', { name: /スタンプを押す/ }).click();
  await expect(page.getByLabel('会場バッジ').locator('.vbadge.on')).toHaveCount(2);
  await expect(page.getByText('スタンプ 2/3')).toBeVisible();
});

test('US25 フロア図のチェックインでもスタンプを押せる', async () => {
  await addEvent('qa-チェックイン用', 'mgm', -5, 40);
  await expect(card('qa-チェックイン用').getByRole('button', { name: /スタンプを押す/ })).toHaveCount(0);
  // The 位置 tab stores the venue of a floor-map check-in; simulate that record here.
  await page.evaluate(() => localStorage.setItem('lastCheckinVenue', JSON.stringify({ venue: 'mgm', ts: Date.now() })));
  await goTab(page, 'map');
  await goTab(page, 'events');
  await page.getByTestId('ev-add').waitFor();
  await expect(page.getByText('現在地: MGM (チェックイン)')).toBeVisible();
  await expect(card('qa-チェックイン用').getByRole('button', { name: /スタンプを押す/ })).toBeVisible();
  await card('qa-チェックイン用').getByRole('button', { name: /スタンプを押す/ }).click();
  await expect(card('qa-チェックイン用')).toContainText('チェックイン');
});
