import { openForm } from './ui';
import { expect, test } from '@playwright/test';
import { assertLayout } from './layoutAssert';

// Source links: attributes on every candidate (API mocked) and one real visit to the public catalog.
const CATALOG = 'https://registration.awsevents.com/flow/awsevents/reinvent2026/eventcatalog/page/eventcatalog';
const item = (i: number, code: string) => ({
  id: `e${i}`, code, title: `Session ${i}`, titleJa: `セッション ${i}`, start: `2026-12-01T${String(9 + i).padStart(2, '0')}:00:00-08:00`,
  end: `2026-12-01T${String(9 + i).padStart(2, '0')}:50:00-08:00`, room: 'Venetian / Level 3 / Titian 2203', venueId: 'venetian', track: 'AIM', level: 3,
  format: 'ブレイクアウト', reason: '理由', source: 'ai' as const,
});
const body = {
  ok: true, mode: 'ai', fallbackReason: null, congested: false, cached: false, summary: 'まとめ', dropped: 0, inputHash: '0123456789abcdef',
  days: [{ date: '2026-12-01', items: [{ ...item(0, 'AIM301-R1'), alt: item(1, 'SEC302') }, item(2, 'DAT318-S')] }],
};

test('every candidate has a safe source link', async ({ page }) => {
  await page.route('**/api/recommend', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) }));
  await page.goto('/');
  await openForm(page);
  await page.getByTestId('in-keywords').fill('AI エージェント');
  await page.getByTestId('submit').click();
  await expect(page.getByTestId('results')).toBeVisible();
  const links = page.getByTestId('source-link');
  await expect(links).toHaveCount(3);
  for (const [i, code] of ['AIM301-R1', 'SEC302', 'DAT318-S'].entries()) {
    const a = links.nth(i);
    await expect(a).toHaveAttribute('target', '_blank');
    await expect(a).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(a).toHaveAttribute('href', `${CATALOG}?search=${code}`);
  }
  expect(await assertLayout(page)).toEqual([]);
});

test('the real catalog opens filtered by the code (one external visit)', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto(`${CATALOG}?search=AIM301`, { waitUntil: 'networkidle' });
  await expect(page.locator('input').filter({ hasNot: page.locator('[type=radio]') }).last()).toBeVisible();
  await expect.poll(async () => page.evaluate(() => [...document.querySelectorAll('input')].some((i) => i.value === 'AIM301')), { timeout: 30_000 }).toBe(true);
  await expect(page.getByText(/AIM301/).first()).toBeVisible({ timeout: 30_000 });
});
