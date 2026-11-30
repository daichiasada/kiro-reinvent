import { expect, type Page, test } from '@playwright/test';
import { checkLayout, goTab, shot, storeCount } from './helpers';

// Depends on the production ask Lambda, the AWS Knowledge MCP Server, the KB and Bedrock;
// one retry absorbs a model phrasing change or a cold start.
test.describe.configure({ retries: 1 });

const SOURCE_URL = /^https:\/\/(docs\.aws\.amazon\.com|aws\.amazon\.com)\//;
const turn = (page: Page, i: number) => page.locator('.ask-turn').nth(i);
/** The verified answer is in place once the 根拠 status (or 分かりません) is shown and nothing is loading. */
async function waitAnswer(page: Page, i: number) {
  const t = turn(page, i);
  await expect(t.locator('.ask-text:not(.ask-draft)')).toBeVisible({ timeout: 90_000 });
  await expect(t.getByRole('status')).toHaveCount(0, { timeout: 90_000 });
  return t;
}
async function askQ(page: Page, q: string) {
  const input = page.getByTestId('ask-input');
  // Right after a sheet closes the page can still be inert for a moment, which drops typed text.
  await expect(async () => {
    await input.fill(q);
    await expect(input).toHaveValue(q, { timeout: 500 });
  }).toPass({ timeout: 10_000 });
  await page.getByTestId('ask-send').click();
}
async function sourceHrefs(page: Page, i: number) {
  return turn(page, i).getByRole('list', { name: '出典' }).getByRole('link').evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).href));
}
/** Every [n] in the answer is a link to one of the listed sources. */
async function expectCitationsLinked(page: Page, i: number) {
  const t = turn(page, i);
  const hrefs = await sourceHrefs(page, i);
  const cites = t.locator('.ask-text').getByRole('link');
  expect(await cites.count()).toBeGreaterThan(0);
  for (const h of await cites.evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).href))) expect(hrefs).toContain(h);
  // No sentence without a citation: every non-empty line ends with [n] (optionally followed by 。).
  // textContent, not innerText: the inline citation links add layout line breaks to innerText.
  const text = ((await t.locator('.ask-text').textContent()) ?? '').trim();
  for (const line of text.split('\n').filter((l) => l.trim())) expect(line.trim()).toMatch(/\[\d+\]。?$/);
}

// US20: grounded answer with sources from AWS docs / aws.amazon.com; off-topic -> 分かりません.
test('US20 質問: 回答と出典リンクが表示され、無関係な質問は「分かりません」になる', async ({ page }) => {
  await page.goto('/');
  await goTab(page, 'ask');
  await expect(page.getByText(/aws\.amazon\.com\/jp/).first()).toBeVisible();
  await expect(page.getByText(/AWS Knowledge MCP Server/)).toBeVisible();
  await expect(page.getByText(/取り込んだ内容.*に基づきます/)).toBeVisible();
  await checkLayout(page, 'ask-empty');

  // Sample chip asks immediately; the step status stays visible while answering.
  await page.getByTestId('ask-sample').filter({ hasText: 'Amazon Bedrock とは?' }).click();
  await expect(page.getByText(/整理中|検索中|作成中|確認中/).first()).toBeVisible();
  const t0 = await waitAnswer(page, 0);
  const links = t0.getByRole('list', { name: '出典' }).getByRole('link');
  await expect(links.first()).toBeVisible();
  const hrefs = await sourceHrefs(page, 0);
  expect(hrefs.length).toBeGreaterThan(0);
  for (const h of hrefs) expect(h).toMatch(SOURCE_URL);
  await expect(links.first()).toHaveAttribute('target', '_blank');
  await expect(links.first()).toHaveAttribute('rel', /noopener/);
  await expect(t0.locator('.ask-text')).toContainText(/Bedrock/);
  // The badge claims only what the code checks: every shown sentence carries a valid citation.
  await expect(t0.getByTestId('ask-verified')).toContainText('出典つきの文だけを表示');
  await expect(t0.getByTestId('ask-verified')).not.toContainText('根拠を確認済み');
  await expect(page.getByText(/内容が出典と合っているかまでは自動で確かめていません/)).toBeVisible();
  await expect(t0.getByText(/AWS ドキュメント|AWS 日本語サイト/).first()).toBeVisible();
  await expectCitationsLinked(page, 0);
  await checkLayout(page, 'ask-answer');
  await shot(page, '20-ask-answer');

  // Off-topic question: no answer from the sources, no source links.
  await askQ(page, '今夜のラスベガスで一番人気のピザ屋はどこですか?');
  const t1 = await waitAnswer(page, 1);
  await expect(t1.locator('.ask-text')).toHaveText(/^分かりません/);
  await expect(t1.getByRole('list', { name: '出典' })).toHaveCount(0);
  await expect(t1.getByTestId('ask-verified')).toHaveCount(0);
  await shot(page, '21-ask-unknown');
});

