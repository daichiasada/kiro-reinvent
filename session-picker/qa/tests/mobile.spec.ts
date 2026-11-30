import { chatReply, mockChat, openForm } from './ui';
import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { assertLayout } from './layoutAssert';

// Phone UI (touch, narrow). No model calls: /api/recommend and /api/chat are answered by page.route.
// Screenshots go to test-results/mobile/. Run with LOCAL_PREVIEW=1 (web built) or against the live site.
const OUT = 'test-results/mobile';
mkdirSync(OUT, { recursive: true });
const PHONES: [string, number, number][] = [['412x915', 412, 915], ['360x740', 360, 740]];

function fixture() {
  const dates = ['2026-11-30', '2026-12-01'];
  const item = (d: string, i: number, k: number) => ({
    id: `e${d}-${i}-${k}`, code: `SEC${301 + i}`, title: `Deep dive into designing least privilege IAM boundaries for multi account organizations ${k}`,
    titleJa: `マルチアカウント組織のための最小権限 IAM 境界の設計を深掘りする ${k}`, start: `${d}T${String(8 + i).padStart(2, '0')}:00:00-08:00`, end: `${d}T${String(8 + i).padStart(2, '0')}:50:00-08:00`,
    room: 'Venetian / Level 3 / Titian 2203', venueId: 'venetian', track: 'SEC', level: 3, format: 'ブレイクアウト',
    reason: '入力された IAM 設計の関心に合い、中級者向けで英語の質問時間も取られています。', source: 'ai' as const,
  });
  return {
    ok: true, mode: 'ai', fallbackReason: null, congested: false, cached: false, summary: '条件に合うセッションを、時間と会場の移動を考慮して選びました。', dropped: 0, inputHash: '0123456789abcdef',
    days: dates.map((d) => ({ date: d, items: Array.from({ length: 4 }, (_, i) => ({ ...item(d, i, 1), alt: item(d, i, 2) })) })),
  };
}
const mockRec = (page: Page) => page.route('**/api/recommend', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(fixture()) }));

/** Buttons, form controls and summaries a thumb has to hit must be at least 44px tall (links inside running text are exempt). */
async function smallTargets(page: Page) {
  return page.evaluate(() =>
    [...document.querySelectorAll('button, input:not([type=hidden]), select, textarea, summary, [role=button], [role=checkbox], [role=radio], [role=switch]')]
      .filter((e) => { const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && !(e as HTMLElement).hidden; })
      // A field draws one 48px box around its inner button / input; that box is what a thumb hits.
      .map((e) => ({ e, box: e.closest('.astryx-selector, .astryx-text-area, .astryx-text-input, .astryx-slider') ?? e }))
      .filter(({ box }) => box.getBoundingClientRect().height < 43.5)
      .map(({ e, box }) => `${e.tagName.toLowerCase()} "${(e.textContent || e.getAttribute('aria-label') || '').trim().slice(0, 16)}" ${Math.round(box.getBoundingClientRect().width)}x${Math.round(box.getBoundingClientRect().height)}`),
  );
}
// The slider thumb draws a 34px touch area around a 20px knob on purpose; everything else must be sound.
const isKnown = (p: string) => p.includes('astryx-slider-thumb') || (p.startsWith('spill-y') && p.includes('astryx-segmented-control'));
async function check(page: Page, tag: string, size: string, regions?: string[]) {
  await page.screenshot({ path: `${OUT}/${tag}-${size}.png` });
  expect((await assertLayout(page, regions)).filter((p) => !isKnown(p)), `${tag} layout`).toEqual([]);
  expect(await smallTargets(page), `${tag} touch targets`).toEqual([]);
}

for (const [size, w, h] of PHONES) {
  test.describe(`phone ${size}`, () => {
    test.use({ viewport: { width: w, height: h }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });

    test('first screen: the two main actions are visible without scrolling', async ({ page }) => {
      await page.goto('/');
      await expect(page.getByTestId('chat-toggle')).toBeVisible();
      await expect(page.getByTestId('form-toggle')).toBeInViewport();
      await check(page, 'top', size);
    });

    test('chat drawer: open, talk, recommend closes it, close', async ({ page }) => {
      await mockRec(page);
      await mockChat(page, () => ({ body: chatReply({ ready: true, quickReplies: [] }) }));
      await page.goto('/');
      await page.getByTestId('chat-toggle').click();
      await expect(page.getByTestId('chat-input')).toBeVisible();
      await check(page, 'chat', size, ['.chat-panel']);
      await page.getByTestId('chat-input').fill('IAM とセキュリティを知りたい');
      await page.getByTestId('chat-send').click();
      await expect(page.getByTestId('msg-assistant').last()).toContainText('ハンズオン');
      await check(page, 'chat-reply', size, ['.chat-panel']);
      await page.getByTestId('chat-recommend').click();
      // On a phone the answer must not stay hidden behind the drawer.
      await expect(page.getByTestId('results')).toBeInViewport();
      await check(page, 'chat-results', size);
    });

    test('form: all sections open', async ({ page }) => {
      await page.goto('/');
      await openForm(page);
      for (const t of await page.getByRole('button', { name: /詳細な条件|あなたについて/ }).all()) await t.click();
      await check(page, 'form', size);
    });

    test('results: readable cards', async ({ page }) => {
      await mockRec(page);
      await page.goto('/');
      await openForm(page);
      await page.getByTestId('submit').click();
      await expect(page.getByTestId('results')).toBeVisible();
      await page.getByTestId('results').scrollIntoViewIfNeeded();
      await check(page, 'results', size);
    });
  });
}
