import { expect, test, type Browser, type BrowserContext, type Page, devices } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { checkLayout, goTab, shot } from './helpers';

// US13–US16: two colleagues share locations on the venue map and floor maps.
const VENETIAN = { latitude: 36.12117, longitude: -115.16965, accuracy: 10 };
const FORUM = { latitude: 36.11837, longitude: -115.16628, accuracy: 10 };
const CAESARS = { latitude: 36.11601, longitude: -115.17474, accuracy: 10 };
const floorPng = path.join(import.meta.dirname, '../media/floor.png');

test.describe.configure({ mode: 'serial' });

let A: Page, B: Page, ctxA: BrowserContext, ctxB: BrowserContext;
const nameA = () => process.env.QA_EMAIL_A!.split('@')[0].split('+')[0];
const nameB = () => process.env.QA_EMAIL_B!.split('@')[0].split('+')[0];

async function signIn(browser: Browser, email: string, password: string, geo: typeof VENETIAN) {
  const ctx = await browser.newContext({ ...devices['Pixel 7'], locale: 'ja-JP', geolocation: geo, permissions: ['geolocation'] });
  const page = await ctx.newPage();
  page.on('dialog', (d) => d.accept());
  await page.goto('/');
  await page.getByLabel('メールアドレス').fill(email);
  await page.getByLabel('パスワード', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'サインイン' }).click();
  await goTab(page, 'map');
  await expect(page.getByTestId('map-mode-map')).toBeVisible();
  return { ctx, page };
}

const member = (p: Page, name: string) => p.getByTestId('member-row').filter({ hasText: name }).first();
// Real users may share on the same deployment; only count the QA users' markers.
const qaMarkers = (p: Page) => p.locator('.member-marker').filter({ has: p.locator('.name', { hasText: /^qa-[ab]/ }) });

/** Opens the team panel if it starts collapsed (it does while sharing is on). */
async function openPanel(p: Page) {
  await expect(p.getByTestId('team-handle')).toBeVisible();
  const btn = p.getByRole('button', { name: 'パネルを開く' });
  if (await btn.isVisible()) await btn.click();
  await expect(p.getByRole('button', { name: 'パネルを閉じる' })).toBeVisible();
}
async function openMapTab(p: Page) {
  await goTab(p, 'map');
  await openPanel(p);
}

/** Removes items and floor maps created by previous QA runs (QA users only). */
function resetQaData() {
  const aws = (...args: string[]) => JSON.parse(execFileSync('aws', ['--region', 'us-west-2', '--output', 'json', ...args]).toString() || '{}');
  const table = process.env.TABLE!;
  const qaNames = new Set([nameA(), nameB()]);
  const ids = new Set<string>();
  for (const g of ['profile', 'pos']) {
    const r = aws('dynamodb', 'query', '--table-name', table, '--index-name', 'byTime', '--key-condition-expression', 'g = :g', '--expression-attribute-values', JSON.stringify({ ':g': { S: g } }));
    for (const i of r.Items ?? []) {
      if (g === 'profile' && qaNames.has(i.name.S)) ids.add(i.pk.S);
      if (ids.has(i.pk.S)) aws('dynamodb', 'delete-item', '--table-name', table, '--key', JSON.stringify({ pk: i.pk, sk: i.sk }));
    }
  }
  const objs = aws('s3api', 'list-objects-v2', '--bucket', process.env.FLOOR_BUCKET!, '--prefix', 'floormaps/');
  for (const o of objs.Contents ?? []) if (o.Key.includes('QA')) aws('s3api', 'delete-object', '--bucket', process.env.FLOOR_BUCKET!, '--key', o.Key);
}

test.beforeAll(async ({ browser }) => {
  resetQaData();
  ({ ctx: ctxA, page: A } = await signIn(browser, process.env.QA_EMAIL_A!, process.env.QA_PASSWORD_A!, VENETIAN));
  ({ ctx: ctxB, page: B } = await signIn(browser, process.env.QA_EMAIL_B!, process.env.QA_PASSWORD_B!, FORUM));
});
test.afterAll(async () => {
  await ctxA?.close();
  await ctxB?.close();
});

