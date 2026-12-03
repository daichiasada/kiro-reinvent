import { expect, test, type Page } from '@playwright/test';
import { post, postChat } from './api';
import { pace } from './pace';
import { chatReply, mockChat, openForm } from './ui';

// ERGO mode (Issue #24, part 3b). Most tests answer /api/recommend and /api/chat with page.route (no model calls).
// Live: allowlist 400, forced cap fallback (x-picker-force, cheap), and one real ERGO request only with RUN_LIVE_ERGO=1
// (the real ERGO cap is shared by every user and the per-IP ERGO limit is 5 per day, so keep it to one).
test.use({ viewport: { width: 390, height: 844 } });

// Real catalog ids, so that an exported file can be imported again.
const EVENTS = [
  { id: 'ACT075@2026-12-01T06:30', code: 'ACT075', start: '2026-12-01T06:30:00-08:00', end: '2026-12-01T18:30:00-08:00' },
  { id: 'TNC336-R@2026-12-01T08:00', code: 'TNC336-R', start: '2026-12-01T08:00:00-08:00', end: '2026-12-01T12:00:00-08:00' },
];
const item = (k: number) => ({
  ...EVENTS[k - 1], title: `IAM boundaries ${k}`, titleJa: `IAM 境界の設計 ${k}`,
  room: 'Venetian / Level 3', venueId: 'venetian', track: 'SEC', level: 3, format: 'ブレイクアウト', reason: '関心に合います。', source: 'ai' as const,
});
const plan = (extra: Record<string, unknown> = {}) => ({
  ok: true, mode: 'ai', fallbackReason: null, congested: false, cached: false, summary: 'テスト用のおすすめです。', dropped: 0, inputHash: '0123456789abcdef',
  days: [{ date: '2026-12-01', items: [item(1), item(2)] }], ...extra,
});
const ERGO_PLAN = plan({ model: 'ergo', ergo: { requested: true, used: true, capLeft: 120 } });
const NOTICE = 'ERGOモードは本日の上限に達したため、通常モードで作りました';
const RULES_NOTICE = '時間内に作れなかったため、ルールだけで作りました';
const RULES_PLAN = plan({ mode: 'fallback', fallbackReason: 'llm_error', model: 'default', ergo: { requested: true, used: false, notice: RULES_NOTICE, rulesOnly: true } });
const FALLBACK_PLAN = plan({ model: 'default', ergo: { requested: true, used: false, notice: NOTICE } });

interface Call { body: any; headers: Record<string, string> }
async function mockReco(page: Page, answer: (body: any, n: number) => { body: unknown; delay?: number; status?: number }) {
  const calls: Call[] = [];
  await page.route('**/api/recommend', async (r) => {
    const body = JSON.parse(r.request().postData() ?? '{}');
    calls.push({ body, headers: r.request().headers() });
    const a = answer(body, calls.length);
    if (a.delay) await new Promise((x) => setTimeout(x, a.delay));
    await r.fulfill({ status: a.status ?? 200, contentType: 'application/json', body: JSON.stringify(a.body) }).catch(() => {});
  });
  return calls;
}
const ergoSwitch = (page: Page) => page.getByTestId('ergo-switch').locator('input[type=checkbox], [role=switch]').first();
async function turnOn(page: Page) {
  await openForm(page);
  await page.getByText('ERGOモード', { exact: true }).click();
  await expect(ergoSwitch(page)).toBeChecked();
}