// US42 + US43: current AWS docs answer, then a follow-up that uses the conversation memory.
test('US42 US43 質問: Lambda の最大実行時間を AWS ドキュメントから答え、「それの料金は?」が Lambda の料金として答えられる', async ({ page }) => {
  await page.goto('/');
  await goTab(page, 'ask');
  await askQ(page, 'Lambda 関数の最大実行時間は?');
  const t0 = await waitAnswer(page, 0);
  // Lambda raised the on-demand limit from 15 min to 30 min in 2026; either value is grounded in AWS pages.
  await expect(t0.locator('.ask-text')).toContainText(/15\s*分|900\s*秒|30\s*分|1,?800\s*秒/);
  const h0 = await sourceHrefs(page, 0);
  expect(h0.length).toBeGreaterThan(0);
  for (const h of h0) expect(h).toMatch(SOURCE_URL);
  expect(h0.some((h) => /lambda/i.test(h))).toBe(true);
  await expectCitationsLinked(page, 0);

  await askQ(page, 'それの料金は?');
  const t1 = await waitAnswer(page, 1);
  // The rewritten standalone query is shown and resolves "それ" to Lambda.
  await expect(t1.getByTestId('ask-query')).toContainText(/Lambda/i);
  const a1 = await t1.locator('.ask-text').innerText();
  if (a1.startsWith('分かりません')) {
    await expect(t1.getByRole('list', { name: '出典' })).toHaveCount(0);
  } else {
    expect(a1).toMatch(/Lambda|リクエスト|GB.?秒|実行時間/);
    expect(a1).not.toMatch(/Amazon S3|EC2 インスタンスの料金|Bedrock の料金/);
    const h1 = await sourceHrefs(page, 1);
    for (const h of h1) expect(h).toMatch(SOURCE_URL);
    expect(h1.some((h) => /lambda/i.test(h))).toBe(true);
  }
  await checkLayout(page, 'ask-followup');
  await shot(page, '22-ask-followup');
});

// US44: S3 consistency from AWS pages.
test('US44 質問: S3 の整合性モデルを強い整合性として答え、AWS の出典が付く', async ({ page }) => {
  await page.goto('/');
  await goTab(page, 'ask');
  await page.getByTestId('ask-sample').filter({ hasText: 'S3 の整合性モデルは?' }).click();
  const t0 = await waitAnswer(page, 0);
  await expect(t0.locator('.ask-text')).toContainText(/強い整合性|強力な整合性|強力なリードアフターライト|強い読み取り後書き込み|strong read-after-write|リードアフターライト/i);
  const h = await sourceHrefs(page, 0);
  expect(h.length).toBeGreaterThan(0);
  for (const x of h) expect(x).toMatch(SOURCE_URL);
  await expectCitationsLinked(page, 0);
});

