import { expect, type Page, test } from '@playwright/test';
import { clearBackup, goTab, shot, storeCount, trackBackup } from './helpers';

// US125: opt-in cloud backup of the on-device data and restore after the browser data is cleared.

const seed = (page: Page) =>
  page.evaluate(async () => {
    const open = () => new Promise<IDBDatabase>((res, rej) => { const r = indexedDB.open('retranslate'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const d = await open();
    const bytes = new Uint8Array(2048).map((_, i) => i % 251);
    const tx = d.transaction(['reports', 'entries'], 'readwrite');
    tx.objectStore('reports').put({ id: 'bk-r1', title: 'バックアップ試験', createdAt: 1, updatedAt: 2 });
    tx.objectStore('entries').put({ id: 'bk-e1', reportId: 'bk-r1', at: 3, kind: 'photo', photo: new Blob([bytes], { type: 'image/jpeg' }), caption: 'テスト写真' });
    tx.objectStore('entries').put({ id: 'bk-e2', reportId: 'bk-r1', at: 4, kind: 'text', text: 'メモ本文' });
    await new Promise((r) => (tx.oncomplete = r));
  });

const photo = (page: Page) =>
  page.evaluate(async () => {
    const d = await new Promise<IDBDatabase>((res, rej) => { const r = indexedDB.open('retranslate'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const e = await new Promise<{ photo: Blob; caption: string } | undefined>((res) => { const q = d.transaction('entries').objectStore('entries').get('bk-e1'); q.onsuccess = () => res(q.result); });
    if (!e) return null;
    const b = new Uint8Array(await e.photo.arrayBuffer());
    return { type: e.photo.type, size: b.length, sum: b.reduce((a, x) => a + x, 0), caption: e.caption };
  });

// Wipes every database the app uses, like "clear site data".
const wipe = (page: Page) =>
  page.evaluate(async () => {
    for (const n of ['retranslate', 'retranslate-timeline', 'retranslate-oplog']) {
      await new Promise((res) => { const r = indexedDB.deleteDatabase(n); r.onsuccess = r.onerror = r.onblocked = () => res(null); });
    }
  });

// Each test leaves a real backup in the test user's prefix; remove it so the next test (or run) starts from no backup.
let backups = new Set<string>();
test.beforeEach(({ page }) => { backups = trackBackup(page); });
test.afterEach(() => clearBackup(backups));

test('US125 クラウドバックアップ: バックアップ後にデータを消しても、復元で写真ごと戻る', async ({ page }) => {
  await page.goto('/');
  await goTab(page, 'memo'); // the app opens (and creates) the shared DB
  await expect.poll(() => page.evaluate(async () => (await indexedDB.databases()).some((d) => d.name === 'retranslate'))).toBe(true);
  await expect.poll(() => storeCount(page, 'reports')).toBeGreaterThanOrEqual(0);
  await seed(page);
  const before = await photo(page);
  expect(before?.size).toBe(2048);

  await goTab(page, 'data');
  const box = page.getByTestId('backup-box');
  await expect(box).toBeVisible();
  await expect(page.getByTestId('backup-auto')).toBeVisible();
  await page.getByTestId('backup-now').click();
  await expect(page.getByTestId('backup-last')).not.toContainText('まだありません', { timeout: 60_000 });
  await expect(page.getByTestId('backup-remote')).toContainText('写真 1 枚', { timeout: 30_000 });
  await shot(page, '125-backup-done');

  // The cloud copy is readable by nobody else: another identity's prefix is denied (checked in the infra review, not here).
  await wipe(page);
  await page.reload();
  await goTab(page, 'data');
  await expect.poll(() => storeCount(page, 'entries')).toBe(0);
  await expect(page.getByTestId('backup-remote')).toContainText('写真 1 枚', { timeout: 30_000 });
  await page.getByTestId('backup-restore').click();
  await page.getByRole('alertdialog').getByRole('button', { name: '復元する' }).click();
  await expect.poll(() => storeCount(page, 'entries'), { timeout: 60_000 }).toBe(2);
  const after = await photo(page);
  expect(after).toEqual(before);
  await shot(page, '125-backup-restored');

  // Restoring again changes nothing (it only adds what is missing).
  await page.getByTestId('backup-restore').click();
  await page.getByRole('alertdialog').getByRole('button', { name: '復元する' }).click();
  await expect.poll(() => storeCount(page, 'entries')).toBe(2);
});

// Issue #25 fix round: a crop replaces the picture under the same entry id. The backup must upload it again even when the
// byte size is unchanged, and must keep the pre-crop original (photoOriginal) as its own object so 元に戻す survives a restore.
test('US184 バックアップ: 同じサイズのトリミングでも再アップロードされ、元の写真も復元で戻る', async ({ page }) => {
  await page.goto('/');
  await goTab(page, 'memo');
  await expect.poll(() => page.evaluate(async () => (await indexedDB.databases()).some((d) => d.name === 'retranslate'))).toBe(true);
  await expect.poll(() => storeCount(page, 'reports')).toBeGreaterThanOrEqual(0);
  const put = (rows: Record<string, unknown>) =>
    page.evaluate(async (r) => {
      const d = await new Promise<IDBDatabase>((res, rej) => { const q = indexedDB.open('retranslate'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
      const mk = (k: number) => new Blob([new Uint8Array(2048).map((_, i) => (i * k) % 251)], { type: 'image/jpeg' });
      const tx = d.transaction(['reports', 'entries'], 'readwrite');
      tx.objectStore('reports').put({ id: 'bk-r3', title: 'バックアップ試験3', createdAt: 1, updatedAt: 2 });
      tx.objectStore('entries').put({ id: 'bk-e3', reportId: 'bk-r3', at: 3, kind: 'photo', caption: 'トリミング試験', ...(r.cropped ? { photo: mk(7), photoOriginal: mk(3), rev: 1 } : { photo: mk(3) }) });
      await new Promise((res) => (tx.oncomplete = res));
    }, rows);
  const sums = (page: Page) =>
    page.evaluate(async () => {
      const d = await new Promise<IDBDatabase>((res, rej) => { const q = indexedDB.open('retranslate'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
      const e = await new Promise<{ photo: Blob; photoOriginal?: Blob; rev?: number } | undefined>((res) => { const q = d.transaction('entries').objectStore('entries').get('bk-e3'); q.onsuccess = () => res(q.result); });
      const sum = async (b?: Blob) => (b ? new Uint8Array(await b.arrayBuffer()).reduce((a, x) => a + x, 0) : null);
      return e ? { photo: await sum(e.photo), size: e.photo.size, original: await sum(e.photoOriginal), originalSize: e.photoOriginal?.size ?? null, rev: e.rev ?? 0 } : null;
    });
  const backup = async () => {
    const last = await page.getByTestId('backup-last').textContent();
    // backup-last shows whole seconds; two quick backups can land in the same second and show the same text.
    await page.waitForTimeout(1_100);
    await page.getByTestId('backup-now').click();
    await expect(page.getByTestId('backup-last')).not.toHaveText(last!, { timeout: 60_000 });
  };

  await put({ cropped: false });
  const uncropped = await sums(page);
  await goTab(page, 'data');
  await expect(page.getByTestId('backup-box')).toBeVisible();
  await backup();

  // The crop: same byte size (2048), different bytes, original kept.
  await put({ cropped: true });
  const cropped = await sums(page);
  expect(cropped!.size).toBe(uncropped!.size);
  expect(cropped!.photo).not.toBe(uncropped!.photo);
  expect(cropped!.original).toBe(uncropped!.photo);
  await backup();
  await expect(page.getByTestId('backup-remote')).toContainText('写真 1 枚', { timeout: 30_000 }); // the kept original is not counted as another photo

  await wipe(page);
  await page.reload();
  await goTab(page, 'data');
  await expect.poll(() => storeCount(page, 'entries')).toBe(0);
  await expect(page.getByTestId('backup-remote')).toContainText('写真 1 枚', { timeout: 30_000 });
  await page.getByTestId('backup-restore').click();
  await page.getByRole('alertdialog').getByRole('button', { name: '復元する' }).click();
  await expect.poll(() => storeCount(page, 'entries'), { timeout: 60_000 }).toBe(1);
  expect(await sums(page), 'the cropped picture (not the stale pre-crop upload) and the original both come back').toEqual(cropped);
});