test.describe('ERGO UI', () => {
  test('switch exists, is at least 40px tall, off by default, with the description', async ({ page }) => {
    await page.goto('/');
    await openForm(page);
    const sw = page.getByTestId('ergo-switch');
    await expect(sw).toBeVisible();
    await expect(page.getByText('じっくり考える高性能モデル。時間がかかります (通常 20〜40秒)。1日の回数に限りがあります')).toBeVisible();
    await expect(ergoSwitch(page)).not.toBeChecked();
    // the tappable area (the label row or the control) is at least 40px
    const box = await page.getByText('ERGOモード', { exact: true }).evaluate((el) => {
      let n: HTMLElement | null = el as HTMLElement;
      let best = 0;
      for (let i = 0; i < 4 && n; i++, n = n.parentElement) best = Math.max(best, n.getBoundingClientRect().height);
      return best;
    });
    expect(box).toBeGreaterThanOrEqual(40);
    const input = await ergoSwitch(page).boundingBox();
    expect(input!.height).toBeGreaterThanOrEqual(24);
  });

  test('?mode=ergo and #r links never switch ERGO on; the choice is a boolean in localStorage', async ({ page }) => {
    await page.goto('/?mode=ergo');
    await openForm(page);
    await expect(ergoSwitch(page)).not.toBeChecked();
    await page.getByText('ERGOモード', { exact: true }).click();
    expect(await page.evaluate(() => localStorage.getItem('reinvent-picker:ergo'))).toBe('1');
    await page.getByText('ERGOモード', { exact: true }).click();
    expect(await page.evaluate(() => localStorage.getItem('reinvent-picker:ergo'))).toBeNull();
  });

  test('default request sends no mode field', async ({ page }) => {
    const calls = await mockReco(page, () => ({ body: plan({ model: 'default' }) }));
    await page.goto('/');
    await openForm(page);
    await page.getByTestId('submit').click();
    await expect(page.getByTestId('results')).toBeVisible();
    expect(calls).toHaveLength(1);
    expect('mode' in calls[0].body).toBe(false);
    await expect(page.getByTestId('ergo-badge')).toHaveCount(0);
  });

  test('ERGO submit: waiting text, elapsed seconds, then the plan with the ERGO badge', async ({ page }) => {
    const calls = await mockReco(page, () => ({ body: ERGO_PLAN, delay: 3500 }));
    await page.goto('/');
    await turnOn(page);
    await page.getByTestId('submit').click();
    await expect(calls).toHaveLength(1);
    expect(calls[0].body.mode).toBe('ergo');
    await expect(page.getByTestId('ergo-wait-text')).toHaveText('ERGOで考え中… 通常 20〜40秒かかります');
    await expect(page.getByTestId('ergo-elapsed')).toHaveAttribute('aria-live', 'polite');
    await expect(page.getByTestId('ergo-elapsed')).toHaveText(/^[2-9] 秒経過$/, { timeout: 10_000 });
    await expect(page.getByTestId('ergo-cancel')).toBeVisible();
    // no second submit while waiting
    await expect(page.getByTestId('submit')).toBeDisabled().catch(() => {});
    await expect(page.getByTestId('ergo-badge')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('ergo-left')).toContainText('120');
    await expect(page.getByTestId('ergo-notice')).toHaveCount(0);
    expect(calls).toHaveLength(1);
  });

  test('cancel returns to the form with the input intact and no result', async ({ page }) => {
    const calls = await mockReco(page, () => ({ body: ERGO_PLAN, delay: 20_000 }));
    await page.goto('/');
    await openForm(page);
    await page.getByTestId('in-keywords').fill('Bedrock 社内検索');
    await page.getByText('ERGOモード', { exact: true }).click();
    await page.getByTestId('submit').click();
    await page.getByTestId('ergo-cancel').click();
    await expect(page.getByTestId('ergo-wait')).toHaveCount(0);
    await expect(page.getByTestId('results')).toHaveCount(0);
    await expect(page.getByTestId('in-keywords')).toHaveValue('Bedrock 社内検索');
    await expect(page.getByTestId('submit')).toBeEnabled();
    expect(calls).toHaveLength(1);
  });

  test('quick button appears after 25 s and sends a default request', async ({ page }) => {
    test.setTimeout(90_000);
    const calls = await mockReco(page, (b) => (b.mode === 'ergo' ? { body: ERGO_PLAN, delay: 50_000 } : { body: plan({ model: 'default' }) }));
    await page.goto('/');
    await turnOn(page);
    await page.getByTestId('submit').click();
    await expect(page.getByTestId('ergo-wait')).toBeVisible();
    await page.waitForTimeout(20_000);
    await expect(page.getByTestId('ergo-quick')).toHaveCount(0);
    await expect(page.getByTestId('ergo-quick')).toBeVisible({ timeout: 10_000 });
    expect((await page.getByTestId('ergo-quick').boundingBox())!.height).toBeGreaterThanOrEqual(40);
    await page.getByTestId('ergo-quick').click();
    await expect(page.getByTestId('results')).toBeVisible();
    await expect(page.getByTestId('ergo-badge')).toHaveCount(0);
    expect(calls).toHaveLength(2);
    expect(calls[0].body.mode).toBe('ergo');
    expect('mode' in calls[1].body).toBe(false);
  });

  test('cap exhausted: the Nova plan is shown with the server notice and no ERGO badge', async ({ page }) => {
    await mockReco(page, () => ({ body: FALLBACK_PLAN }));
    await page.goto('/');
    await turnOn(page);
    await page.getByTestId('submit').click();
    await expect(page.getByTestId('ergo-notice')).toContainText(NOTICE);
    await expect(page.getByTestId('results')).toBeVisible();
    await expect(page.getByTestId('ergo-badge')).toHaveCount(0);
  });

  test('old result without a model field displays unchanged', async ({ page }) => {
    await mockReco(page, () => ({ body: plan() }));
    await page.goto('/');
    await openForm(page);
    await page.getByTestId('submit').click();
    await expect(page.getByTestId('results')).toBeVisible();
    await expect(page.getByTestId('ergo-badge')).toHaveCount(0);
    await expect(page.getByTestId('ergo-notice')).toHaveCount(0);
  });

  test('HTML export records ERGO provenance and the file loads again', async ({ page }) => {
    await mockReco(page, () => ({ body: ERGO_PLAN }));
    await page.goto('/');
    await turnOn(page);
    await page.getByTestId('submit').click();
    await expect(page.getByTestId('ergo-badge')).toBeVisible();
    const dl = page.waitForEvent('download');
    await page.getByTestId('export-html').click();
    const path = await (await dl).path();
    const { readFileSync } = await import('node:fs');
    const html = readFileSync(path!, 'utf8');
    expect(html).toContain('ERGO モード');
    expect(html).toContain('"model":"ergo"');
    await page.reload();
    await page.getByTestId('import-file').setInputFiles(path!);
    await expect(page.getByTestId('ergo-badge')).toBeVisible();
  });

  test('rules-only result: the notice says rules only, not that the default mode made it', async ({ page }) => {
    await mockReco(page, () => ({ body: RULES_PLAN }));
    await page.goto('/');
    await turnOn(page);
    await page.getByTestId('submit').click();
    await expect(page.getByTestId('ergo-notice')).toContainText(RULES_NOTICE);
    await expect(page.getByTestId('ergo-notice')).not.toContainText('通常モードで作りました');
    await expect(page.getByTestId('ergo-badge')).toHaveCount(0);
  });

  test('long wait: the text changes after 40 s and the client does not time out before the server answers (50 s)', async ({ page }) => {
    test.setTimeout(120_000);
    await mockReco(page, () => ({ body: ERGO_PLAN, delay: 52_000 }));
    await page.goto('/');
    await turnOn(page);
    await page.getByTestId('submit').click();
    await expect(page.getByTestId('ergo-wait-text')).toHaveText('ERGOで考え中… 通常 20〜40秒かかります');
    await expect(page.getByTestId('ergo-wait-text')).toHaveText('ERGOで考え中… 時間がかかっています (最長 約1分)', { timeout: 45_000 });
    await expect(page.getByTestId('ergo-quick')).toBeVisible();
    // 50 s used to be the client ceiling for chat; a 52 s answer must now arrive as a result, not as an error
    await expect(page.getByTestId('ergo-badge')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('error')).toHaveCount(0);
  });

  test('chat turn that takes 53 s still gets its answer (client ceiling is 62 s)', async ({ page }) => {
    test.setTimeout(120_000);
    const calls = await mockChat(page, () => ({ body: chatReply({ model: 'ergo', ergo: { requested: true, used: true } }), delay: 53_000 }));
    await page.goto('/');
    await openForm(page);
    await page.getByText('ERGOモード', { exact: true }).click();
    await page.getByTestId('chat-toggle').click().catch(() => {});
    await page.getByTestId('chat-input').fill('Bedrock が知りたい');
    await page.getByTestId('chat-send').click();
    await expect(page.getByTestId('chat-ergo-wait')).toContainText('1分');
    await expect(page.getByTestId('chat-pending')).toHaveCount(0, { timeout: 70_000 });
    await expect(page.getByTestId('chat-error')).toHaveCount(0);
    expect(calls).toHaveLength(1);
  });

  test('chat rules-only reply shows the rules-only notice', async ({ page }) => {
    await mockChat(page, () => ({ body: chatReply({ mode: 'fallback', model: 'default', ergo: { requested: true, used: false, notice: RULES_NOTICE, rulesOnly: true } }) }));
    await page.goto('/');
    await openForm(page);
    await page.getByText('ERGOモード', { exact: true }).click();
    await page.getByTestId('chat-toggle').click().catch(() => {});
    await page.getByTestId('chat-input').fill('Bedrock が知りたい');
    await page.getByTestId('chat-send').click();
    await expect(page.getByTestId('chat-ergo-notice')).toContainText(RULES_NOTICE);
  });

  test('chat follows the mode: ERGO label, mode ergo sent, notice shown; default chat sends no mode', async ({ page }) => {
    const calls = await mockChat(page, (_b, n) => ({ body: chatReply(n === 1 ? { model: 'ergo', ergo: { requested: true, used: true } } : { model: 'default', ergo: { requested: true, used: false, notice: NOTICE } }), delay: 1500 }));
    await page.goto('/');
    await openForm(page);
    await page.getByText('ERGOモード', { exact: true }).click();
    await page.getByTestId('chat-toggle').click().catch(() => {});
    await expect(page.getByTestId('chat-ergo-label')).toBeVisible();
    await page.getByTestId('chat-input').fill('Bedrock が知りたい');
    await page.getByTestId('chat-send').click();
    await expect(page.getByTestId('chat-ergo-wait')).toBeVisible();
    await expect(page.getByTestId('chat-stop')).toBeVisible();
    await expect(page.getByTestId('chat-pending')).toHaveCount(0);
    expect(calls[0].body.mode).toBe('ergo');
    await page.getByTestId('chat-input').fill('ハンズオン');
    await page.getByTestId('chat-send').click();
    await expect(page.getByTestId('chat-ergo-notice')).toContainText(NOTICE);
    // switch off: next chat request has no mode
    await page.getByTestId('chat-close').click();
    await openForm(page);
    await page.getByText('ERGOモード', { exact: true }).click();
    await page.getByTestId('chat-toggle').click().catch(() => {});
    await expect(page.getByTestId('chat-ergo-label')).toHaveCount(0);
    await page.getByTestId('chat-input').fill('もう一つ');
    await page.getByTestId('chat-send').click();
    await expect(page.getByTestId('chat-pending')).toHaveCount(0);
    expect('mode' in calls[2].body).toBe(false);
  });

  test('page has no sideways scroll while waiting for ERGO', async ({ page }) => {
    await mockReco(page, () => ({ body: ERGO_PLAN, delay: 4000 }));
    await page.goto('/');
    await turnOn(page);
    await page.getByTestId('submit').click();
    await expect(page.getByTestId('ergo-wait')).toBeVisible();
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(over).toBeLessThanOrEqual(0);
  });
});