// US45: threads are saved on the device, resumable after reload with memory, and deletable.
test('US45 質問の履歴: 再読み込み後に履歴から再開でき、続きの質問が前の文脈を使い、削除できる', async ({ page }) => {
  await page.goto('/');
  await goTab(page, 'ask');
  await page.getByTestId('ask-sample').filter({ hasText: 'Lambda 関数の最大実行時間は?' }).click();
  await waitAnswer(page, 0);
  await expect.poll(() => storeCount(page, 'askThreads')).toBe(1);
  // The removed-sentence count and the grounded flag are stored with the turn, so a resumed thread shows the same status.
  const stored = await page.evaluate(
    () =>
      new Promise<{ removed?: unknown; grounded?: unknown }>((resolve, reject) => {
        const q = indexedDB.open('retranslate');
        q.onerror = () => reject(q.error);
        q.onsuccess = () => {
          const g = q.result.transaction('askThreads').objectStore('askThreads').getAll();
          g.onsuccess = () => { resolve(g.result[0].turns[0]); q.result.close(); };
          g.onerror = () => reject(g.error);
        };
      }),
  );
  expect(typeof stored.removed).toBe('number');
  expect(typeof stored.grounded).toBe('boolean');

  await page.reload();
  await goTab(page, 'ask');
  await expect(page.locator('.ask-turn')).toHaveCount(0);
  await page.getByTestId('ask-history-open').click();
  const sheet = page.getByRole('dialog', { name: '質問の履歴' });
  await expect(sheet.getByTestId('ask-thread')).toHaveCount(1);
  await expect(sheet.getByTestId('ask-thread')).toContainText('Lambda 関数の最大実行時間は?');
  await expect(sheet.getByTestId('ask-thread')).toContainText('1 件');
  await checkLayout(page, 'ask-history');
  await shot(page, '23-ask-history');
  await sheet.getByTestId('ask-thread').click();
  await expect(sheet).toBeHidden();

  // The earlier turn is back, with its sources.
  await expect(page.locator('.ask-turn')).toHaveCount(1);
  await expect(turn(page, 0).locator('.ask-q')).toContainText('Lambda 関数の最大実行時間は?');
  await expect(turn(page, 0).getByRole('list', { name: '出典' }).getByRole('link').first()).toBeVisible();

  // Memory continues: the follow-up is rewritten with Lambda from the stored turn.
  const sent = page.waitForRequest((r) => r.url().includes('.lambda-url.') && r.method() === 'POST');
  await askQ(page, 'それはどうやって設定しますか?');
  const body = JSON.parse((await sent).postData() ?? '{}') as { history?: { q: string; a: string }[] };
  expect(body.history?.[0]?.q).toBe('Lambda 関数の最大実行時間は?');
  // Memory carries the answer text without the old [n] markers (they point at the previous turn's sources).
  expect(body.history?.[0]?.a.length).toBeGreaterThan(0);
  expect(body.history?.[0]?.a).not.toMatch(/\[\d+\]/);
  const t1 = await waitAnswer(page, 1);
  await expect(t1.getByTestId('ask-query')).toContainText(/Lambda|タイムアウト|実行時間/i);
  await expect.poll(() => storeCount(page, 'askThreads')).toBe(1);
  await page.getByTestId('ask-history-open').click();
  await expect(sheet.getByTestId('ask-thread')).toContainText('2 件');
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();

  // Delete with confirmation; the screen resets and the store is empty.
  await page.getByTestId('ask-delete').click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('この質問の履歴を削除しますか');
  await dialog.getByRole('button', { name: '削除' }).click();
  await expect(page.locator('.ask-turn')).toHaveCount(0);
  await expect.poll(() => storeCount(page, 'askThreads')).toBe(0);
  await page.getByTestId('ask-history-open').click();
  await expect(sheet.getByTestId('ask-history-empty')).toBeVisible();
});

