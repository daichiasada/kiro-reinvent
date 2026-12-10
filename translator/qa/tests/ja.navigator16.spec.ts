import { devices, expect, type Page, test } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { checkLayout, goTab } from './helpers';

// Issue #16 phase 3 step 2: Navigator in a hands-on capture. The ask Lambda is mocked (NDJSON like the real one);
// the shot is seeded straight into the hands-on IndexedDB, so no screen capture or OCR is needed.
// US298 masked confirm + request body, US299 answer/sources/save/reload/note append, US300 cancel and errors lose nothing,
// US301 layout on phone and desktop.
const { defaultBrowserType: _ignored, ...desktop } = devices['Desktop Chrome'];

const LAB = 'n16-lab1';
const SHOT = 'n16-s1';
const AKIA = 'AKIAIOSFODNN7EXAMPLE';
const ACCT = '123456789012';
const MAIL = 'taro.yamada@example.com';
const OCR = `Create bucket\nAccess key ${AKIA}\nAccount ${ACCT}\nOwner ${MAIL}\nAccessDenied when calling PutObject`;
const ANSWER = 'バケット名を入力して作成を押します [1]。';
const SRC = 'https://docs.aws.amazon.com/AmazonS3/latest/userguide/create-bucket-overview.html';
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST' };
const ndjson = (events: object[]) => events.map((e) => JSON.stringify(e)).join('\n');
const okEvents = (grounded = true) => [
  { type: 'status', step: 'rewrite' },
  { type: 'sources', sources: [{ n: 1, url: SRC, title: 'Creating a bucket', origin: 'docs' }] },
  { type: 'delta', text: ANSWER },
  { type: 'final', answer: ANSWER, sources: [{ n: 1, url: SRC, title: 'Creating a bucket', origin: 'docs' }, { n: 2, url: 'javascript:alert(1)', title: 'bad', origin: 'docs' }], removed: 0, grounded },
];

async function mockAsk(page: Page, respond: () => { status?: number; body: string } | 'hang', bodies: string[] = []) {
  await page.route(/\.lambda-url\./, async (r) => {
    if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors });
    bodies.push(r.request().postData() ?? '');
    const x = respond();
    if (x === 'hang') return; // never answers; the test cancels
    return r.fulfill({ status: x.status ?? 200, headers: { ...cors, 'content-type': 'application/x-ndjson; charset=utf-8' }, body: x.body });
  });
}

