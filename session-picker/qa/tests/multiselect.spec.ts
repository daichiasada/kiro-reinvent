import { openForm } from './ui';
import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { post } from './api';
import { pace } from './pace';
const __dirname = fileURLToPath(new URL('.', import.meta.url));

// Issue 24 part B: every form group is optional and multi-select. The first block mocks the API (no Bedrock):
//   cd web && npm run build; cd ../qa && LOCAL_PREVIEW=1 npx playwright test tests/multiselect.spec.ts
// The last test sends one real request (all empty input) and is skipped in local mode.
const FX = join(__dirname, '../../web/scripts/fixtures');
const events = JSON.parse(readFileSync(join(__dirname, '../../web/src/data/events.json'), 'utf8')).events as { id: string; code?: string; title: string; start: string; end: string; room?: string; venueId?: string }[];
const pick = events.filter((e) => e.code && /^[A-Z]{3}3/.test(e.code) && e.start.startsWith('2026-12-01')).slice(0, 2);
const item = (e: (typeof pick)[number]) => ({ id: e.id, code: e.code, title: e.title, titleJa: e.title, start: e.start, end: e.end, room: e.room ?? '', venueId: e.venueId ?? '', track: 'AI', level: 3, format: 'ワークショップ', reason: '理由', source: 'ai' });
const body = { ok: true, mode: 'ai', fallbackReason: null, congested: false, cached: false, summary: 'まとめ', dropped: 0, inputHash: '0123456789abcdef', days: [{ date: '2026-12-01', items: pick.map(item) }] };
const DAYS = ['2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04'];

