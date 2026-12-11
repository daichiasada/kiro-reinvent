import { expect, test, type Page } from '@playwright/test';

// アプリ内の閲覧専用共有 (READONLY_APP_SHARE.md): /#/shared/<共有ID> を、パスコードだけで開く。
// 書いただけで、サンドボックスでは未実行 (Playwright とブラウザがない)。/share-sync-api/* と写真の署名付き URL は page.route で差し替えるので、AWS には出ない。
// 共有の入口は Cognito にサインインしないので、保存済みの認証状態は使わない。

test.use({ storageState: { cookies: [], origins: [] } });

const ID = '11111111-2222-3333-4444-555555555555';
const SYNC = 'sync-1';
const PASS = 'qa-pass-1';
const PHOTO_HOST = 'https://photos.example.test';
const T0 = +new Date('2026-11-30T10:00:00-08:00');
const day = {
  schema: 'retranslate-share-sync', v: 1, syncId: SYNC, date: '2026-11-30',
  items: [
    { id: 'm1', kind: 'memo', start: T0, end: T0, status: 'confirmed', title: 'qa-ro-memo', text: 'qa-ro-memo 閲覧用のメモ', attachments: [], evidence: ['memo'] },
    { id: 'conv:c1', kind: 'conv', start: T0 + 120_000, end: T0 + 300_000, status: 'confirmed', title: 'qa-ro-conv', attachments: [], evidence: ['conversation'] },
    { id: 'op:r1', kind: 'captions', start: T0 + 400_000, end: T0 + 460_000, status: 'confirmed', title: 'qa-ro-captions', attachments: [], evidence: ['operation'], links: ['p1'] },
    { id: 'op:v1', kind: 'voice', start: T0 + 500_000, end: T0 + 500_000, status: 'confirmed', title: 'qa-ro-voice', attachments: [], evidence: ['operation'] },
    { id: 'p1', kind: 'photo', start: T0 + 60_000, end: T0 + 60_000, status: 'confirmed', title: 'qa-ro-photo', attachments: [], evidence: ['photo'], photo: 'abc123' },
  ],
  summaries: { 'op:r1': { overview: 'qa-ro-overview', points: ['qa-ro-point'], notes: [] } },
  conversations: { 'conv:c1': { id: 'c1', startedAt: T0 + 120_000, endedAt: T0 + 300_000, title: 'qa-ro-conv', items: [
    { at: T0 + 120_000, lang: 'en-US', original: 'qa-ro-hello', translated: 'こんにちは' },
    { at: T0 + 180_000, lang: 'ja-JP', original: 'はじめまして', translated: 'qa-ro-nice-to-meet-you' },
  ] } },
  captionText: { 'op:r1': [{ at: T0 + 410_000, en: 'qa-ro-line-en', ja: 'qa-ro-line-ja' }] },
};
const manifest = {
  schema: 'retranslate-share-sync', v: 1, syncId: SYNC, syncedAt: new Date(T0).toISOString(), period: null,
  counts: { days: 1, items: 5, photos: 1 }, days: [{ date: '2026-11-30', file: 'days/2026-11-30.json', items: 5, chars: 100 }], photos: ['abc123'],
  limits: { maxDayChars: 1, maxDays: 1, maxItems: 1 }, dropped: { days: 0, items: 0 },
};
// 1x1 の PNG
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

const MUTATION = ['tl-add', 'tl-report-open', 'tl-share-open', 'tl-export-open', 'tl-show-ops', 'tl-hide', 'tl-delete', 'tl-edit-save', 'nav-more', 'nav-signout'];

async function mock(page: Page, requests: string[]) {
  page.on('request', (r) => requests.push(r.url()));
  await page.route('**/share-sync-api/**', async (route) => {
    const req = route.request();
    const headers = req.headers();
    const ok = headers['x-share-code'] === encodeURIComponent(PASS) || headers['x-share-session'] === 'tok';
    const json = (b: unknown) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(b) });
    if (!ok) return json({ ok: false, error: 'passcode', message: headers['x-share-code'] ? 'パスコードが違います' : 'パスコードが必要です', wrong: !!headers['x-share-code'] });
    const u = new URL(req.url());
    if (u.pathname.endsWith('/manifest')) return json({ ok: true, syncId: SYNC, syncedAt: T0, manifest, session: 'tok', sessionExp: Date.now() + 600_000 });
    if (u.pathname.includes('/day/')) return json({ ok: true, day });
    if (u.pathname.includes('/photo/')) return json({ ok: true, url: `${PHOTO_HOST}/abc123.jpg` });
    return route.fulfill({ status: 404, body: '' });
  });
  await page.route(`${PHOTO_HOST}/**`, (route) => route.fulfill({ contentType: 'image/png', body: PNG }));
}

async function enter(page: Page) {
  await page.goto(`/#/shared/${ID}`);
  await page.getByTestId('shared-pass-input').locator('input').fill(PASS);
  await page.getByTestId('shared-pass-submit').click();
}

