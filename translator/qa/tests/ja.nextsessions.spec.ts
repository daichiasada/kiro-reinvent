import { expect, type Page, type Route, test } from '@playwright/test';
import { checkLayout, goTab, shot } from './helpers';

// US197-US204 (Issue #28): 基調講演の字幕から、次に行くセッションを探す。
// A keynote-like captions run is seeded into the operation log (retranslate-oplog) at the time of the Data & AI Keynote
// (KEY003, 12/2 08:30 Las Vegas). The page clock is set to 12/2 10:05 so the next sessions are still ahead.
// Bedrock is answered by page.route in every test except US203, which makes one real call.

const KEY_AT = Date.parse('2026-12-02T08:35:00-08:00');
const KEY_END = Date.parse('2026-12-02T09:55:00-08:00');
const NOW = Date.parse('2026-12-02T10:05:00-08:00');
const CONVERSE = /bedrock-runtime\.[a-z0-9-]+\.amazonaws\.com\/model\/.+\/converse$/;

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

async function seed(page: Page, o: { lines?: string[]; at?: number; end?: number; plans?: { eventId: string; status: string }[] } = {}) {
  await page.clock.setSystemTime(NOW);
  await page.goto('/');
  await goTab(page, 'subs');
  await page.evaluate(async ({ lines, at, end, plans }) => {
    const open = (name: string) => new Promise<IDBDatabase>((res, rej) => { const q = indexedDB.open(name); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    const put = (db: IDBDatabase, store: string, rows: unknown[]) => new Promise<void>((res, rej) => {
      const tx = db.transaction(store, 'readwrite');
      rows.forEach((r) => tx.objectStore(store).put(r));
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
    // Same schema as web/src/lib/oplog/db.ts (version 1), created here when the app has not opened it yet.
    const op = await new Promise<IDBDatabase>((res, rej) => {
      const q = indexedDB.open('retranslate-oplog', 1);
      q.onupgradeneeded = () => {
        if (!q.result.objectStoreNames.contains('ops')) q.result.createObjectStore('ops', { keyPath: 'id' }).createIndex('at', 'at');
        if (!q.result.objectStoreNames.contains('texts')) q.result.createObjectStore('texts', { keyPath: 'id' });
      };
      q.onsuccess = () => res(q.result);
      q.onerror = () => rej(q.error);
    });
    const ls = lines.map((en, i) => ({ at: at + i * 60_000, en, ja: `日本語訳 ${i + 1}` }));
    await put(op, 'ops', [{ id: 'qa-key', kind: 'captions', at, end, updatedAt: end, done: true, v: 1, data: { lines: ls.length, ar: false, textSaved: ls.length > 0, stability: 'high', photoIds: [] } }]);
    if (ls.length) await put(op, 'texts', [{ id: 'qa-key', at, lines: ls, bytes: 1000 }]);
    op.close();
    if (plans.length) {
      const main = await open('retranslate');
      await put(main, 'plans', plans);
      main.close();
    }
  }, { lines: o.lines ?? KEYNOTE_EN, at: o.at ?? KEY_AT, end: o.end ?? KEY_END, plans: o.plans ?? [] });
  await page.reload();
  await goTab(page, 'subs');
}

/** Answers Converse with the first `n` candidates of the prompt (ids c0..), quoting caption lines. Records the request bodies. */
function fakeBedrock(page: Page, n = 3) {
  const bodies: string[] = [];
  void page.route(CONVERSE, async (route: Route) => {
    const body = route.request().postData() ?? '';
    bodies.push(body);
    const prompt: string = JSON.parse(body).messages[0].content[0].text;
    const ids = [...prompt.matchAll(/^c(\d+) \|/gm)].map((m) => `c${m[1]}`).slice(0, n);
    const quotes = ['AgentCore Identity now supports OAuth delegation for any SaaS tool', 'introducing AgentCore Evaluations', 'Amazon S3 Vectors is now generally available'];
    const input = {
      topics: ['エージェントの安全な実行', 'S3 Vectors の一般提供'],
      picks: [...ids.map((id, i) => ({ id, reason: `キーノートで話題 ${i + 1} が語られたため`, quote: quotes[i % quotes.length] })), { id: 'c999', reason: '存在しない候補', quote: '' }],
    };
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ output: { message: { role: 'assistant', content: [{ toolUse: { toolUseId: 't1', name: 'next_sessions', input } }] } }, stopReason: 'tool_use', usage: { inputTokens: 3000, outputTokens: 400, totalTokens: 3400 }, metrics: { latencyMs: 1 } }),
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

test('US197 過去の字幕から「次のセッションを探す」で、字幕に結び付いた理由つきのおすすめが出る', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await seed(page);
  const bodies = fakeBedrock(page);
  await openRun(page);
  await expect(page.getByTestId('cap-hist-next')).toBeVisible();
  await page.getByTestId('cap-hist-next').click();
  await expect(page.getByTestId('next-view')).toBeVisible();
  await expect(page.getByTestId('next-keynote')).toContainText('Data & AI Keynote');
  const cards = page.getByTestId('next-card');
  await expect(cards).toHaveCount(3); // c999 (not a candidate) is dropped
  await expect(page.getByTestId('next-topics')).toContainText('S3 Vectors');
  await expect(cards.first().getByTestId('next-reason')).toContainText('キーノートで');
  await expect(cards.first().getByTestId('next-evidence')).toContainText('AgentCore Identity now supports OAuth delegation');
  for (const c of await cards.all()) expect(Date.parse(`${await c.getAttribute('data-event-id')}`.split('@')[1] + ':00-08:00')).toBeGreaterThanOrEqual(KEY_END);
  // Only the caption excerpt and the candidates leave the device: one call, bounded.
  expect(bodies).toHaveLength(1);
  const sent = JSON.parse(bodies[0]);
  const text: string = sent.messages[0].content[0].text;
  expect(text).toContain('AgentCore Identity');
  expect(text).not.toContain('日本語訳'); // the Japanese translation is not sent
  expect(text.length).toBeLessThan(30_000);
  expect(sent.inferenceConfig.maxTokens).toBeLessThanOrEqual(1500);
  await shot(page, '197-next-sessions');
  await checkLayout(page, 'next-sessions-360');
  // Back keeps the captions as they were.
  await page.getByTestId('next-back').click();
  await expect(page.getByTestId('cap-hist-line')).toHaveCount(KEYNOTE_EN.length);
});

test('US198 「参加予定に追加」でイベントの予定に入り、取り消せる。同じ字幕を開き直しても AI は呼び直さない', async ({ page }) => {
  await seed(page);
  const bodies = fakeBedrock(page);
  await openRun(page);
  await page.getByTestId('cap-hist-next').click();
  const first = page.getByTestId('next-card').first();
  await expect(first).toHaveAttribute('data-planned', 'no');
  const id = (await first.getAttribute('data-event-id'))!;
  await first.getByTestId('next-add').click();
  await expect(first).toHaveAttribute('data-planned', 'yes');
  await expect(page.getByTestId('next-open-events')).toContainText('1 件追加');
  const stored = () => page.evaluate((eid) => new Promise<string | null>((res) => {
    const q = indexedDB.open('retranslate');
    q.onsuccess = () => { const g = q.result.transaction('plans').objectStore('plans').get(eid); g.onsuccess = () => { res(g.result?.status ?? null); q.result.close(); }; };
  }), id);
  await expect.poll(stored).toBe('planned');
  // Undo, then add again
  await first.getByTestId('next-undo').click();
  await expect.poll(stored).toBe(null);
  await first.getByTestId('next-add').click();
  await expect.poll(stored).toBe('planned');
  // Back and forth: cached for this page load.
  await page.getByTestId('next-back').click();
  await page.getByTestId('cap-hist-next').click();
  await expect(page.getByTestId('next-card')).toHaveCount(3);
  expect(bodies).toHaveLength(1);
  // The events tab shows it as planned on its day.
  await page.getByTestId('next-open-events').click();
  await expect(page.getByTestId('ev-only-mine')).toBeVisible();
  const day = id.split('@')[1].slice(5, 10).replace('-', '/').replace(/(^|\/)0/g, '$1');
  await page.getByRole('tab', { name: new RegExp(day) }).click();
  await page.getByTestId('ev-only-mine').click();
  await expect(page.locator('[data-testid="event-card"][data-status="planned"]')).toHaveCount(1);
  await shot(page, '198-next-planned-in-events');
});

test('US199 もう参加予定のセッションは候補にせず、「もう予定に入っている」と示す', async ({ page }) => {
  await seed(page);
  const bodies = fakeBedrock(page);
  await openRun(page);
  await page.getByTestId('cap-hist-next').click();
  const firstId = (await page.getByTestId('next-card').first().getAttribute('data-event-id'))!;
  expect(bodies).toHaveLength(1);
  // Plan that session from elsewhere (as if added in the events tab) and open the screen again in a new page load.
  await page.evaluate((eid) => new Promise<void>((res) => {
    const q = indexedDB.open('retranslate');
    q.onsuccess = () => { const tx = q.result.transaction('plans', 'readwrite'); tx.objectStore('plans').put({ eventId: eid, status: 'planned' }); tx.oncomplete = () => { q.result.close(); res(); }; };
  }), firstId);
  await page.reload();
  await goTab(page, 'subs');
  const bodies2 = fakeBedrock(page);
  await openRun(page);
  await page.getByTestId('cap-hist-next').click();
  await expect(page.getByTestId('next-card')).toHaveCount(3);
  await expect(page.locator(`[data-testid="next-card"][data-event-id="${firstId}"]`)).toHaveCount(0);
  await expect(page.getByTestId('next-planned')).toBeVisible();
  await expect(page.getByTestId('next-planned-item').first()).toContainText('参加予定');
  // The planned session was not sent as a candidate.
  const prompt: string = JSON.parse(bodies2[0]).messages[0].content[0].text;
  expect(prompt).not.toContain(firstId.split('@')[0] + ' ');
  await shot(page, '199-next-already-planned');
});

test('US200 AI に届かないときは、字幕も予定も変えずに案内を出し、端末内の候補を示す。もう一度で回復する', async ({ page }) => {
  await seed(page);
  let block = true;
  const bodies = fakeBedrock(page);
  await page.route(CONVERSE, async (route) => (block ? route.abort('failed') : route.fallback()));
  await openRun(page);
  await page.getByTestId('cap-hist-next').click();
  await expect(page.getByTestId('next-failed')).toContainText('AI を使えませんでした');
  await expect(page.getByTestId('next-failed')).toContainText('字幕と予定は変わっていません');
  const cards = page.getByTestId('next-card');
  await expect.poll(() => cards.count()).toBeGreaterThan(0);
  for (const c of await cards.all()) await expect(c).toHaveAttribute('data-source', 'rule');
  await expect(cards.first().getByTestId('next-reason')).toContainText('字幕の');
  await shot(page, '200-next-failed');
  block = false;
  await page.getByTestId('next-retry').click();
  await expect(page.getByTestId('next-failed')).toHaveCount(0);
  await expect(page.getByTestId('next-card').first()).toHaveAttribute('data-source', 'ai');
  expect(bodies).toHaveLength(1);
  await page.getByTestId('next-back').click();
  await expect(page.getByTestId('cap-hist-line')).toHaveCount(KEYNOTE_EN.length);
  const plans = await page.evaluate(() => new Promise<number>((res) => { const q = indexedDB.open('retranslate'); q.onsuccess = () => { const c = q.result.transaction('plans').objectStore('plans').count(); c.onsuccess = () => { res(c.result); q.result.close(); }; }; }));
  expect(plans).toBe(0);
});

test('US201 字幕が短いときは AI を呼ばずに理由を示す', async ({ page }) => {
  await seed(page, { lines: ['Thank you so much.', 'Okay.'] });
  const bodies = fakeBedrock(page);
  await openRun(page);
  await page.getByTestId('cap-hist-next').click();
  await expect(page.getByTestId('next-short')).toContainText('短い');
  await expect(page.getByTestId('next-card')).toHaveCount(0);
  expect(bodies).toHaveLength(0);
});

test('US203 本物の Bedrock で、エージェントと Bedrock の基調講演から関係するセッションが選ばれる (1 回だけ呼ぶ)', async ({ page }) => {
  // A real call (billed, about 3,500 tokens). The page clock is at the keynote day as in the other tests.
  await seed(page);
  await openRun(page);
  await page.getByTestId('cap-hist-next').click();
  const cards = page.getByTestId('next-card');
  await expect(cards.first()).toBeVisible({ timeout: 60_000 });
  await expect(cards.first()).toHaveAttribute('data-source', 'ai');
  const rows = await cards.evaluateAll((cs) => cs.map((c) => `${c.getAttribute('data-code')} | ${c.querySelector('h4')?.textContent} | ${c.querySelector('[data-testid="next-reason"]')?.textContent} | ${c.querySelector('[data-testid="next-evidence"]')?.textContent ?? ''}`));
  console.log(`[next-real] topics: ${await page.getByTestId('next-topics').textContent()}\n${rows.join('\n')}`);
  const related = rows.filter((r) => /agent|bedrock|nova|kiro|mcp|vector|strands|identity|evaluat/i.test(r.split(' | ')[1]));
  expect(related.length).toBeGreaterThanOrEqual(Math.ceil(rows.length * 0.6));
  await shot(page, '203-next-real-bedrock');
});

test('US204 タイムラインに「次のセッションを提案」が残る', async ({ page }) => {
  await seed(page);
  fakeBedrock(page);
  await openRun(page);
  await page.getByTestId('cap-hist-next').click();
  await expect(page.getByTestId('next-card')).toHaveCount(3);
  await page.keyboard.press('Escape');
  await goTab(page, 'timeline');
  await page.getByRole('tab', { name: /12\/2/ }).click().catch(() => undefined);
  const item = page.getByText('Data & AI Keynote の次のセッションを提案');
  await expect(item.first()).toBeVisible();
  await item.first().click();
  await expect(page.getByTestId('tl-op-next')).toContainText('表示');
  await expect(page.getByTestId('tl-op-next')).toContainText('3 件');
  await shot(page, '204-next-timeline');
});