// US51: edge paths of the client. The Lambda's outage event is replayed (the server side is covered offline by
// infra/scripts/ask-bench/check.ts), and a stored thread with dropped sentences is resumed.
test('US51 質問: 検索が両方失敗するとエラーになり履歴と記憶に入らない。再開したスレッドは除いた文の件数を保つ', async ({ page }) => {
  const OUTAGE = 'AWS ドキュメントと AWS 日本語サイトの両方を検索できませんでした。しばらくしてからもう一度お試しください。';
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST' };
  await page.route(/\.lambda-url\./, (r) =>
    r.request().method() === 'OPTIONS'
      ? r.fulfill({ status: 204, headers: cors })
      : r.fulfill({
          status: 200,
          headers: { ...cors, 'content-type': 'application/x-ndjson; charset=utf-8' },
          body: [{ type: 'status', step: 'rewrite' }, { type: 'rewrite', query: 'Lambda の最大実行時間', en: 'Lambda timeout' }, { type: 'status', step: 'search' }, { type: 'error', message: OUTAGE }]
            .map((e) => JSON.stringify(e)).join('\n'),
        }),
  );
  await page.goto('/');
  await goTab(page, 'ask');
  await askQ(page, 'Lambda 関数の最大実行時間は?');
  const t0 = turn(page, 0);
  await expect(t0.getByText('回答を取得できませんでした')).toBeVisible({ timeout: 30_000 });
  await expect(t0).toContainText(OUTAGE);
  await expect(t0.getByText(/見つかりませんでした/)).toHaveCount(0);
  await expect(t0.getByTestId('ask-partial')).toHaveCount(0);
  await expect(t0.getByTestId('ask-verified')).toHaveCount(0);
  await page.waitForTimeout(500);
  expect(await storeCount(page, 'askThreads')).toBe(0);
  // The failed turn is not sent as memory.
  const sent = page.waitForRequest((r) => r.url().includes('.lambda-url.') && r.method() === 'POST');
  await askQ(page, 'S3 の整合性モデルは?');
  expect((JSON.parse((await sent).postData() ?? '{}') as { history?: unknown[] }).history ?? []).toHaveLength(0);
  await expect(turn(page, 1).getByText('回答を取得できませんでした')).toBeVisible({ timeout: 30_000 });
  await page.unroute(/\.lambda-url\./);

  // A stored thread whose answer had 2 sentences dropped keeps that count after resume.
  // Opening the history sheet makes the app create the v4 database first (opening it here without a version would
  // create an empty v1 database and break the app's upgrade).
  await page.getByTestId('ask-history-open').click();
  await expect(page.getByRole('dialog', { name: '質問の履歴' }).getByTestId('ask-history-empty')).toBeVisible();
  await page.keyboard.press('Escape');
  expect(await storeCount(page, 'askThreads')).toBe(0);
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const q = indexedDB.open('retranslate');
        q.onerror = () => reject(q.error);
        q.onsuccess = () => {
          const db = q.result;
          if (!db.objectStoreNames.contains('askThreads')) { db.close(); return reject(new Error('askThreads store missing')); }
          const tx = db.transaction('askThreads', 'readwrite');
          const now = Date.now();
          tx.objectStore('askThreads').put({
            id: 'qa-us51', title: 'QA US51 スレッド', createdAt: now, updatedAt: now,
            turns: [{ at: now, question: 'QA US51 スレッド', answer: 'Lambda の最大実行時間は 900 秒です [1]。', removed: 2, grounded: true,
              sources: [{ n: 1, url: 'https://docs.aws.amazon.com/lambda/latest/dg/configuration-timeout.html', title: 'Configure Lambda function timeout', origin: 'docs' }] }],
          });
          tx.oncomplete = () => { db.close(); resolve(); };
          tx.onerror = () => reject(tx.error);
        };
      }),
  );
  await page.reload();
  await goTab(page, 'ask');
  await page.getByTestId('ask-history-open').click();
  const sheet = page.getByRole('dialog', { name: '質問の履歴' });
  await sheet.getByTestId('ask-thread').filter({ hasText: 'QA US51 スレッド' }).click();
  await expect(sheet).toBeHidden();
  await expect(turn(page, 0).getByTestId('ask-verified')).toContainText('出典のない文を 2 件除きました');
  await page.getByTestId('ask-delete').click();
  await page.getByRole('alertdialog').getByRole('button', { name: '削除' }).click();
  await expect.poll(() => storeCount(page, 'askThreads')).toBe(0);
});

// US46: the Function URL only accepts SigV4-signed requests from the signed-in role.
test('US46 質問 API: 署名のないリクエストは 403 で拒否される', async ({ page, request }) => {
  await page.goto('/');
  const cfg = (await (await request.get('/config.json')).json()) as { askUrl?: string };
  expect(cfg.askUrl).toMatch(/^https:\/\/[a-z0-9]+\.lambda-url\.us-west-2\.on\.aws\/$/);
  const res = await request.post(cfg.askUrl!, { data: { question: 'Lambda とは?' }, failOnStatusCode: false });
  expect(res.status()).toBe(403);
});