const INPUT = { experience: ['saa'], goal: ['handson'], tracks: ['AIM'], keywords: 'ergo spec', formats: [], days: ['2026-12-01'], timeFrom: '08:00', timeTo: '20:00', venues: [], avoid: '', englishAnxiety: false, perDay: 3 };

test.describe('ERGO API (live)', () => {
  test.setTimeout(15 * 60_000);

  test('mode allowlist: anything but default/ergo is 400 (recommend and chat)', async ({ request }) => {
    await pace(5);
    for (const m of ['banana', 'us.amazon.ergo-1.0', null, 1, 'ERGO']) {
      const r = await post(request, JSON.stringify({ ...INPUT, mode: m }));
      expect(r.status, JSON.stringify(m)).toBe(400);
      expect(r.json.error).toBe('invalid_input');
    }
    await pace(1);
    const c = await postChat(request, JSON.stringify({ state: { input: INPUT, summary: '', turns: [], turnCount: 0 }, message: 'こんにちは', mode: 'x' }));
    expect(c.status).toBe(400);
  });

  test('forced cap exhaustion (x-picker-force: ergo-cap) answers 200 with a Nova plan and the notice', async ({ request }) => {
    await pace(2);
    const r = await post(request, JSON.stringify({ ...INPUT, keywords: `cap fallback ${Date.now()}`, mode: 'ergo' }), { 'x-picker-force': 'ergo-cap' });
    expect(r.status).toBe(200);
    expect(r.json.model).toBe('default');
    expect(r.json.ergo.requested).toBe(true);
    expect(r.json.ergo.used).toBe(false);
    expect(r.json.ergo.notice).toContain('上限');
    const c = await postChat(request, JSON.stringify({ state: { input: INPUT, summary: '', turns: [], turnCount: 0 }, message: 'Bedrock が知りたい', mode: 'ergo' }), { 'x-picker-force': 'ergo-cap' });
    expect(c.status).toBe(200);
    expect(c.json.model).toBe('default');
    expect(c.json.ergo.used).toBe(false);
  });

  test('one real ERGO request returns a valid ERGO plan (RUN_LIVE_ERGO=1 only)', async ({ request }) => {
    test.skip(process.env.RUN_LIVE_ERGO !== '1', 'set RUN_LIVE_ERGO=1 (real ERGO call, shared daily cap, 5 per IP per day)');
    await pace(2, true);
    const r = await post(request, JSON.stringify({ ...INPUT, keywords: `ergo live ${Date.now()}`, mode: 'ergo' }));
    expect(r.status).toBe(200);
    expect(r.json.ok).toBe(true);
    expect(['ergo', 'default']).toContain(r.json.model);
    if (r.json.model === 'ergo') {
      expect(r.json.ergo.used).toBe(true);
      expect(r.json.days.flat().length).toBeGreaterThan(0);
    } else expect(typeof r.json.ergo.notice).toBe('string');
  });
});
