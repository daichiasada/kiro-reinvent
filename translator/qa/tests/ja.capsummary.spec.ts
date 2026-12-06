import { expect, type Page, type Route, test } from '@playwright/test';
import { checkLayout, goTab, shot } from './helpers';

// US206-US211 (Issue #30): 字幕の要約. A captions run is seeded into the operation log (retranslate-oplog); the summary
// button is only ever pressed by the test. Bedrock is answered by page.route except in US211, which makes one real call.
const CONVERSE = /bedrock-runtime\.[a-z0-9-]+\.amazonaws\.com\/model\/.+\/converse$/;
const AT = Date.parse('2026-12-02T08:35:00-08:00');

export const KEYNOTE_EN = [
  'Good morning and welcome to re:Invent. Today I want to talk about how agents are changing how every company builds software.',
  'Last year we launched Amazon Bedrock AgentCore, and today thousands of customers run agents in production on it.',
  'Today we are announcing AgentCore Policy, so you can control exactly which tools an agent can call, with natural language rules.',
  'We are also introducing AgentCore Evaluations, so you can measure agent quality continuously before and after you deploy.',
  'Security is job zero. Identity for agents matters, and AgentCore Identity now supports OAuth delegation for any SaaS tool.',
  'Developers love Kiro, our agentic IDE. Kiro now has autonomous agents that work for hours on a backlog of tasks.',
  'The Model Context Protocol, MCP, is now everywhere. Every AWS service will have an MCP server.',
  'Amazon Nova 2 models are available today in Amazon Bedrock, with Nova 2 Lite and Nova 2 Pro, faster and cheaper.',
  'For data, Amazon S3 Vectors is now generally available, storing billions of vectors at 90 percent lower cost.',
  'Agents need memory and retrieval. Bedrock Knowledge Bases now work with S3 Vectors and Aurora.',
];

async function seed(page: Page, lines: string[] = KEYNOTE_EN) {
  await page.goto('/');
  await goTab(page, 'subs');
  await page.evaluate(async ({ lines, at }) => {
    const op = await new Promise<IDBDatabase>((res, rej) => {
      const q = indexedDB.open('retranslate-oplog', 1);
      q.onupgradeneeded = () => {
        if (!q.result.objectStoreNames.contains('ops')) q.result.createObjectStore('ops', { keyPath: 'id' }).createIndex('at', 'at');
        if (!q.result.objectStoreNames.contains('texts')) q.result.createObjectStore('texts', { keyPath: 'id' });
      };
      q.onsuccess = () => res(q.result);
      q.onerror = () => rej(q.error);
    });
    const put = (store: string, rows: unknown[]) => new Promise<void>((res, rej) => {
      const tx = op.transaction(store, 'readwrite');
      rows.forEach((r) => tx.objectStore(store).put(r));
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
    const ls = lines.map((en, i) => ({ at: at + i * 1000, en, ja: `日本語訳 ${i + 1}` }));
    const end = at + 80 * 60_000;
    await put('ops', [{ id: 'qa-sum', kind: 'captions', at, end, updatedAt: end, done: true, v: 1, data: { lines: ls.length, ar: false, textSaved: true, stability: 'high', photoIds: [] } }]);
    await put('texts', [{ id: 'qa-sum', at, lines: ls, bytes: 1000 }]);
    op.close();
  }, { lines, at: AT });
  await page.reload();
  await goTab(page, 'subs');
}

const GOOD = {
  overview: 'エージェント開発を中心に、AgentCore の新機能や Nova 2、S3 Vectors の一般提供が紹介された基調講演です。',
  points: ['AgentCore Policy でエージェントが呼べるツールを制御', 'AgentCore Evaluations で品質を継続的に測定', 'S3 Vectors が一般提供'],
  announcements: ['AgentCore Policy', 'AgentCore Evaluations', 'Amazon S3 Vectors'],
};

/** Answers Converse with the summary tool. Records request bodies. `input` can be changed between calls. */
function fakeSummary(page: Page, state: { input: unknown } = { input: GOOD }) {
  const bodies: string[] = [];
  void page.route(CONVERSE, async (route: Route) => {
    bodies.push(route.request().postData() ?? '');
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ output: { message: { role: 'assistant', content: [{ toolUse: { toolUseId: 't1', name: 'caption_summary', input: state.input } }] } }, stopReason: 'tool_use', usage: { inputTokens: 3000, outputTokens: 300, totalTokens: 3300 }, metrics: { latencyMs: 1 } }),
    });
  });
  return bodies;
}