test('US13 share my location and see it on the venue map', async () => {
  await expect(A.getByText('位置の共有はオフ')).toBeVisible();
  await expect(A.locator('.venue-label').filter({ hasText: 'Venetian' })).toBeVisible({ timeout: 30_000 }); // map loaded
  await A.getByRole('switch', { name: '位置を共有する' }).click();
  await expect(A.getByTestId('team-handle')).toContainText(/位置を共有中 ±10m · Venetian/, { timeout: 20_000 });
  await expect(qaMarkers(A)).toHaveCount(1, { timeout: 15_000 });
  await checkLayout(A, 'map-live');
  await shot(A, '17-map-sharing');
});

test('US14 teammates see each other live, with venue names', async () => {
  await B.getByRole('switch', { name: '位置を共有する' }).click();
  await expect(B.getByTestId('team-handle')).toContainText(/Forum/, { timeout: 20_000 });
  // A sees B (poll interval 10 s), and B sees A.
  await expect(member(A, nameB())).toContainText('Caesars Forum', { timeout: 25_000 });
  await expect(member(B, nameA())).toContainText('The Venetian', { timeout: 25_000 });
  await expect(qaMarkers(B)).toHaveCount(2);
  await shot(B, '18-map-two-members');
});

test('US15 history: moves, trail distance and 30-day replay', async () => {
  test.setTimeout(150_000);
  // A walks from the Venetian to Caesars Palace (posting is throttled to 15 s).
  await A.waitForTimeout(16_000);
  await ctxA.setGeolocation(CAESARS);
  await expect(A.getByTestId('team-handle')).toContainText(/Caesars/, { timeout: 30_000 });

  await expect(member(B, nameA())).toContainText('Caesars Palace', { timeout: 25_000 });
  await expect(member(B, nameA())).toContainText(/0\.[5-9] km/); // ≈0.6 km walked
  await B.getByTestId('team-tab-history').click();
  await expect(B.locator('.history')).toContainText(`${nameA()} Caesars Palace に入場`);
  await expect(B.locator('.history')).toContainText(`${nameA()} The Venetian / Palazzo に入場`);
  await checkLayout(B, 'map-history');
  await shot(B, '19-map-history');

  // Replay: scrub to the start of the 30-day window → nobody on the map; back to LIVE → both again.
  const slider = B.getByLabel('表示する時刻');
  await slider.evaluate((el: HTMLInputElement) => {
    // Use the native setter so React sees the change (like a real drag).
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, el.min);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await expect(B.getByRole('button', { name: '現在に戻る' })).toHaveText(/\d\d:\d\d/);
  await expect(qaMarkers(B)).toHaveCount(0);
  await expect(B.getByTestId('team-tab-history')).toContainText('履歴 (再生中)');
  await B.getByRole('button', { name: '現在に戻る' }).click();
  await expect(B.getByRole('button', { name: '現在に戻る' })).toHaveText('LIVE');
  await expect(qaMarkers(B)).toHaveCount(2);

  // Play animates through the day.
  await B.getByRole('button', { name: '30日間を再生' }).click();
  await expect(B.getByRole('button', { name: '現在に戻る' })).toHaveText(/\d\d:\d\d/);
  await B.getByRole('button', { name: '一時停止' }).click();
  await B.getByRole('button', { name: '現在に戻る' }).click();
});

test('US19 tapping a venue on the map opens its floors as a building', async () => {
  await A.getByTestId('map-mode-map').click();
  await A.getByRole('button', { name: 'The Venetian / Palazzoのフロア図を開く' }).click();
  await expect(A.locator('.venue-floors .floor-head')).toContainText('The Venetian / Palazzo');
  // Building: floors top-down (5F…1F), then overview maps below the ground line.
  const slabs = A.locator('.building .stack .slab .lv');
  await expect(slabs).toHaveText(['5F', '4F', '3F', '2F', '1F']);
  await expect(A.locator('.building .others .slab .lv')).toHaveText(['入口']);
  // Default = lowest floor; selected slab is pressed and the title shows the floor.
  await expect(A.getByRole('button', { name: /^1F / })).toHaveAttribute('aria-pressed', 'true');
  await expect(A.locator('.lv-badge')).toHaveText('1F');
  // Go up to 2F: slides in from the top, loads the official plan.
  await A.getByRole('button', { name: /^2F / }).click();
  await expect(A.locator('.lv-badge')).toHaveText('2F');
  await expect(A.locator('.floor')).toHaveClass(/slide-up/);
  const img = A.getByRole('img', { name: /^2F Expo Hall A–D/ });
  await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth)).toBeGreaterThan(1000);
  await checkLayout(A, 'floor-building');
  await shot(A, '22-floor-building');
  // Back down to 1F slides from the bottom.
  await A.getByRole('button', { name: /^1F / }).click();
  await expect(A.locator('.floor')).toHaveClass(/slide-down/);
});