async function mockApi(page: Page) {
  const sent: any[] = [];
  await page.route('**/api/recommend', (r) => {
    sent.push(JSON.parse(r.request().postData() ?? '{}'));
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
  return sent;
}
const pressed = (page: Page, id: string) => page.getByTestId(`chip-${id}`).getAttribute('aria-pressed');

test('clear every chip and submit: the request is valid and carries empty groups', async ({ page }) => {
  const sent = await mockApi(page);
  await page.goto('/');
  await openForm(page);
  // Defaults: saa, handson and four days are pressed. Each can be switched off.
  expect(await pressed(page, 'saa')).toBe('true');
  expect(await pressed(page, 'handson')).toBe('true');
  for (const id of ['saa', 'handson', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03']) await page.getByTestId(`chip-${id}`).click();
  await page.getByTestId('in-english').click();
  await page.getByText('詳細な条件 (任意)').click();
  await page.getByTestId('clear-perday').click();
  await expect(page.getByTestId('submit')).toBeEnabled();
  await page.getByTestId('submit').click();
  await expect(page.getByTestId('results')).toBeVisible();
  expect(sent).toHaveLength(1);
  const s = sent[0];
  expect(s.experience).toEqual([]);
  expect(s.goal).toEqual([]);
  expect(s.days).toEqual([]);
  expect(s.tracks).toEqual([]);
  expect(s.perDay).toBe(5);
  expect(s.englishAnxiety).toBe(false);
});

test('multi-select experience and goal are sent as lists', async ({ page }) => {
  const sent = await mockApi(page);
  await page.goto('/');
  await openForm(page);
  await page.getByTestId('chip-pro').click();
  await page.getByTestId('chip-deep').click();
  await page.getByText('あなたについて (任意)').click();
  await page.getByTestId('chip-security engineer').click();
  await page.getByTestId('chip-architect').click();
  await page.getByTestId('chip-under 1 year').click();
  await page.getByTestId('chip-1 to 3 years').click();
  await page.getByTestId('submit').click();
  await expect(page.getByTestId('results')).toBeVisible();
  expect([...sent[0].experience].sort()).toEqual(['pro', 'saa']);
  expect([...sent[0].goal].sort()).toEqual(['deep', 'handson']);
  expect(sent[0].keywords).toContain('security engineer');
  expect(sent[0].keywords).toContain('architect');
  expect(sent[0].keywords).toContain('experience under 1 year');
  expect(sent[0].keywords).toContain('experience 1 to 3 years');
});

test('a legacy share link (#r=<hash>) still looks up the cached result', async ({ page }) => {
  const calls: any[] = [];
  await page.route('**/api/recommend', (r) => {
    calls.push(JSON.parse(r.request().postData() ?? '{}'));
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
  await page.goto('/#r=34fcade29fcf0000');
  await expect(page.getByTestId('results')).toBeVisible();
  expect(calls[0]).toEqual({ lookup: '34fcade29fcf0000' });
});

test('legacy exported HTML (v1) and v1 JSON import and restore the form', async ({ page }) => {
  await mockApi(page);
  await page.goto('/');
  await page.getByTestId('import-file').setInputFiles(join(FX, 'export-v1.html'));
  await expect(page.getByTestId('import-success')).toBeVisible();
  await expect(page.getByTestId('results')).toBeVisible();
  await openForm(page);
  expect(await pressed(page, 'saa')).toBe('true');
  expect(await pressed(page, 'handson')).toBe('true');
  expect(await pressed(page, 'AIM')).toBe('true');
  await page.getByText('あなたについて (任意)').click();
  expect(await pressed(page, 'security engineer')).toBe('true');
  expect(await pressed(page, '1 to 3 years')).toBe('true');
  await page.getByTestId('import-file').setInputFiles(join(FX, 'state-v1.json'));
  await expect(page.getByTestId('import-success')).toBeVisible();
});

test('legacy sessionStorage memory (scalar experience and goal, string role) restores the form', async ({ page }) => {
  await mockApi(page);
  const mem = readFileSync(join(FX, 'session-memory-v1.json'), 'utf8');
  await page.addInitScript((m) => {
    if (!sessionStorage.getItem('reinvent-picker:session:v1')) sessionStorage.setItem('reinvent-picker:session:v1', m);
  }, mem);
  await page.goto('/');
  await openForm(page);
  expect(await pressed(page, 'pro')).toBe('true');
  expect(await pressed(page, 'saa')).toBe('false');
  expect(await pressed(page, 'deep')).toBe('true');
  expect(await pressed(page, 'AIM')).toBe('true');
  expect(await pressed(page, '2026-12-02')).toBe('true');
});

test('tap targets of every chip and control are at least 40px at 390x844', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockApi(page);
  await page.goto('/');
  await openForm(page);
  await page.getByText('詳細な条件 (任意)').click();
  await page.getByText('あなたについて (任意)').click();
  const small: string[] = [];
  // Chips and buttons are measured directly; a Selector by its whole pressable box (the inner combobox button is smaller).
  const boxes = await page.locator('form.form button:not([role=combobox]), form.form .astryx-selector').all();
  expect(boxes.length).toBeGreaterThan(40);
  for (const b of boxes) {
    if (!(await b.isVisible())) continue;
    const bb = await b.boundingBox();
    if (bb && bb.height < 39.5) small.push(`${(await b.textContent())?.trim().slice(0, 20) || (await b.getAttribute('data-testid'))}: ${bb.height.toFixed(1)}`);
  }
  expect(small, `controls under 40px: ${small.join(' | ')}`).toEqual([]);
});

test('live API: an all empty input returns a valid plan', async ({ request, baseURL }) => {
  test.skip(!!process.env.LOCAL_PREVIEW, 'sends one real request');
  test.setTimeout(15 * 60_000);
  await pace(1);
  const r = await post(request, JSON.stringify({ experience: [], goal: [], tracks: [], keywords: '', formats: [], days: [], venues: [], avoid: '', englishAnxiety: false, perDay: 3 }));
  expect(r.status, baseURL ?? '').toBe(200);
  expect(r.json.ok).toBe(true);
  expect(r.json.days.length).toBeGreaterThan(0);
  expect(r.json.days.every((d: any) => DAYS.includes(d.date) && d.items.length > 0)).toBe(true);
});