async function openRun(page: Page) {
  await page.getByTestId('cap-past').click();
  await expect(page.getByTestId('cap-hist-run')).toHaveCount(1);
  await page.getByTestId('cap-hist-run').click();
  await expect(page.getByTestId('cap-hist-detail')).toBeVisible();
}
const storedSummary = (page: Page) => page.evaluate(() => new Promise<{ overview: string } | null>((res) => {
  const q = indexedDB.open('retranslate-oplog');
  q.onsuccess = () => { const g = q.result.transaction('texts').objectStore('texts').get('qa-sum'); g.onsuccess = () => { res(g.result?.summary ?? null); q.result.close(); }; };
}));

test('US206 過去の字幕で「要約する」を押すまで AI は呼ばれず、押すと日本語の要約が出て、閉じて開き直しても残る', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await seed(page);
  const bodies = fakeSummary(page);
  await openRun(page);
  await expect(page.getByTestId('sum-start')).toBeVisible();
  await expect(page.getByTestId('sum-disclosure')).toContainText('長い講演は主な部分から要約します');
  await page.waitForTimeout(500);
  expect(bodies).toHaveLength(0); // nothing runs by itself
  await page.getByTestId('sum-start').click();
  await expect(page.getByTestId('sum-overview')).toContainText('AgentCore');
  await expect(page.getByTestId('sum-point')).toHaveCount(3);
  await expect(page.getByTestId('sum-note')).toHaveCount(3);
  expect(bodies).toHaveLength(1);
  const sent = JSON.parse(bodies[0]);
  const text: string = sent.messages[0].content[0].text;
  expect(text).toContain('AgentCore Identity');
  expect(text).not.toContain('日本語訳'); // the Japanese translation is not sent
  expect(sent.inferenceConfig.maxTokens).toBe(900);
  await expect.poll(() => storedSummary(page)).toMatchObject({ overview: GOOD.overview });
  await shot(page, '206-summary-detail');
  await checkLayout(page, 'summary-detail-360');
  // Copy
  await page.getByTestId('sum-copy').click();
  await expect(page.getByTestId('sum-copy')).toContainText('コピー済');
  const clip = await page.evaluate(() => navigator.clipboard.readText());
  expect(clip).toContain(GOOD.overview);
  expect(clip).toContain('・S3 Vectors が一般提供');
  // The run's lines were not changed by the summary (still all there, and saved after the 30 s heartbeat logic is not involved).
  await expect(page.getByTestId('cap-hist-line')).toHaveCount(KEYNOTE_EN.length);
  // Reload: the saved summary is at the top of the detail, with no new call.
  await page.reload();
  await goTab(page, 'subs');
  await openRun(page);
  await expect(page.getByTestId('sum-overview')).toContainText('AgentCore');
  await expect(page.getByTestId('sum-again')).toBeVisible();
  expect(bodies).toHaveLength(1);
});

test('US207 AI に届かないときは日本語の案内を出し、前の要約を残す。もう一度で置き換わる', async ({ page }) => {
  await seed(page);
  const state = { input: GOOD as unknown };
  const bodies = fakeSummary(page, state);
  await openRun(page);
  await page.getByTestId('sum-start').click();
  await expect(page.getByTestId('sum-overview')).toContainText('AgentCore');
  // Blocked: the previous summary stays on screen and in storage.
  let block = true;
  await page.route(CONVERSE, (route) => (block ? route.abort('failed') : route.fallback()));
  await page.getByTestId('sum-again').click();
  await expect(page.getByTestId('sum-error')).toContainText('AI を使えませんでした');
  await expect(page.getByTestId('sum-error')).toContainText('前の要約はそのまま残しています');
  await expect(page.getByTestId('sum-overview')).toContainText('AgentCore');
  expect((await storedSummary(page))?.overview).toBe(GOOD.overview);
  await shot(page, '207-summary-failed');
  // Recovers: the new summary replaces the old one only now.
  block = false;
  state.input = { overview: '二回目の要約です。', points: ['新しい要点'], announcements: [] };
  await page.getByTestId('sum-again').click();
  await expect(page.getByTestId('sum-overview')).toHaveText('二回目の要約です。');
  await expect(page.getByTestId('sum-error')).toHaveCount(0);
  await expect(page.getByTestId('sum-note')).toHaveCount(0);
  await expect.poll(async () => (await storedSummary(page))?.overview).toBe('二回目の要約です。');
  expect(bodies).toHaveLength(2);
});