test('US16 check in on a floor; teammate sees the pin on that floor', async () => {
  // A adds a QA floor (6F) and checks in there.
  await A.getByRole('button', { name: 'フロア図を追加' }).click();
  await expect(A.getByRole('combobox', { name: '会場' })).toContainText('The Venetian / Palazzo'); // preselected
  await A.getByRole('combobox', { name: '階' }).click();
  await A.getByRole('option', { name: '6F', exact: true }).click();
  await expect(A.getByRole('listbox')).toHaveCount(0); // the sheet is inert while it closes
  await A.getByLabel('名前', { exact: true }).fill('QA テスト');
  await A.getByTestId('floor-file').setInputFiles(floorPng);
  await A.getByTestId('floor-upload').click();
  await expect(A.locator('.building .stack .slab .lv').first()).toHaveText('6F', { timeout: 20_000 });
  await expect(A.locator('.lv-badge')).toHaveText('6F');
  const img = A.getByRole('img', { name: '6F QA テスト' });
  await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth)).toBeGreaterThan(0);
  // Wait until the image box stops moving (layout shifts while the page settles skew the tap point).
  let prev = '';
  await expect.poll(async () => { const b = await img.boundingBox(); const k = JSON.stringify(b); const same = k === prev; prev = k; return same; }, { intervals: [400] }).toBe(true);
  const box = (await img.boundingBox())!;
  await A.mouse.click(box.x + box.width * 0.52, box.y + box.height * 0.75);
  await expect(A.getByTestId('checkin-sheet')).toContainText('6F のここにチェックイン');
  await A.getByLabel('ひとこと').fill('Hall D 入口');
  await A.getByTestId('checkin-confirm').click();
  await expect(A.locator('.pin-label')).toContainText('Hall D 入口');
  // My avatar appears on the 6F slab.
  await expect(A.getByRole('button', { name: /^6F / }).locator('.dot.me')).toHaveCount(1);
  await shot(A, '20-floor-checkin');

  // B: reload (new floor map list), tap Venetian on the map → opens at the busiest floor (6F).
  await B.reload();
  await openMapTab(B);
  // Collapse the team panel so the whole map is visible, then tap the venue label.
  await B.getByRole('button', { name: 'パネルを閉じる' }).click();
  await B.getByRole('button', { name: 'The Venetian / Palazzoのフロア図を開く' }).click();
  await expect(B.locator('.lv-badge')).toHaveText('6F', { timeout: 20_000 });
  await expect(B.getByRole('button', { name: /^6F / }).locator('.dot')).toHaveCount(1);
  await expect(B.locator('.pin-label')).toContainText(nameA());
  await expect(B.getByRole('img', { name: '6F QA テスト' })).toBeVisible();
  await expect.poll(() => B.getByRole('img', { name: '6F QA テスト' }).evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth)).toBeGreaterThan(0);
  const pin = await B.getByTestId('floor-pin').first().evaluate((el) => ({ l: (el as HTMLElement).style.left, t: (el as HTMLElement).style.top }));
  // Within 2% of where A tapped (sub-pixel layout differences between devices).
  expect(Math.abs(parseFloat(pin.l) - 52)).toBeLessThan(2);
  expect(Math.abs(parseFloat(pin.t) - 75)).toBeLessThan(2);
  await shot(B, '21-floor-teammate');

  // History and member list say "Venetian 6F".
  await B.getByTestId('map-mode-map').click();
  await openPanel(B);
  await B.getByTestId('team-tab-history').click();
  await expect(B.locator('.history')).toContainText('Venetian 6F「Hall D 入口」');
});

