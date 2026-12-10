import { expect, type Page, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { clearBackup, goTab, shot, storeCount, trackBackup } from './helpers';

// Issue #16 phase 3: hands-on labs and shots (IndexedDB retranslate-handson) are part of the cloud backup.
// US294 restore after wiping only the hands-on DB, US295 restore never overwrites, US296 old backup without the key,
// US297 deleted shots' blobs are cleaned up but the phone-to-PC inbox objects are left alone.

const LAB = 'h16-lab1';
const bytesOf = (seed: number) => Array.from({ length: 1500 }, (_, i) => (i * seed) % 251);

/** Writes the hands-on DB the way the app does (same names and stores), so the test needs no UI capture. */
const seed = (page: Page) =>
  page.evaluate(async ({ lab, a, b }) => {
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
    const tx = d.transaction(['labs', 'shots'], 'readwrite');
    tx.objectStore('labs').put({ id: lab, title: 'H16 ラボ', startedAt: 1000, updatedAt: 2000, note: '最初のメモ' });
    tx.objectStore('shots').put({ id: 'h16-s1', labId: lab, at: 1100, image: new Blob([new Uint8Array(a)], { type: 'image/jpeg' }), thumb: new Blob([new Uint8Array(a.slice(0, 200))], { type: 'image/jpeg' }), ocrText: 'Create a bucket', note: '手順1', source: 'pc', stepNo: 1 });
    tx.objectStore('shots').put({ id: 'h16-s2', labId: lab, at: 1200, image: new Blob([new Uint8Array(b)], { type: 'image/jpeg' }), thumb: new Blob([new Uint8Array(b.slice(0, 100))], { type: 'image/jpeg' }), ocrText: 'Upload the file', source: 'phone' });
    await new Promise((r) => (tx.oncomplete = r));
    d.close();
  }, { lab: LAB, a: bytesOf(7), b: bytesOf(11) });

type Dump = { labs: { id: string; title: string; note?: string }[]; shots: { id: string; ocrText: string; note?: string; source: string; stepNo?: number; image: { size: number; sum: number; type: string }; thumb: { size: number } }[] };
const dump = (page: Page): Promise<Dump> =>
  page.evaluate(async () => {
    const d = await new Promise<IDBDatabase>((res, rej) => { const r = indexedDB.open('retranslate-handson', 1); r.onupgradeneeded = () => { const x = r.result; if (!x.objectStoreNames.contains('labs')) x.createObjectStore('labs', { keyPath: 'id' }); if (!x.objectStoreNames.contains('shots')) x.createObjectStore('shots', { keyPath: 'id' }).createIndex('labId', 'labId'); }; r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const all = <T,>(s: string) => new Promise<T[]>((res) => { const q = d.transaction(s).objectStore(s).getAll(); q.onsuccess = () => res(q.result as T[]); });
    const labs = await all<{ id: string; title: string; note?: string }>('labs');
    const raw = await all<Record<string, any>>('shots');
    const shots = [];
    for (const s of raw.sort((x, y) => x.at - y.at)) {
      const u = new Uint8Array(await s.image.arrayBuffer());
      shots.push({ id: s.id, ocrText: s.ocrText, note: s.note, source: s.source, stepNo: s.stepNo, image: { size: u.length, sum: u.reduce((p: number, c: number) => p + c, 0), type: s.image.type }, thumb: { size: s.thumb.size } });
    }
    d.close();
    return { labs, shots };
  });

/** Edits the stored rows like the user would (OCR text, note, lab title), or removes a shot. */
const edit = (page: Page, what: 'localEdit' | 'deleteS2') =>
  page.evaluate(async (w) => {
    const d = await new Promise<IDBDatabase>((res, rej) => { const r = indexedDB.open('retranslate-handson', 1); r.onupgradeneeded = () => { const x = r.result; if (!x.objectStoreNames.contains('labs')) x.createObjectStore('labs', { keyPath: 'id' }); if (!x.objectStoreNames.contains('shots')) x.createObjectStore('shots', { keyPath: 'id' }).createIndex('labId', 'labId'); }; r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const tx = d.transaction(['labs', 'shots'], 'readwrite');
    if (w === 'localEdit') {
      const g = tx.objectStore('shots').get('h16-s1');
      g.onsuccess = () => tx.objectStore('shots').put({ ...g.result, ocrText: 'EDITED ON THIS PHONE', note: 'ローカルのメモ' });
      const l = tx.objectStore('labs').get('h16-lab1');
      l.onsuccess = () => tx.objectStore('labs').put({ ...l.result, title: 'ローカルで改名' });
    } else tx.objectStore('shots').delete('h16-s2');
    await new Promise((r) => (tx.oncomplete = r));
    d.close();
  }, what);

/** Like "clear site data", but only for the hands-on DB. */
const wipeHandson = (page: Page) =>
  page.evaluate(() => new Promise((res) => { const r = indexedDB.deleteDatabase('retranslate-handson'); r.onsuccess = r.onerror = r.onblocked = () => res(null); }));

const openData = async (page: Page) => {
  await page.goto('/');
  await goTab(page, 'data');
  await expect(page.getByTestId('backup-box')).toBeVisible();
};
const backupNow = async (page: Page) => {
  const before = await page.getByTestId('backup-last').textContent();
  await page.getByTestId('backup-now').click();
  await expect(page.getByTestId('backup-last')).not.toHaveText(before ?? '', { timeout: 60_000 });
  await expect(page.getByTestId('backup-last')).not.toContainText('まだありません');
};
const restore = async (page: Page) => {
  await page.getByTestId('backup-restore').click();
  await page.getByRole('alertdialog').getByRole('button', { name: '復元する' }).click();
};

let backups = new Set<string>();
test.beforeEach(({ page }) => { backups = trackBackup(page); });
test.afterEach(async ({ page }) => {
  await wipeHandson(page).catch(() => undefined);
  clearBackup(backups);
});

test('US294 ハンズオンの記録をバックアップし、ハンズオンの端末データだけ消しても、復元で画像と文字ごと戻る', async ({ page }) => {
  await openData(page);
  await seed(page);
  const before = await dump(page);
  expect(before.labs).toHaveLength(1);
  expect(before.shots).toHaveLength(2);

  await backupNow(page);
  // The summary lists the hands-on counts.
  await expect(page.getByTestId('backup-remote')).toContainText('ハンズオン 1 件 (画面 2 枚)', { timeout: 30_000 });
  await expect(page.getByTestId('backup-remote')).toContainText('写真 0 枚'); // hands-on images are not counted as photos
  await shot(page, '294-handson-backup-done');

  await wipeHandson(page);
  await page.reload();
  await goTab(page, 'data');
  await expect(page.getByTestId('backup-remote')).toContainText('ハンズオン 1 件', { timeout: 30_000 });
  await restore(page);
  await expect.poll(async () => (await dump(page)).shots.length, { timeout: 60_000 }).toBe(2);
  expect(await dump(page)).toEqual(before);
  await shot(page, '294-handson-restored');
});

test('US295 復元は今ある行を上書きしない (端末で直したメモ・OCR・題名は残り、消した画面だけ戻る)', async ({ page }) => {
  await openData(page);
  await seed(page);
  await backupNow(page);
  await edit(page, 'localEdit');
  await edit(page, 'deleteS2');
  expect((await dump(page)).shots.map((s) => s.id)).toEqual(['h16-s1']);

  await restore(page);
  await expect.poll(async () => (await dump(page)).shots.length, { timeout: 60_000 }).toBe(2);
  const after = await dump(page);
  expect(after.labs).toHaveLength(1);
  expect(after.labs[0].title).toBe('ローカルで改名');
  const s1 = after.shots.find((s) => s.id === 'h16-s1')!;
  expect(s1.ocrText).toBe('EDITED ON THIS PHONE');
  expect(s1.note).toBe('ローカルのメモ');
  const s2 = after.shots.find((s) => s.id === 'h16-s2')!;
  expect(s2.ocrText).toBe('Upload the file');
  expect(s2.source).toBe('phone');
  expect(s2.image.size).toBe(1500);
});

test('US296 ハンズオンのキーが無い古いバックアップも、今までどおり復元できる', async ({ page }) => {
  await openData(page);
  await goTab(page, 'memo');
  await expect.poll(() => storeCount(page, 'reports')).toBeGreaterThanOrEqual(0);
  await page.evaluate(async () => {
    const d = await new Promise<IDBDatabase>((res, rej) => { const r = indexedDB.open('retranslate'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const tx = d.transaction('reports', 'readwrite');
    tx.objectStore('reports').put({ id: 'h16-r1', title: 'H16 旧形式', createdAt: 1, updatedAt: 2 });
    await new Promise((r) => (tx.oncomplete = r));
  });
  await seed(page);
  await goTab(page, 'data');
  await backupNow(page);

  // Rewrite the stored data.json as an older app would have written it (no `handson` key).
  const prefix = [...backups][0];
  const dir = mkdtempSync(path.join(tmpdir(), 'h16-'));
  const f = path.join(dir, 'data.json');
  execFileSync('aws', ['s3', 'cp', `${prefix}data.json`, f, '--only-show-errors']);
  const json = JSON.parse(readFileSync(f, 'utf8'));
  expect(json.handson?.labs).toHaveLength(1);
  delete json.handson;
  writeFileSync(f, JSON.stringify(json));
  execFileSync('aws', ['s3', 'cp', f, `${prefix}data.json`, '--content-type', 'application/json', '--only-show-errors']);

  // Wipe everything (the shared DB reports, and the hands-on DB), then restore.
  await wipeHandson(page);
  await page.evaluate(() => new Promise((res) => { const r = indexedDB.deleteDatabase('retranslate'); r.onsuccess = r.onerror = r.onblocked = () => res(null); }));
  await page.reload();
  await goTab(page, 'data');
  await expect(page.getByTestId('backup-remote')).toContainText('写真', { timeout: 30_000 });
  await expect(page.getByTestId('backup-remote')).not.toContainText('ハンズオン');
  await restore(page);
  await expect.poll(() => storeCount(page, 'reports'), { timeout: 60_000 }).toBeGreaterThanOrEqual(1);
  expect(await page.evaluate(async () => (await indexedDB.databases()).some((d) => d.name === 'retranslate-handson'))).toBe(false);
  await shot(page, '296-old-backup-restored');
});

test('US297 消した画面の写真データだけがクラウドから消え、スマホ→PC の受け渡し (inbox) は消えない', async ({ page }) => {
  await openData(page);
  await seed(page);
  await backupNow(page);
  const prefix = [...backups][0];
  const ls = () => execFileSync('aws', ['s3', 'ls', prefix, '--recursive'], { encoding: 'utf8' });
  expect(ls()).toContain('blobs/handson/h16-s2/image');
  expect(ls()).toContain('blobs/handson/h16-s2/thumb');

  // A hand-off object from the phone: lives under handson/inbox/, which the backup must never touch.
  const dir = mkdtempSync(path.join(tmpdir(), 'h16-'));
  const inbox = path.join(dir, 'x.json');
  writeFileSync(inbox, '{"id":"h16-inbox"}');
  execFileSync('aws', ['s3', 'cp', inbox, `${prefix}handson/inbox/h16-inbox.json`, '--only-show-errors']);

  await edit(page, 'deleteS2');
  await backupNow(page);
  await expect.poll(() => ls(), { timeout: 30_000 }).not.toContain('blobs/handson/h16-s2/');
  const after = ls();
  expect(after).toContain('blobs/handson/h16-s1/image');
  expect(after).toContain('handson/inbox/h16-inbox.json');
  expect(after).toContain('data.json');
  await expect(page.getByTestId('backup-remote')).toContainText('ハンズオン 1 件 (画面 1 枚)', { timeout: 30_000 });
});

test('US302b Navigator の回答 (navigator 欄) も、バックアップ→ハンズオンの端末データを消す→復元で戻る', async ({ page }) => {
  await openData(page);
  await seed(page);
  const nav = { kind: 'error', question: 'AccessDenied [アカウントID]', answer: '権限を確認します [1]。', sources: [{ n: 1, url: 'https://docs.aws.amazon.com/IAM/latest/UserGuide/x.html', title: 'IAM' }], grounded: true, at: 1234 };
  await page.evaluate(async (n) => {
    const d = await new Promise<IDBDatabase>((res, rej) => { const r = indexedDB.open('retranslate-handson', 1); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const tx = d.transaction('shots', 'readwrite');
    const g = tx.objectStore('shots').get('h16-s1');
    g.onsuccess = () => tx.objectStore('shots').put({ ...g.result, navigator: n });
    await new Promise((r) => (tx.oncomplete = r));
    d.close();
  }, nav);
  const navOf = (id: string) => page.evaluate(async (i) => {
    const d = await new Promise<IDBDatabase>((res, rej) => { const r = indexedDB.open('retranslate-handson', 1); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const v = await new Promise<{ navigator?: unknown }>((res) => { const q = d.transaction('shots').objectStore('shots').get(i); q.onsuccess = () => res(q.result); });
    d.close();
    return v?.navigator;
  }, id);
  expect(await navOf('h16-s1')).toEqual(nav);
  await backupNow(page);
  await wipeHandson(page);
  await page.reload();
  await goTab(page, 'data');
  await expect(page.getByTestId('backup-remote')).toContainText('ハンズオン 1 件', { timeout: 30_000 });
  await restore(page);
  await expect.poll(async () => (await dump(page)).shots.length, { timeout: 60_000 }).toBe(2);
  expect(await navOf('h16-s1')).toEqual(nav);
  expect(await navOf('h16-s2')).toBeUndefined();
});
