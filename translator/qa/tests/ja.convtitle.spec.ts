import { expect, type Page, test } from '@playwright/test';
import { checkLayout, shot, storeCount } from './helpers';

// US168-US171: a finished conversation gets a summary title (about 20-30 characters), editable in the history sheet.
const ownLines = (page: Page) => page.getByTestId('conv-timeline').locator('.bubble.own');
const sheet = (page: Page) => page.getByRole('dialog', { name: '会話の履歴' });
// The title request is the only Converse call whose prompt contains <conversation>; translation uses the same endpoint.
const TITLE_REQ = /bedrock-runtime\.[a-z0-9-]+\.amazonaws\.com\/model\/[^/]*\/converse$/;
const isTitleReq = (r: import('@playwright/test').Request) => TITLE_REQ.test(r.url()) && (r.postData() ?? '').includes('<conversation>');

async function say(page: Page, text: string, expected: RegExp) {
  const input = page.getByTestId('conv-input');
  await expect(async () => {
    await input.fill(text);
    await expect(input).toHaveValue(text, { timeout: 500 });
  }).toPass({ timeout: 10_000 });
  await input.press('Enter');
  await expect(ownLines(page).last().locator('.main')).toContainText(expected);
}
/** 「新しい会話」 ends the current session; the title is made in the background. */
async function endConversation(page: Page) {
  await page.getByTestId('conv-history-open').click();
  await sheet(page).getByTestId('conv-new').click();
  await expect(sheet(page)).toHaveCount(0);
}
const sessionTitles = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<{ title?: string; titleSource?: string; first: string }[]>((resolve, reject) => {
        const q = indexedDB.open('retranslate');
        q.onerror = () => reject(q.error);
        q.onsuccess = () => {
          const db = q.result;
          const g = db.transaction('convSessions').objectStore('convSessions').getAll();
          g.onsuccess = () => {
            resolve((g.result as any[]).sort((a, b) => a.startedAt - b.startedAt).map((s) => ({ title: s.title, titleSource: s.titleSource, first: s.items[0]?.original })));
            db.close();
          };
        };
      }),
  );
const chars = (s: string) => Array.from(s).length;

