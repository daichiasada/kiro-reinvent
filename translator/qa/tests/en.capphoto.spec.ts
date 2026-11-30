import { expect, type Page, test } from '@playwright/test';
import { checkLayout, goTab, shot, storeCount } from './helpers';

// US134-US135: 字幕を動かしたまま写真を撮る。AR の映像から切り出すので字幕は止まらない。AR がオフなら標準カメラ (ファイル選択)。

const photos = (page: Page) =>
  page.evaluate(async () => {
    const d = await new Promise<IDBDatabase>((res, rej) => { const q = indexedDB.open('retranslate'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    const rows = await new Promise<{ photo: Blob; caption: string; at: number; kind: string }[]>((res) => { const q = d.transaction('entries').objectStore('entries').getAll(); q.onsuccess = () => res(q.result); });
    const out = [];
    for (const e of rows.filter((r) => r.kind === 'photo').sort((a, b) => a.at - b.at)) {
      const bmp = await createImageBitmap(e.photo);
      out.push({ type: e.photo.type, size: e.photo.size, w: bmp.width, h: bmp.height, caption: e.caption, at: e.at });
    }
    d.close();
    return out;
  });
const ops = (page: Page) =>
  page.evaluate(async () => {
    const d = await new Promise<IDBDatabase>((res, rej) => { const q = indexedDB.open('retranslate-oplog'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    const rows = await new Promise<{ kind: string; data: { photoIds?: string[] } }[]>((res) => { const q = d.transaction('ops').objectStore('ops').getAll(); q.onsuccess = () => res(q.result); });
    d.close();
    return rows.filter((r) => r.kind === 'captions').map((r) => r.data.photoIds ?? []);
  });

test('US134 字幕中に写真を撮ると、字幕は続き、写真が字幕の記録に付いてタイムラインから開ける', async ({ page }) => {
  await page.goto('/');
  await goTab(page, 'subs');
  await expect(page.getByTestId('cap-photo')).toBeVisible();
  await page.getByTestId('cap-toggle').click();
  await expect(page.locator('.status')).toHaveText(/LIVE/);
  await expect(page.locator('.sub-line:not(.partial) .ja').first()).toContainText(/[ぁ-んァ-ン一-龥]/, { timeout: 40_000 });
  await expect(page.locator('video.bg-video')).toBeVisible();
  await expect.poll(() => page.evaluate(() => (document.querySelector('video.bg-video') as HTMLVideoElement)?.videoWidth)).toBeGreaterThan(0);

  const before = await page.locator('.sub-line').count();
  await page.getByTestId('cap-photo').click();
  await expect(page.getByTestId('cap-photo-status')).toContainText('この字幕の記録に付けました');
  await expect(page.getByTestId('cap-photo-thumb')).toBeVisible();
  await expect(page.getByTestId('cap-photo-count')).toHaveText('1');
  await page.getByTestId('cap-photo').click();
  await expect(page.getByTestId('cap-photo-count')).toHaveText('2');
  await shot(page, '134-cap-photo');
  await checkLayout(page, 'cap-photo');
  // 撮っても LIVE のまま (マイクは止まらない)。
  await expect(page.locator('.status')).toHaveText(/LIVE/);
  expect(await page.locator('.sub-line').count()).toBeGreaterThanOrEqual(before);

  await expect.poll(() => storeCount(page, 'entries')).toBe(2);
  const ph = await photos(page);
  expect(ph).toHaveLength(2);
  for (const p of ph) {
    expect(p.type).toBe('image/jpeg');
    expect(p.size).toBeGreaterThan(3_000);
    expect(Math.max(p.w, p.h)).toBeLessThanOrEqual(1920);
    expect(p.caption).toMatch(/^字幕/);
  }

  await page.getByTestId('cap-toggle').click();
  await expect(page.locator('.status')).toHaveText('停止中');
  await expect.poll(async () => (await ops(page)).flat().length).toBe(2);

  await goTab(page, 'timeline');
  await page.getByTestId('tl-filter-usage').click();
  const item = page.getByTestId('tl-item').filter({ hasText: '字幕で聞いた' }).first();
  await expect(item).toContainText('写真 2 枚');
  await item.getByRole('button').first().click();
  await expect(page.getByTestId('tl-op-open-photo')).toHaveCount(2);
  await shot(page, '134-cap-photo-timeline');
  await page.getByTestId('tl-op-open-photo').first().click();
  await expect(page.getByRole('dialog', { name: '詳細' })).toContainText(/字幕|写真/);
});

test('US135 AR がオフのときは標準カメラ (ファイル選択) で撮り、メモに保存する。字幕を動かしていなければ記録には付けない', async ({ page }) => {
  await page.goto('/');
  await goTab(page, 'subs');
  await page.getByTestId('cap-ar').click();
  await expect(page.locator('video.bg-video')).toHaveCount(0);
  const chooser = page.waitForEvent('filechooser');
  await page.getByTestId('cap-photo').click();
  const fc = await chooser;
  // A 3000x2000 JPEG made in the page, saved to bytes: checks the downscale to 1920 as well.
  const bytes = await page.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 3000; c.height = 2000;
    const g = c.getContext('2d')!;
    const grad = g.createLinearGradient(0, 0, 3000, 2000); grad.addColorStop(0, '#246'); grad.addColorStop(1, '#fc8');
    g.fillStyle = grad; g.fillRect(0, 0, 3000, 2000);
    g.fillStyle = '#fff'; g.font = '200px sans-serif'; g.fillText('Slide 12', 300, 1000);
    const b = await new Promise<Blob>((r) => c.toBlob((x) => r(x!), 'image/jpeg', 0.9));
    return [...new Uint8Array(await b.arrayBuffer())];
  });
  await fc.setFiles({ name: 'slide.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(bytes) });
  await expect(page.getByTestId('cap-photo-status')).toContainText('写真をメモに保存しました');
  await expect.poll(() => storeCount(page, 'entries')).toBe(1);
  const [p] = await photos(page);
  expect(p.type).toBe('image/jpeg');
  expect(Math.max(p.w, p.h)).toBe(1920);
  expect(p.caption).toBe('字幕タブで撮影');
  await expect(page.getByTestId('cap-photo-count')).toHaveCount(0);
});