test('US18 venue cards list official floor maps; campus map opens', async () => {
  await A.getByTestId('map-mode-map').click();
  // The floor tab resumes the last venue (Venetian); ← goes to the venue list.
  await A.getByTestId('map-mode-floor').click();
  await expect(A.locator('.venue-floors .floor-head')).toContainText('The Venetian');
  await A.getByTestId('floor-back').click();
  const cards = A.getByTestId('venue-card');
  await expect(cards).toHaveCount(7); // campus + 6 official venues
  await expect(cards.filter({ hasText: 'The Venetian' })).toContainText('1F 〜 6F');
  await expect(cards.filter({ hasText: 'The Venetian' }).locator('.dot')).toHaveCount(1); // A checked in
  await expect(cards.filter({ hasText: 'MGM Grand' })).toContainText('1F 〜 3F');
  await expect(cards.filter({ hasText: 'Encore' })).toContainText('2F 〜 2F');
  await expect(cards.filter({ hasText: 'Wynn' })).toContainText('全体図 2枚');
  await expect(cards.filter({ hasText: 'Caesars Palace' })).toContainText('フロア図なし');
  await checkLayout(A, 'floor-venues');
  await shot(A, '23-floor-venues');
  await cards.filter({ hasText: 'キャンパス全体' }).click();
  await expect(A.getByRole('img', { name: '全体図 re:Invent キャンパス全体図' })).toBeVisible();
  await A.getByTestId('floor-back').click();
  await expect(cards).toHaveCount(7);
  // Only the six official venues have geofences (Mandalay Bay is not a 2026 venue).
  await A.getByTestId('map-mode-map').click();
  await expect(A.locator('.venue-label')).toHaveCount(6);
});

test('US17 privacy: positions older than 30 days are hidden; own history can be deleted', async () => {
  // Seed A's positions directly (admin credentials). Both use the new 30-day retention for `expiresAt`.
  const pool = process.env.TABLE!;
  const profiles = JSON.parse(execFileSync('aws', ['dynamodb', 'query', '--region', 'us-west-2', '--table-name', pool, '--index-name', 'byTime',
    '--key-condition-expression', 'g = :g', '--expression-attribute-values', '{":g":{"S":"profile"}}', '--output', 'json']).toString());
  const aId = profiles.Items.find((i: { name: { S: string } }) => i.name.S === nameA()).pk.S;
  const putPos = (ts: number, lat: string, lng: string, venue: string) => execFileSync('aws', ['dynamodb', 'put-item', '--region', 'us-west-2', '--table-name', pool, '--item', JSON.stringify({
    pk: { S: aId }, sk: { S: `pos#${ts}` }, g: { S: 'pos' }, ts: { N: String(ts) }, kind: { S: 'gps' },
    lat: { N: lat }, lng: { N: lng }, acc: { N: '10' }, venue: { S: venue },
    expiresAt: { N: String(Math.floor(ts / 1000) + 30 * 86400) },
  })]);
  // 2 days old: outside the old 24 h window, inside the 30-day window → must be shown.
  const recent = Date.now() - 2 * 86400_000;
  putPos(recent, '36.10342', '-115.16841', 'mgm');
  // 30 days + 1 h old: outside the 30-day retention → must be hidden (expiresAt is 1 h in the past).
  const old = Date.now() - (30 * 86400_000 + 3600_000);
  putPos(old, '36.0957', '-115.176', 'luxor');
  await B.reload();
  await openMapTab(B);
  await B.getByTestId('team-tab-history').click();
  const aHistory = B.locator('.history li').filter({ hasText: nameA() });
  await expect(aHistory.filter({ hasText: 'MGM' })).toHaveCount(1);
  await expect(aHistory.filter({ hasText: 'Luxor' })).toHaveCount(0);

  // A stops sharing and deletes their history → B no longer sees A's positions.
  await A.getByTestId('map-mode-map').click();
  await openPanel(A);
  const stopSharing = A.getByRole('switch', { name: '共有を止める' });
  if (await stopSharing.isVisible()) await stopSharing.click();
  await expect(A.getByText('位置の共有はオフ')).toBeVisible();
  await A.getByRole('button', { name: '自分の履歴を削除' }).click();
  await expect(member(A, nameA())).toContainText('位置なし', { timeout: 15_000 });
  await B.reload();
  await openMapTab(B);
  await expect(member(B, nameA())).toContainText('位置なし', { timeout: 20_000 });
});