test('US168 会話が終わると、要約のタイトルが履歴に付く (1〜30 文字)', async ({ page }) => {
  await page.goto('/');
  await say(page, 'このセッションの会場はどこですか?', /venue|where|session/i);
  await say(page, '午後のキーノートは何時に始まりますか?', /keynote|start|time/i);
  await endConversation(page);
  // The next conversation can start at once; the title does not hold anything up.
  await say(page, 'ありがとうございます', /thank/i);
  await expect.poll(async () => (await sessionTitles(page))[0]?.title, { timeout: 30_000 }).toBeTruthy();
  const [first] = await sessionTitles(page);
  console.log('title:', first.title, chars(first.title!));
  expect(chars(first.title!)).toBeGreaterThanOrEqual(1);
  expect(chars(first.title!)).toBeLessThanOrEqual(30);
  expect(first.title).not.toMatch(/["「」『』。]/);
  expect(first.titleSource).toBe('ai');
  await page.getByTestId('conv-history-open').click();
  const row = sheet(page).getByTestId('conv-session').filter({ hasText: first.title! });
  await expect(row).toHaveCount(1);
  await shot(page, '168-conv-title-list');
  await checkLayout(page, 'conv-title-list');
});

test('US169 タイトルは手で直せて、再読み込みしても残り、他の会話のタイトル作成で上書きされない', async ({ page }) => {
  await page.goto('/');
  await say(page, 'お会いできてうれしいです', /nice|glad|pleased|meet/i);
  await endConversation(page);
  await expect.poll(async () => (await sessionTitles(page))[0]?.title, { timeout: 30_000 }).toBeTruthy();

  await page.getByTestId('conv-history-open').click();
  await sheet(page).getByTestId('conv-session').click();
  const detail = sheet(page).getByTestId('conv-detail');
  await detail.getByTestId('conv-name').click();
  // The summary is the default value of the field.
  await expect(detail.getByLabel('タイトル')).not.toHaveValue('');
  await detail.getByLabel('タイトル').fill('ブース担当者との挨拶');
  await detail.getByTestId('conv-name-save').click();
  await expect(detail.getByRole('heading', { name: 'ブース担当者との挨拶' })).toBeVisible();
  await shot(page, '169-conv-title-detail');
  await checkLayout(page, 'conv-title-detail');

  // Making a title again only fills the field; it is saved only by 名前を保存.
  await detail.getByTestId('conv-name').click();
  await detail.getByTestId('conv-title-remake').click();
  await expect(detail.getByLabel('タイトル')).not.toHaveValue('ブース担当者との挨拶', { timeout: 30_000 });
  await page.keyboard.press('Escape');

  // A second conversation ends and gets its own title; the edited one stays.
  await page.getByTestId('conv-history-open').click().catch(() => undefined);
  await page.reload();
  await say(page, 'おはようございます', /morning/i);
  await endConversation(page);
  await expect.poll(async () => (await sessionTitles(page)).filter((s) => s.title).length, { timeout: 30_000 }).toBe(2);
  const all = await sessionTitles(page);
  expect(all[0]).toMatchObject({ title: 'ブース担当者との挨拶', titleSource: 'user' });
  await page.reload();
  await page.getByTestId('conv-history-open').click();
  await expect(sheet(page).getByTestId('conv-session').filter({ hasText: 'ブース担当者との挨拶' })).toHaveCount(1);
});

test('US170 タイトル作成に失敗しても会話は壊れず、タイトルは手で付けられる', async ({ page }) => {
  let blocked = 0;
  await page.route(TITLE_REQ, (r) => {
    if (r.request().method() !== 'OPTIONS' && isTitleReq(r.request())) { blocked++; return r.abort(); }
    return r.continue();
  });
  await page.goto('/');
  await say(page, 'お会いできてうれしいです', /nice|glad|pleased|meet/i);
  await endConversation(page);
  await say(page, 'ありがとうございます', /thank/i);
  await expect.poll(() => blocked, { timeout: 30_000 }).toBeGreaterThan(0);
  await expect.poll(() => storeCount(page, 'convSessions')).toBe(2);
  expect((await sessionTitles(page))[0].title).toBeUndefined();

  await page.getByTestId('conv-history-open').click();
  await sheet(page).getByTestId('conv-session').filter({ hasText: 'お会いできて' }).click();
  const detail = sheet(page).getByTestId('conv-detail');
  await expect(detail.getByTestId('conv-line')).toHaveCount(1);
  await detail.getByTestId('conv-name').click();
  await detail.getByTestId('conv-title-remake').click();
  await expect(page.getByRole('region', { name: 'Notifications' }).getByText('タイトルを作れませんでした')).toBeVisible();
  await detail.getByLabel('タイトル').fill('手で付けたタイトル');
  await detail.getByTestId('conv-name-save').click();
  await expect(detail.getByRole('heading', { name: '手で付けたタイトル' })).toBeVisible();
});

test('US171 タイトルのない古い会話もこれまでの表示のまま開ける', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('conv-btn-me')).toBeVisible();
  // Opening the sheet makes the app create its database; then close it.
  await page.getByTestId('conv-history-open').click();
  await expect(sheet(page).getByTestId('conv-history-empty')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toHaveCount(0);
  const at = Date.now() - 86_400_000;
  await page.evaluate(
    (t) =>
      new Promise<void>((resolve, reject) => {
        const q = indexedDB.open('retranslate');
        q.onerror = () => reject(q.error);
        q.onsuccess = () => {
          const db = q.result;
          const tx = db.transaction('convSessions', 'readwrite');
          tx.objectStore('convSessions').put({ id: 'old-1', startedAt: t, endedAt: t, langs: ['ja-JP'], items: [{ at: t, lang: 'ja-JP', original: '昔の会話です', translated: 'An old conversation.' }] });
          tx.oncomplete = () => { db.close(); resolve(); };
        };
      }),
    at,
  );
  await page.getByTestId('conv-history-open').click();
  const row = sheet(page).getByTestId('conv-session');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(/会話 \d+\/\d+/);
  await expect(row).toContainText('昔の会話です');
  await row.click();
  await expect(sheet(page).getByTestId('conv-detail').getByTestId('conv-line')).toHaveCount(1);
  await sheet(page).getByTestId('conv-detail').getByTestId('conv-name').click();
  await expect(sheet(page).getByLabel('タイトル')).toHaveValue('');
});