test('US208 字幕が短いときは AI を呼ばずに理由を示す', async ({ page }) => {
  await seed(page, ['Thank you so much for coming.', 'Okay, here we go, then.']);
  const bodies = fakeSummary(page);
  await openRun(page);
  await page.getByTestId('sum-start').click();
  await expect(page.getByTestId('sum-short')).toContainText('短い');
  expect(bodies).toHaveLength(0);
});

test('US213 実行中は「要約する」を重ねて押せず、キャンセルで止められ、何も保存されない', async ({ page }) => {
  await seed(page);
  let release: () => void = () => undefined;
  const gate = new Promise<void>((r) => { release = r; });
  let calls = 0;
  await page.route(CONVERSE, async (route) => { calls++; await gate; await route.abort('failed'); });
  await openRun(page);
  await page.getByTestId('sum-start').click();
  await expect(page.getByTestId('sum-busy')).toBeVisible();
  await expect(page.getByTestId('sum-start')).toHaveCount(0); // no second request while one is running
  await expect.poll(() => calls).toBe(1);
  await checkLayout(page, 'summary-busy');
  await page.getByTestId('sum-cancel').click();
  await expect(page.getByTestId('sum-start')).toBeVisible();
  await expect(page.getByTestId('sum-error')).toHaveCount(0);
  release();
  await page.waitForTimeout(300);
  expect(calls).toBe(1);
  expect(await storedSummary(page)).toBeNull();
});

test('US209 AI の答えに HTML が混じっていても、文字としてそのまま表示され、実行されない', async ({ page }) => {
  await seed(page);
  fakeSummary(page, { input: { overview: '<img src=x onerror="window.__xss=1"> <b>太字</b> の要約', points: ['<script>window.__xss=2</script>'], announcements: [] } });
  await openRun(page);
  await page.getByTestId('sum-start').click();
  await expect(page.getByTestId('sum-overview')).toContainText('<img src=x');
  await expect(page.getByTestId('sum-body').locator('img, b, script')).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();
});

test('US210 長い講演 (8 万字以上) でも 1 回の呼び出しで、送る英語は 1 万字以内。要約はタイムラインの字幕の詳細にも出る', async ({ page }) => {
  const long = Array.from({ length: 900 }, (_, i) => `Segment ${i}: ${KEYNOTE_EN[i % KEYNOTE_EN.length]} Part ${i} of the keynote continues with more detail about customers.`);
  expect(long.join(' ').length).toBeGreaterThan(80_000);
  await seed(page, long);
  const bodies = fakeSummary(page);
  await openRun(page);
  await page.getByTestId('sum-start').click();
  await expect(page.getByTestId('sum-overview')).toBeVisible();
  expect(bodies).toHaveLength(1);
  const text: string = JSON.parse(bodies[0]).messages[0].content[0].text;
  expect(text.length).toBeLessThan(11_500);
  await expect(page.getByTestId('sum-meta')).toContainText('一部の行から作っています');
  await expect.poll(() => storedSummary(page)).not.toBeNull();
  // Timeline: the captions item shows the summary.
  await page.keyboard.press('Escape');
  await goTab(page, 'timeline');
  await page.getByRole('tab', { name: /12\/2/ }).click().catch(() => undefined);
  const item = page.getByText(/字幕で聞いた/).first();
  await expect(item).toBeVisible();
  await item.click();
  await expect(page.getByTestId('tl-op-summary')).toContainText('AgentCore');
  await shot(page, '210-summary-timeline');
});

test('US211 本物の Bedrock で、基調講演の字幕から忠実で短い日本語の要約が作られる (1 回だけ呼ぶ)', async ({ page }) => {
  // A real call (billed, about 3,000 input tokens).
  await seed(page);
  await openRun(page);
  await page.getByTestId('sum-start').click();
  await expect(page.getByTestId('sum-overview')).toBeVisible({ timeout: 60_000 });
  const overview = (await page.getByTestId('sum-overview').textContent()) ?? '';
  const points = await page.getByTestId('sum-point').allTextContents();
  const notes = await page.getByTestId('sum-note').allTextContents();
  console.log(`[summary-real]\n${overview}\n${points.join('\n')}\nNOTES: ${notes.join(' / ')}`);
  expect(overview).toMatch(/[ぁ-んァ-ン一-龥]/);
  expect(overview).toMatch(/AgentCore|エージェント/);
  expect(points.length).toBeGreaterThan(0);
  expect(points.length).toBeLessThanOrEqual(7);
  await shot(page, '211-summary-real-bedrock');
});
