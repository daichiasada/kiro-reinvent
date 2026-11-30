import { openForm } from './ui';
import { expect, test } from '@playwright/test';
import { pace } from './pace';

test('form to results, exports, print, share URL reload', async ({ page, context, baseURL }) => {
  test.setTimeout(15 * 60_000);
  await pace(2); // one recommendation + one share lookup
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

  await test.step('input to results', async () => {
    await page.goto('/');
    await openForm(page);
    await expect(page.getByTestId('privacy')).toBeVisible();
    await page.getByTestId('chip-SEC').click();
    await page.getByTestId('chip-AIM').click();
    await page.getByTestId('in-keywords').fill('IAM設計とBedrock');
    await page.getByTestId('submit').click();
    await expect(page.getByTestId('results')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('fallback-banner')).toHaveCount(0);
    expect(await page.locator('[data-testid^=cand1-]').count()).toBeGreaterThan(2);
    await expect(page.getByTestId('summary')).not.toBeEmpty();
    // First candidate shows Japanese title, English title, level, and a reason.
    const first = page.locator('[data-testid^=cand1-]').first();
    await expect(first).toContainText(/[ぁ-んァ-ン一-龥]/);
    await expect(first).toContainText(/L?[1-4]00|レベル/);
  });

  await test.step('CSV and ICS downloads', async () => {
    const [csv] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export-csv').click()]);
    const c = (await import('node:fs')).readFileSync(await csv.path()!, 'utf8').replace(/^\uFEFF/, '');
    expect(c.split(/\r?\n/)[0]).toBe('title,start,end,venue,room');
    expect(c.split(/\r?\n/).filter(Boolean).length).toBeGreaterThan(2);
    expect(c).toMatch(/-08:00/);
    const [ics] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export-ics').click()]);
    const i = (await import('node:fs')).readFileSync(await ics.path()!, 'utf8');
    expect(i).toContain('BEGIN:VCALENDAR');
    expect(i).toContain('BEGIN:VEVENT');
    expect(i).toMatch(/DTSTART:\d{8}T\d{6}Z/);
  });

  await test.step('relaxed one-day plan', async () => {
    await page.getByText('1 日ゆったりプラン').click();
    await expect(page.getByTestId('relaxed')).toBeVisible();
    await page.getByText('日ごとの候補').click();
    await expect(page.locator('[data-testid^=cand1-]').first()).toBeVisible();
  });

  await test.step('print view shows results only', async () => {
    await page.emulateMedia({ media: 'print' });
    await expect(page.getByTestId('results')).toBeVisible();
    await expect(page.getByTestId('submit')).toBeHidden();
    await expect(page.getByTestId('export-csv')).toBeHidden();
    await page.emulateMedia({ media: 'screen' });
  });

  let url = '';
  await test.step('share URL reload', async () => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.getByTestId('share').click();
    url = (await page.getByTestId('share-url').textContent()) ?? '';
    expect(url).toMatch(/#r=[0-9a-f]{16}$/);
    expect(url).not.toMatch(/IAM|Bedrock/); // the input never goes into the URL
    const summary = await page.getByTestId('summary').textContent();
    const p2 = await context.newPage();
    await p2.goto(`${baseURL}/${new URL(url).hash}`);
    await expect(p2.getByTestId('results')).toBeVisible({ timeout: 30_000 });
    await expect(p2.getByTestId('summary')).toHaveText(summary ?? '');
  });
  expect(errors, errors.join('\n')).toEqual([]);
});

test('forced LLM failure shows the fallback banner', async ({ page }) => {
  test.setTimeout(15 * 60_000);
  await pace(1);
  await page.route('**/api/recommend', (route) => route.continue({ headers: { ...route.request().headers(), 'x-picker-force': 'llm-fail' } }));
  await page.goto('/');
  await openForm(page);
  await page.getByTestId('chip-CMP').click();
  await page.getByTestId('submit').click();
  await expect(page.getByTestId('fallback-banner')).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('[data-testid^=cand1-]').first()).toBeVisible();
});

test('429 shows a waiting message, not a crash (mocked response)', async ({ page }) => {
  await page.route('**/api/recommend', (route) =>
    route.fulfill({ status: 429, contentType: 'application/json', headers: { 'retry-after': '120' }, body: JSON.stringify({ error: 'rate_limited', message: 'x', retryAfterSec: 120 }) }),
  );
  await page.goto('/');
  await openForm(page);
  await page.getByTestId('submit').click();
  await expect(page.getByTestId('error')).toBeVisible();
  await expect(page.getByTestId('results')).toHaveCount(0);
});

test('free text fields stop at the server limits', async ({ page }) => {
  await page.goto('/');
  await openForm(page);
  await page.getByTestId('in-keywords').fill('あ'.repeat(500));
  expect((await page.getByTestId('in-keywords').inputValue()).length).toBeLessThanOrEqual(200);
});

test('390px mobile width does not overflow horizontally', async ({ page }) => {
  test.setTimeout(15 * 60_000);
  await pace(1); // same input as the first test, so the model call is a cache hit
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto('/');
  await openForm(page);
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(await overflow()).toBeLessThanOrEqual(1);
  await page.getByTestId('chip-SEC').click();
  await page.getByTestId('chip-AIM').click();
  await page.getByTestId('in-keywords').fill('IAM設計とBedrock');
  await page.getByTestId('submit').click();
  await expect(page.getByTestId('results')).toBeVisible({ timeout: 60_000 });
  expect(await overflow()).toBeLessThanOrEqual(1);
  await expect(page.getByTestId('export-csv')).toBeVisible();
});
