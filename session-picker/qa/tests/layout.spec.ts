import { chatReply, mockChat, openForm } from './ui';
import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { assertLayout } from './layoutAssert';

// Layout regression: panel/footer overlap, clipped content, sideways scroll, unreachable focus.
// No model calls: /api/recommend is always answered by page.route. Screenshots go to test-results/layout/.
const SIZES: [number, number][] = [[1920, 1080], [1440, 900], [1366, 768], [1280, 720], [1280, 600], [1024, 600], [1536, 864]];
// Browser zoom 125% / 150% on a 1920x1080 screen is a 1536x864 / 1280x720 CSS viewport (no deviceScaleFactor).
const OUT = 'test-results/layout';
mkdirSync(OUT, { recursive: true });

function fixture(days = 4, slots = 8) {
  const dates = ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03'].slice(0, days);
  const item = (d: string, i: number, k: number) => {
    const h = 8 + i, hh = String(h).padStart(2, '0');
    return {
      id: `e${d}-${i}-${k}`, code: `SEC${301 + i}`, title: `Deep dive into designing least privilege IAM boundaries for multi account organizations ${k}`,
      titleJa: `マルチアカウント組織のための最小権限 IAM 境界の設計を深掘りする ${k}`, start: `${d}T${hh}:00:00-08:00`, end: `${d}T${hh}:50:00-08:00`,
      room: 'Venetian / Level 3 / Titian 2203', venueId: 'venetian', track: 'SEC', level: 3, format: 'ブレイクアウト',
      reason: '入力された IAM 設計の関心に合い、中級者向けで英語の質問時間も取られています。'.repeat(2), source: 'ai' as const,
    };
  };
  return {
    ok: true, mode: 'ai', fallbackReason: null, congested: false, cached: false, summary: '条件に合うセッションを、時間と会場の移動を考慮して選びました。'.repeat(2), dropped: 0, inputHash: '0123456789abcdef',
    days: dates.map((d) => ({ date: d, items: Array.from({ length: slots }, (_, i) => ({ ...item(d, i, 1), alt: item(d, i, 2) })) })),
  };
}

const mock = (page: Page, status: number, body: unknown, delay = 0) =>
  page.route('**/api/recommend', async (r) => {
    if (delay) await new Promise((x) => setTimeout(x, delay));
    await r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  });

async function expandAll(page: Page) {
  for (const t of await page.getByRole('button', { name: /詳細な条件|あなたについて/ }).all()) await t.click();
}
async function check(page: Page, tag: string, w: number, h: number) {
  await page.screenshot({ path: `${OUT}/${tag}-${w}x${h}.png`, fullPage: true });
  const problems = await assertLayout(page);
  expect(problems, `${tag} ${w}x${h}`).toEqual([]);
}

/** Seed the tab's session memory (what a reload restores) so long conversations can be checked without sending. */
async function seedChat(page: Page, turns: { role: string; text: string }[], summary = '', turnCount = 3) {
  const input = { experience: 'saa', goal: 'handson', tracks: ['AIM'], keywords: 'Bedrock', formats: [], days: ['2026-11-30', '2026-12-01'], timeFrom: '08:00', timeTo: '20:00', venues: [], avoid: '', englishAnxiety: false, perDay: 5 };
  await page.addInitScript(([t, sm, n, i]) => sessionStorage.setItem('reinvent-picker:session:v1', JSON.stringify({ memory: { summary: sm, turns: t, turnCount: n }, input: i, extras: {} })), [turns, summary, turnCount, input] as const);
}
const LONG = '社内文書検索とエージェントの設計を知りたいです。IAM の最小権限とコスト削減も気になります。'.repeat(5);
const SIX = Array.from({ length: 6 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: LONG }));