test('パスコードの入力画面。違うパスコードはエラーになり、正しければ普段のタイムラインが閲覧専用で出る', async ({ page }) => {
  const requests: string[] = [];
  await mock(page, requests);
  await page.goto(`/#/shared/${ID}`);
  await expect(page.getByTestId('shared-gate')).toBeVisible();
  await page.getByTestId('shared-pass-input').locator('input').fill('wrong');
  await page.getByTestId('shared-pass-submit').click();
  await expect(page.getByTestId('shared-pass-error')).toBeVisible();
  await page.getByTestId('shared-pass-input').locator('input').fill(PASS);
  await page.getByTestId('shared-pass-submit').click();
  await expect(page.getByTestId('shared-banner')).toContainText('ReadOnlyの共有です');
  await expect(page.getByTestId('timeline')).toBeVisible();
  await expect(page.getByTestId('tl-item').first()).toBeVisible();
  await expect(page.getByTestId('tl-filter-all')).toBeVisible();
  await expect(page.getByTestId('tl-tz-la')).toBeVisible();
  await expect(page.getByTestId('tl-tz-both')).toBeVisible();
  for (const id of MUTATION) await expect(page.getByTestId(id)).toHaveCount(0);
  await page.getByTestId('tl-item').first().getByRole('button').first().click();
  await expect(page.getByTestId('tl-detail')).toBeVisible();
  for (const id of ['tl-hide', 'tl-unhide', 'tl-delete', 'tl-edit-save', 'tl-time-save', 'tl-attach', 'tl-share-hide', 'tl-share-unhide']) await expect(page.getByTestId(id)).toHaveCount(0);
  // 写真は、署名付き URL (モック) からだけ取る
  await expect(page.locator('img.tl-photo, img.tl-big').first()).toBeVisible();
  const hosts = new Set(requests.map((u) => new URL(u).host));
  for (const h of hosts) expect(h).not.toMatch(/cognito-idp|cognito-identity|amazonaws\.com/);
});

test('会話の詳細は所有者と同じ発言ごとのカードで出て、変更の操作は出ない', async ({ page }) => {
  await mock(page, []);
  await enter(page);
  await page.locator('[data-testid="tl-item"][data-kind="conv"]').getByRole('button').first().click();
  await expect(page.getByTestId('tl-detail')).toBeVisible();
  await expect(page.getByTestId('tl-conv-body')).toContainText('会話の内容');
  await expect(page.getByTestId('tl-conv')).toContainText('2 発話');
  await expect(page.getByTestId('tl-utt')).toHaveCount(2);
  await expect(page.getByTestId('tl-utt').nth(0)).toHaveAttribute('data-who', 'them');
  await expect(page.getByTestId('tl-utt').nth(0)).toContainText('qa-ro-hello');
  await expect(page.getByTestId('tl-utt').nth(1)).toHaveAttribute('data-who', 'me');
  await expect(page.getByTestId('tl-utt').nth(1)).toContainText('qa-ro-nice-to-meet-you');
  // 別の表示 (details のかたまり) は出ない
  await expect(page.getByTestId('tl-shared-conv')).toHaveCount(0);
  for (const id of [...MUTATION, 'tl-mksum', 'tl-open-map', 'tl-open-own', 'tl-op-open-subs']) await expect(page.getByTestId(id)).toHaveCount(0);
});

test('字幕の詳細は所有者と同じ部品で、要約と本文が出る。操作の記録のうち詳細のないものは一覧に出ない', async ({ page }) => {
  await mock(page, []);
  await enter(page);
  await expect(page.locator('[data-testid="tl-item"][data-kind="voice"]')).toHaveCount(0);
  await page.locator('[data-testid="tl-item"][data-kind="captions"]').getByRole('button').first().click();
  await expect(page.getByTestId('tl-op-captions')).toBeVisible();
  await expect(page.getByTestId('tl-op-summary')).toContainText('qa-ro-overview');
  await expect(page.getByTestId('tl-op-line')).toHaveCount(1);
  await expect(page.getByTestId('tl-op-line')).toContainText('qa-ro-line-en');
  await expect(page.getByTestId('tl-trunc-note')).toHaveCount(0);
  for (const id of [...MUTATION, 'tl-mksum', 'tl-op-open-subs', 'tl-op-notext']) await expect(page.getByTestId(id)).toHaveCount(0);
  expect(await page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name))).toEqual([]);
});

test('端末内のデータベースを作らない', async ({ page }) => {
  await mock(page, []);
  await enter(page);
  await expect(page.getByTestId('tl-item').first()).toBeVisible();
  const dbs = await page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name));
  expect(dbs).toEqual([]);
});

test('所有者のデータがある端末で開いても、そのデータは変わらない', async ({ page }) => {
  await mock(page, []);
  await page.goto('/#/shared/none'); // 共有ではないハッシュ: 通常のアプリは認証が必要なので、ここでは同じ origin で保存先だけを用意する
  const snapshot = () => page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((res, rej) => { const r = indexedDB.open('qa-ro-owner'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const v = await new Promise<unknown>((res) => { const g = db.transaction('kv').objectStore('kv').get('k'); g.onsuccess = () => res(g.result); });
    const ver = db.version; db.close();
    return JSON.stringify({ v, ver });
  });
  await page.evaluate(async () => {
    await new Promise<void>((res, rej) => {
      const r = indexedDB.open('qa-ro-owner', 1);
      r.onupgradeneeded = () => { r.result.createObjectStore('kv'); };
      r.onsuccess = () => { const tx = r.result.transaction('kv', 'readwrite'); tx.objectStore('kv').put('owner-data', 'k'); tx.oncomplete = () => { r.result.close(); res(); }; };
      r.onerror = () => rej(r.error);
    });
  });
  const before = await snapshot();
  await enter(page);
  await expect(page.getByTestId('tl-item').first()).toBeVisible();
  expect(await snapshot()).toBe(before);
});