const seed = (page: Page, text = OCR) =>
  page.evaluate(async ({ lab, shot, ocr }) => {
    const d = await new Promise<IDBDatabase>((res, rej) => {
      const r = indexedDB.open('retranslate-handson', 1);
      r.onupgradeneeded = () => {
        const x = r.result;
        if (!x.objectStoreNames.contains('labs')) x.createObjectStore('labs', { keyPath: 'id' });
        if (!x.objectStoreNames.contains('shots')) x.createObjectStore('shots', { keyPath: 'id' }).createIndex('labId', 'labId');
      };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
    const tx = d.transaction(['labs', 'shots'], 'readwrite');
    tx.objectStore('labs').clear();
    tx.objectStore('shots').clear();
    tx.objectStore('labs').put({ id: lab, title: 'N16 ラボ', startedAt: 1000, updatedAt: 2000 });
    tx.objectStore('shots').put({ id: shot, labId: lab, at: 1100, image: new Blob([png], { type: 'image/png' }), thumb: new Blob([png], { type: 'image/png' }), ocrText: ocr, note: '自分のメモ', source: 'pc', stepNo: 1 });
    await new Promise((r) => (tx.oncomplete = r));
    d.close();
  }, { lab: LAB, shot: SHOT, ocr: text });

type Stored = { note?: string; ocrText: string; navigator?: { kind: string; question: string; answer: string; sources: { url: string }[]; grounded: boolean } };
const stored = (page: Page): Promise<Stored> =>
  page.evaluate(async (id) => {
    const d = await new Promise<IDBDatabase>((res, rej) => { const r = indexedDB.open('retranslate-handson', 1); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const v = await new Promise<Stored>((res) => { const q = d.transaction('shots').objectStore('shots').get(id); q.onsuccess = () => res(q.result as Stored); });
    d.close();
    return v;
  }, SHOT);

async function openLab(page: Page, text = OCR) {
  await page.goto('/');
  await goTab(page, 'handson');
  await expect(page.getByTestId('handson-start')).toBeVisible();
  await seed(page, text);
  await page.reload();
  await goTab(page, 'handson');
  await page.getByTestId('handson-row').first().click();
  await expect(page.getByTestId('handson-shot')).toHaveCount(1);
}

const RAW = [AKIA, ACCT, MAIL];

test('US298 Navigator: 送る内容は伏せた文で確認でき、送信本文に生のキー・ID・メールが無く 500 文字以内', async ({ page }) => {
  const bodies: string[] = [];
  await mockAsk(page, () => ({ body: ndjson(okEvents()) }), bodies);
  await openLab(page);
  await page.getByTestId('handson-nav-next').click();
  const text = page.getByTestId('handson-nav-text').locator('textarea').or(page.getByTestId('handson-nav-text'));
  await expect(text.first()).toHaveValue(/\[アクセスキー\]/);
  const v = await text.first().inputValue();
  expect(v).toContain('[アカウントID]');
  expect(v).toContain('[メール]');
  for (const raw of RAW) expect(v).not.toContain(raw);
  await expect(page.getByTestId('handson-nav-hits')).toContainText('アクセスキー 1 件');
  await expect(page.getByTestId('handson-nav-hits')).toContainText('アカウント ID 1 件');
  await expect(page.getByTestId('handson-nav-hits')).toContainText('メール 1 件');
  await page.getByTestId('handson-nav-q').getByRole('textbox').or(page.getByTestId('handson-nav-q')).first().fill(`補足 ${AKIA}`);
  const sent = page.waitForRequest((r) => r.url().includes('.lambda-url.') && r.method() === 'POST');
  await page.getByTestId('handson-nav-send').click();
  const body = (await sent).postData() ?? '';
  for (const raw of RAW) expect(body).not.toContain(raw);
  const parsed = JSON.parse(body) as { question: string; history: unknown[] };
  expect(Object.keys(parsed).sort()).toEqual(['history', 'question']);
  expect(parsed.history).toHaveLength(0);
  expect(parsed.question.length).toBeLessThanOrEqual(500);
  expect(parsed.question).toContain('[アクセスキー]');
});

test('US299 Navigator: 回答と出典が出て保存され、再読み込み後も残り、「メモに追加」だけがメモに追記する', async ({ page }) => {
  await mockAsk(page, () => ({ body: ndjson(okEvents()) }));
  await openLab(page);
  await page.getByTestId('handson-nav-error').click();
  await page.getByTestId('handson-nav-send').click();
  const ans = page.getByTestId('handson-nav-answer-text');
  await expect(ans).toHaveText(ANSWER);
  await expect(page.getByTestId('handson-nav-grounded')).toBeVisible();
  const links = page.getByTestId('handson-nav-source');
  await expect(links).toHaveCount(1); // the javascript: source is dropped
  await expect(links.first()).toHaveAttribute('href', SRC);
  await expect(links.first()).toHaveAttribute('target', '_blank');
  await expect(links.first()).toHaveAttribute('rel', 'noopener noreferrer');
  // Saved, and the user's own note is untouched.
  await expect.poll(async () => (await stored(page)).navigator?.answer).toBe(ANSWER);
  let s = await stored(page);
  expect(s.navigator?.kind).toBe('error');
  expect(s.navigator?.question).not.toContain(AKIA);
  expect(s.note).toBe('自分のメモ');
  await page.getByTestId('handson-nav-addnote').click();
  await expect.poll(async () => (await stored(page)).note).toBe(`自分のメモ\n${ANSWER}\n${SRC}`);
  await expect(page.getByRole('textbox', { name: 'メモ', exact: true })).toHaveValue(/自分のメモ/);
  // Survives a reload (panel closed; the field is stored).
  await page.reload();
  await goTab(page, 'handson');
  await page.getByTestId('handson-row').first().click();
  s = await stored(page);
  expect(s.navigator?.answer).toBe(ANSWER);
  expect(s.navigator?.sources.map((x) => x.url)).toEqual([SRC]);
  expect(s.ocrText).toBe(OCR);
});

test('US299b Navigator: 公式の情報が無い回答は警告つきで、「メモに追加」は出ない', async ({ page }) => {
  await mockAsk(page, () => ({ body: ndjson(okEvents(false)) }));
  await openLab(page);
  await page.getByTestId('handson-nav-next').click();
  await page.getByTestId('handson-nav-send').click();
  await expect(page.getByTestId('handson-nav-ungrounded')).toBeVisible();
  await expect(page.getByTestId('handson-nav-addnote')).toHaveCount(0);
});

test('US300 Navigator: キャンセルとエラーでは、読み取った文字・メモ・保存済みの回答が失われない', async ({ page }) => {
  let mode: 'hang' | 'error' = 'hang';
  await mockAsk(page, () => (mode === 'hang' ? 'hang' : { body: ndjson([{ type: 'status', step: 'rewrite' }, { type: 'error', message: '検索できませんでした' }]) }));
  await openLab(page);
  await page.getByTestId('handson-nav-next').click();
  await page.getByTestId('handson-nav-send').click();
  await expect(page.getByTestId('handson-nav-abort')).toBeVisible();
  await page.getByTestId('handson-nav-abort').click();
  await expect(page.getByTestId('handson-nav-send')).toBeVisible();
  expect((await stored(page)).navigator).toBeUndefined();
  // Error response.
  mode = 'error';
  await page.getByTestId('handson-nav-send').click();
  await expect(page.getByTestId('handson-nav-error-msg')).toContainText('入力した内容は残っています');
  await expect(page.getByTestId('handson-nav-text').first()).toBeVisible();
  // Offline.
  await page.context().setOffline(true);
  await page.getByTestId('handson-nav-send').click();
  await expect(page.getByTestId('handson-nav-error-msg')).toContainText('オフライン');
  await page.context().setOffline(false);
  // Close with the cancel button: nothing is stored or changed.
  await page.getByTestId('handson-nav-cancel').click();
  await expect(page.getByTestId('handson-nav')).toHaveCount(0);
  const s = await stored(page);
  expect(s.navigator).toBeUndefined();
  expect(s.note).toBe('自分のメモ');
  expect(s.ocrText).toBe(OCR);
});

async function layout(page: Page, label: string, tabbar = true) {
  await mockAsk(page, () => ({ body: ndjson(okEvents()) }));
  await openLab(page);
  for (const id of ['handson-nav-next', 'handson-nav-error']) {
    const b = (await page.getByTestId(id).boundingBox())!;
    expect(b.height).toBeGreaterThanOrEqual(40);
  }
  await page.getByTestId('handson-nav-next').focus();
  await page.keyboard.press('Enter'); // keyboard access
  await expect(page.getByTestId('handson-nav')).toBeVisible();
  await page.getByTestId('handson-nav-send').click();
  await expect(page.getByTestId('handson-nav-answer-text')).toBeVisible();
  await page.getByTestId('handson-nav-answer').scrollIntoViewIfNeeded();
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(over).toBeLessThanOrEqual(0);
  await checkLayout(page, label, { tabbar });
}

test('US301 Navigator: スマホ (412x915) で崩れず、ボタンが 40px 以上でキーボードで開ける', async ({ page }) => {
  await page.setViewportSize({ width: 412, height: 915 });
  await layout(page, 'navigator16-phone');
});

test.describe('PC (desktop browser)', () => {
  test.use({ ...desktop, viewport: { width: 1280, height: 800 } });
  test('US301 Navigator: PC (1280x800) でも崩れない', async ({ page }) => {
    await layout(page, 'navigator16-pc', false);
  });
});

// US302: one REAL call (no mock) to the production ask Lambda with a short realistic OCR text.
test('US302 Navigator: 本物の ask で、エラーの原因に回答と出典が 60 秒以内に届く', async ({ page }) => {
  test.setTimeout(110_000);
  await openLab(page, 'Create bucket\nAn error occurred (AccessDenied) when calling the CreateBucket operation: User is not authorized to perform: s3:CreateBucket');
  await page.getByTestId('handson-nav-error').click();
  await page.getByTestId('handson-nav-send').click();
  const ans = page.getByTestId('handson-nav-answer-text');
  await expect(ans).toBeVisible({ timeout: 60_000 });
  await expect(ans).not.toHaveText('', { timeout: 60_000 });
  await expect(page.getByTestId('handson-nav-source').first()).toBeVisible({ timeout: 60_000 });
  const answer = (await ans.textContent()) ?? '';
  const urls = await page.getByTestId('handson-nav-source').evaluateAll((a) => a.map((x) => (x as HTMLAnchorElement).href));
  expect(answer.length).toBeGreaterThan(10);
  for (const u of urls) expect(u).toMatch(/^https:\/\//);
  writeFileSync(test.info().outputPath('real-answer.txt'), `${answer}\n${urls.join('\n')}\ngrounded=${await page.getByTestId('handson-nav-grounded').count()}\n`);
  await expect.poll(async () => (await stored(page)).navigator?.answer).toBe(answer);
});