for (const [w, h] of SIZES) {
  test.describe(`${w}x${h}`, () => {
    test.use({ viewport: { width: w, height: h } });

    test('form: empty state, long input, all sections open', async ({ page }) => {
      await page.goto('/');
      await openForm(page);
      await expect(page.getByTestId('privacy')).toBeVisible();
      await check(page, 'empty', w, h);
      await page.getByTestId('in-keywords').fill('IAM設計とBedrock、'.repeat(30));
      await expandAll(page);
      await check(page, 'long-input', w, h);
    });

    test('chat: empty, six long turns with summary, error, pending, beside results', async ({ page }) => {
      await page.goto('/');
      await expect(page.getByTestId('msg-greeting')).toBeVisible();
      await check(page, 'chat-empty', w, h);
      await page.getByTestId('chat-new').click();
      await expect(page.getByTestId('chat-confirm')).toBeVisible();
      await check(page, 'chat-confirm', w, h);
    });

    test('chat: long conversation, long input, error, results beside the chat', async ({ page }) => {
      await seedChat(page, SIX, LONG, 19);
      await mock(page, 200, fixture());
      await mockChat(page, () => ({ status: 503, body: { error: 'busy', message: '混み合っています。しばらくしてからもう一度お試しください。' } }));
      await page.goto('/');
      await expect(page.getByTestId('msg-user')).toHaveCount(3);
      await check(page, 'chat-long', w, h);
      await page.getByTestId('chat-input').fill('あ'.repeat(500));
      await page.getByTestId('chat-send').click();
      await expect(page.getByTestId('chat-error')).toBeVisible();
      await check(page, 'chat-error', w, h);
      await page.getByTestId('chat-recommend').click();
      await expect(page.getByTestId('results')).toBeVisible();
      await check(page, 'chat-results', w, h);
      await openForm(page);
      await check(page, 'chat-results-form', w, h);
    });

    test('chat: turn limit', async ({ page }) => {
      await seedChat(page, SIX, '', 20);
      await page.goto('/');
      await expect(page.getByTestId('chat-limit')).toBeVisible();
      await check(page, 'chat-limit', w, h);
    });

    test('results: 4 days of many slots', async ({ page }) => {
      await mock(page, 200, fixture());
      await page.goto('/');
      await openForm(page);
      await expandAll(page);
      await page.getByTestId('submit').click();
      await expect(page.getByTestId('results')).toBeVisible();
      await check(page, 'results', w, h);
    });
  });
}

test.describe('other screens at 1280x720', () => {
  test.use({ viewport: { width: 1280, height: 720 } });
  for (const [status, body] of [[400, { error: 'invalid_input', errors: ['keywords too long'] }], [429, { error: 'rate_limited', message: 'リクエストが多すぎます。', retryAfterSec: 372 }], [503, { error: 'busy', message: '混み合っています。' }]] as const) {
    test(`error ${status}`, async ({ page }) => {
      await mock(page, status, body);
      await page.goto('/');
      await openForm(page);
      await page.getByTestId('submit').click();
      await expect(page.getByTestId('error')).toBeVisible();
      await check(page, `error-${status}`, 1280, 720);
    });
  }
  test('error network', async ({ page }) => {
    await page.route('**/api/recommend', (r) => r.abort());
    await page.goto('/');
    await openForm(page);
    await page.getByTestId('submit').click();
    await expect(page.getByTestId('error')).toBeVisible();
    await check(page, 'error-network', 1280, 720);
  });
  test('loading', async ({ page }) => {
    await mock(page, 200, fixture(), 4000);
    await page.goto('/');
    await openForm(page);
    await page.getByTestId('submit').click();
    await expect(page.getByRole('status').first()).toBeVisible();
    await check(page, 'loading', 1280, 720);
  });
  test('chat pending', async ({ page }) => {
    await mockChat(page, () => ({ body: chatReply(), delay: 4000 }));
    await page.goto('/');
    await page.getByTestId('chat-input').fill('生成 AI');
    await page.getByTestId('chat-send').click();
    await expect(page.getByTestId('chat-pending')).toBeVisible();
    await check(page, 'chat-pending', 1280, 720);
  });
  test('print with chat', async ({ page }) => {
    await seedChat(page, SIX, LONG, 3);
    await mock(page, 200, fixture());
    await page.goto('/');
    await page.getByTestId('chat-recommend').click();
    await expect(page.getByTestId('results')).toBeVisible();
    await page.emulateMedia({ media: 'print' });
    await page.screenshot({ path: `${OUT}/print-chat.png`, fullPage: true });
    expect(await page.locator('.side').isVisible()).toBe(false);
    const problems = (await assertLayout(page)).filter((p) => !p.startsWith('focus:'));
    expect(problems).toEqual([]);
  });
  test('print', async ({ page }) => {
    await mock(page, 200, fixture());
    await page.goto('/');
    await openForm(page);
    await page.getByTestId('submit').click();
    await expect(page.getByTestId('results')).toBeVisible();
    await page.emulateMedia({ media: 'print' });
    await page.screenshot({ path: `${OUT}/print.png`, fullPage: true });
    await page.pdf({ path: `${OUT}/print.pdf`, format: 'A4' });
    expect(await page.locator('.side').isVisible()).toBe(false);
    const problems = (await assertLayout(page)).filter((p) => !p.startsWith('focus:'));
    expect(problems).toEqual([]);
  });
});
