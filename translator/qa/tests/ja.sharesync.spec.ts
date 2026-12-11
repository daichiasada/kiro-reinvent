// NOT RUN HERE (no Playwright, no AWS). The viewer is now the in-app read-only route /#/shared/<id> (READONLY_APP_SHARE.md); the sheet is the management-only 共有リンク sheet.
import { execFileSync } from 'node:child_process';
import { expect, type Page, test } from '@playwright/test';
import { goTab, shot } from './helpers';

// 同期するReadOnly共有 (REFERENCE_MODE.md, AI_ACCESS.md, SHARE_SYNC_DESIGN.md): US329-US338.
// 書いただけで、サンドボックスでは未実行 (デプロイ済みのスタックと認証が必要)。作った共有と同期データは afterAll が DynamoDB と S3 から消す。

const BASE = process.env.APP_URL ?? 'https://d2bf5zclm989ck.cloudfront.net';
const PASS = 'qa-sync-pass-1';
const T = (s: string) => +new Date(s);
const created: string[] = [];

const aws = (...a: string[]) => execFileSync('aws', [...a, '--region', 'us-west-2'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
let cfgCache: { shareSyncBucket: string; shareSyncTable: string } | undefined;
const cfg = async () => (cfgCache ??= await (await fetch(`${BASE}/config.json`)).json());

test.afterAll(async () => {
  const c = await cfg().catch(() => undefined);
  if (!c) return;
  for (const id of created) {
    try {
      const q = JSON.parse(aws('dynamodb', 'query', '--table-name', c.shareSyncTable, '--index-name', 'byShareId', '--key-condition-expression', 'byShareId = :id', '--expression-attribute-values', JSON.stringify({ ':id': { S: id } }), '--output', 'json'));
      const rec = q.Items[0] as { pk: { S: string }; sk: { S: string } } | undefined;
      if (!rec) continue;
      aws('s3', 'rm', `s3://${c.shareSyncBucket}/sync/${rec.pk.S}/`, '--recursive', '--only-show-errors');
      const all = JSON.parse(aws('dynamodb', 'query', '--table-name', c.shareSyncTable, '--key-condition-expression', 'pk = :p', '--expression-attribute-values', JSON.stringify({ ':p': rec.pk }), '--output', 'json'));
      for (const it of all.Items as { pk: unknown; sk: unknown }[]) aws('dynamodb', 'delete-item', '--table-name', c.shareSyncTable, '--key', JSON.stringify({ pk: it.pk, sk: it.sk }));
    } catch (e) { console.log('cleanup failed', id, String(e)); }
  }
});

const open = (page: Page, name: string) => page.evaluate((n) => new Promise<boolean>((res) => { const q = indexedDB.open(n); q.onsuccess = () => { q.result.close(); res(true); }; q.onerror = () => res(false); }), name);

/** Two memos, one photo. Ids are fixed so the tests can hide or trash them. */
async function seed(page: Page) {
  await page.goto('/');
  await goTab(page, 'timeline');
  await expect(page.getByTestId('timeline')).toBeVisible();
  await page.evaluate(async (t0) => {
    const db = await new Promise<IDBDatabase>((res, rej) => { const r = indexedDB.open('retranslate'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const bytes = new Uint8Array(2048).map((_, i) => i % 251);
    const tx = db.transaction(['reports', 'entries'], 'readwrite');
    tx.objectStore('reports').put({ id: 'qa-ss-r', title: 'qa-sharesync', createdAt: t0, updatedAt: t0 });
    tx.objectStore('entries').put({ id: 'qa-ss-keep', reportId: 'qa-ss-r', at: t0 + 60_000, kind: 'text', text: 'qa-ss-keep 見せてよいメモ' });
    tx.objectStore('entries').put({ id: 'qa-ss-hide', reportId: 'qa-ss-r', at: t0 + 120_000, kind: 'text', text: 'qa-ss-hide 非表示にするメモ' });
    tx.objectStore('entries').put({ id: 'qa-ss-photo', reportId: 'qa-ss-r', at: t0 + 180_000, kind: 'photo', photo: new Blob([bytes], { type: 'image/jpeg' }), caption: 'qa-ss-photo ごみ箱に入れる写真' });
    await new Promise((r) => (tx.oncomplete = r));
    db.close();
  }, T('2026-11-30T10:00:00-08:00'));
  await page.reload();
  await goTab(page, 'timeline');
}

async function hideItem(page: Page, id: string) {
  await page.evaluate(async (itemId) => {
    const db = await new Promise<IDBDatabase>((res, rej) => { const r = indexedDB.open('retranslate-timeline'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const tx = db.transaction('overrides', 'readwrite');
    tx.objectStore('overrides').put({ id: itemId, hidden: true });
    await new Promise((r) => (tx.oncomplete = r));
    db.close();
  }, id);
}

/** Moves an entry into the trash store the way lib/trash.ts does (same row plus deletedAt and purgeAt, one transaction). */
async function trashEntry(page: Page, id: string) {
  await page.evaluate(async (entryId) => {
    const db = await new Promise<IDBDatabase>((res, rej) => { const r = indexedDB.open('retranslate'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const tx = db.transaction(['entries', 'trash'], 'readwrite');
    const g = tx.objectStore('entries').get(entryId);
    g.onsuccess = () => {
      tx.objectStore('trash').put({ ...g.result, deletedAt: Date.now(), purgeAt: Date.now() + 7 * 86_400_000 });
      tx.objectStore('entries').delete(entryId);
    };
    await new Promise((r) => (tx.oncomplete = r));
    db.close();
  }, id);
}

async function openSheet(page: Page) {
  const sheet = page.getByTestId('tl-share-sheet');
  if (!(await sheet.isVisible())) await page.getByTestId('tl-share-open').click();
  await expect(sheet).toBeVisible();
  return sheet;
}

/** Creates a synced share with a passcode and returns its viewer URL. */
async function createShare(page: Page, title: string) {
  const sheet = await openSheet(page);
  const sync = sheet.getByTestId('tl-sync-share');
  await sync.getByTestId('tl-sync-share-title').getByRole('textbox').fill(title);
  await sync.getByTestId('tl-sync-share-pass').getByRole('textbox').fill(PASS);
  await sync.getByTestId('tl-sync-share-create').click();
  const row = sync.getByTestId('tl-sync-share-row').filter({ hasText: title });
  await expect(row).toBeVisible({ timeout: 60_000 });
  const c = await cfg();
  const q = JSON.parse(aws('dynamodb', 'scan', '--table-name', c.shareSyncTable, '--filter-expression', '#t = :t', '--expression-attribute-names', '{"#t":"title"}', '--expression-attribute-values', JSON.stringify({ ':t': { S: title } }), '--output', 'json'));
  const id = q.Items[0].byShareId.S as string;
  created.push(id);
  return { id, url: `${BASE}/#/shared/${id}`, sync, row };
}

async function viewer(page: Page, url: string) {
  await page.goto(url);
  await page.getByTestId('shared-pass-input').getByRole('textbox').fill(PASS);
  await page.getByTestId('shared-pass-submit').click();
  await expect(page.getByTestId('shared-app')).toBeVisible({ timeout: 30_000 });
}

test('US334 同期するReadOnly共有: パスコードは必須で、閲覧画面はReadOnlyと最終同期日時を出し、操作の入口が無い', async ({ page, browser }) => {
  await seed(page);
  const sheet = await openSheet(page);
  const sync = sheet.getByTestId('tl-sync-share');
  await sync.getByTestId('tl-sync-share-title').getByRole('textbox').fill('qa-ss-pass-required');
  await expect(sync.getByTestId('tl-sync-share-create')).toBeDisabled(); // パスコード無しでは作れない
  const { url } = await createShare(page, 'qa-ss-title-1');
  const ctx = await browser.newContext(); // 認証なしの別の閲覧者
  const v = await ctx.newPage();
  await v.goto(url);
  await expect(v.getByTestId('shared-gate')).toBeVisible();
  await v.getByTestId('shared-pass-input').getByRole('textbox').fill('wrong-pass');
  await v.getByTestId('shared-pass-submit').click();
  await expect(v.getByTestId('shared-pass-error')).toBeVisible();
  await v.getByTestId('shared-pass-input').getByRole('textbox').fill(PASS);
  await v.getByTestId('shared-pass-submit').click();
  await expect(v.getByTestId('shared-banner')).toContainText('ReadOnlyの共有です');
  await expect(v.getByTestId('shared-banner')).toContainText('最終同期');
  await expect(v.getByText('qa-ss-keep')).toBeVisible();
  await expect(v.getByRole('button', { name: /非表示|削除|ごみ箱|編集|同期|共有を/ })).toHaveCount(0);
  await shot(v, 'sharesync-viewer');
  await ctx.close();
});

test('US335 非表示にした項目は、同期のあとで閲覧画面から消える。同期するまでは前回の内容のまま', async ({ page, browser }) => {
  await seed(page);
  const { url, sync } = await createShare(page, 'qa-ss-title-2');
  const ctx = await browser.newContext();
  const v = await ctx.newPage();
  await viewer(v, url);
  await expect(v.getByText('qa-ss-hide')).toBeVisible();
  await hideItem(page, 'entry:qa-ss-hide');
  await v.reload();
  await v.getByTestId('shared-pass-input').getByRole('textbox').fill(PASS);
  await v.getByTestId('shared-pass-submit').click();
  await expect(v.getByText('qa-ss-hide')).toBeVisible(); // 未同期の変更は反映されない
  await sync.getByTestId('tl-sync-share-sync').click();
  await expect(sync.getByTestId('tl-sync-share-status')).not.toContainText('更新されていません', { timeout: 60_000 });
  await v.reload();
  await v.getByTestId('shared-pass-input').getByRole('textbox').fill(PASS);
  await v.getByTestId('shared-pass-submit').click();
  await expect(v.getByText('qa-ss-keep')).toBeVisible();
  await expect(v.getByText('qa-ss-hide')).toHaveCount(0);
  await ctx.close();
});

test('US336 ごみ箱に入れた写真は、同期のあとで閲覧画面から消える', async ({ page, browser }) => {
  await seed(page);
  const { url, sync } = await createShare(page, 'qa-ss-title-3');
  const ctx = await browser.newContext();
  const v = await ctx.newPage();
  await viewer(v, url);
  await expect(v.getByText('qa-ss-photo')).toBeVisible();
  await trashEntry(page, 'qa-ss-photo');
  await sync.getByTestId('tl-sync-share-sync').click();
  await expect(sync.getByTestId('tl-sync-share-status')).not.toContainText('更新されていません', { timeout: 60_000 });
  await v.reload();
  await v.getByTestId('shared-pass-input').getByRole('textbox').fill(PASS);
  await v.getByTestId('shared-pass-submit').click();
  await expect(v.getByText('qa-ss-keep')).toBeVisible();
  await expect(v.getByText('qa-ss-photo')).toHaveCount(0);
  await ctx.close();
});

test('US337 共有を取り消すと閲覧画面は読めなくなる', async ({ page, browser }) => {
  await seed(page);
  const { url, row } = await createShare(page, 'qa-ss-title-4');
  await row.getByTestId('tl-sync-share-revoke').click();
  await page.getByRole('button', { name: '取り消す' }).last().click();
  const ctx = await browser.newContext();
  const v = await ctx.newPage();
  await v.goto(url);
  await v.getByTestId('shared-pass-input').getByRole('textbox').fill(PASS);
  await v.getByTestId('shared-pass-submit').click();
  await expect(v.getByText('取り消されています')).toBeVisible({ timeout: 30_000 });
  await ctx.close();
});

test('US338 AI用トークンは共有とは別に取り消せ、AI用の Markdown は非表示を含まない', async ({ page }) => {
  await seed(page);
  await hideItem(page, 'entry:qa-ss-hide');
  const { id, row, sync } = await createShare(page, 'qa-ss-title-5');
  await sync.getByTestId('tl-sync-share-sync').click();
  await row.getByTestId('tl-sync-ai-label').getByRole('textbox').fill('qa-kiro');
  await row.getByTestId('tl-sync-ai-mint').click();
  const aiUrl = (await row.getByTestId('tl-sync-ai-url').textContent())!.trim();
  expect(aiUrl).toContain('/share-sync-api/ai/rts_');
  expect(aiUrl).not.toContain(PASS); // パスコードは URL に入れない
  const idx = await fetch(aiUrl);
  expect(idx.headers.get('cache-control')).toContain('no-store');
  const text = await idx.text();
  expect(text).toContain('Notice:');
  expect(text).toContain('最終同期');
  const day = await fetch(aiUrl.replace('llms.txt', 'day/2026-11-30.md')).then((r) => r.text());
  expect(day).toContain('qa-ss-keep');
  expect(day).not.toContain('qa-ss-hide'); // 非表示は AI にも見せない
  await row.getByTestId('tl-sync-ai-revoke').click();
  const after = await fetch(aiUrl).then((r) => r.text());
  expect(after).toContain('取り消されています');
  // 人間の共有は残っている
  const rec = JSON.parse(aws('dynamodb', 'query', '--table-name', (await cfg()).shareSyncTable, '--index-name', 'byShareId', '--key-condition-expression', 'byShareId = :id', '--expression-attribute-values', JSON.stringify({ ':id': { S: id } }), '--output', 'json')).Items[0];
  expect(rec.revoked.BOOL).toBe(false);
});
