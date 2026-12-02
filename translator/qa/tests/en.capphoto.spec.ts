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
  // Issue #25 (replaces the Issue #1 review-before-keeping step): a photo is saved at once, no review/crop screen.
  await page.getByTestId('cap-photo').click();
  await expect(page.getByTestId('cap-review')).toHaveCount(0);
  await expect(page.locator('.status')).toHaveText(/LIVE/);
  await expect(page.getByTestId('cap-photo-status')).toContainText('この字幕の記録に付けました');
  await expect(page.getByTestId('cap-photo-thumb')).toBeVisible();
  await expect(page.getByTestId('cap-photo-count')).toHaveText('1');
  await page.getByTestId('cap-photo').click();
  await expect(page.getByTestId('cap-photo-count')).toHaveText('2');
  await expect(page.getByTestId('cap-review')).toHaveCount(0);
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
  await expect(page.getByTestId('cap-review')).toHaveCount(0); // Issue #25: the system-camera photo is saved at once too
  await expect.poll(() => storeCount(page, 'entries')).toBe(1);
  const [p] = await photos(page);
  expect(p.type).toBe('image/jpeg');
  expect(Math.max(p.w, p.h)).toBe(1920);
  expect(p.caption).toBe('字幕タブで撮影');
  await expect(page.getByTestId('cap-photo-count')).toHaveCount(0);
});

const entryRows = (page: Page) =>
  page.evaluate(async () => {
    const d = await new Promise<IDBDatabase>((res, rej) => { const q = indexedDB.open('retranslate'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    const rows = await new Promise<{ id: string; at: number; caption: string; reportId: string; photo: Blob }[]>((res) => { const q = d.transaction('entries').objectStore('entries').getAll(); q.onsuccess = () => res(q.result); });
    const out = [];
    for (const e of rows) { const b = await createImageBitmap(e.photo); out.push({ id: e.id, at: e.at, caption: e.caption, reportId: e.reportId, size: e.photo.size, w: b.width, h: b.height }); }
    d.close();
    return out;
  });

/** Drags the crop box's se corner inward (real pointer path) so the crop is no longer the full frame. */
async function dragCrop(page: Page) {
  // The crop screen starts the OCR overlay on its own; wait for it to settle and go back to the crop box.
  const tr = page.getByTestId('cap-review-translate');
  await expect(tr).not.toContainText('読み取り中', { timeout: 30_000 });
  if ((await tr.textContent())?.includes('切り出しに戻る')) await tr.click();
  await expect(page.getByTestId('crop-box')).toBeVisible();
  const box = (await page.getByTestId('crop-handle-se').boundingBox())!;
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx - 80, cy - 80, { steps: 15 });
  await page.mouse.up();
}

test('US138 撮った写真はその場では切り出さず、あとからトリミングできる。範囲を選んでも id・時刻・字幕メモは変わらない。英語の自動訳も使える', async ({ page }) => {
  await page.goto('/');
  await goTab(page, 'subs');
  await page.getByTestId('cap-toggle').click();
  await expect(page.locator('.status')).toHaveText(/LIVE/);
  await expect.poll(() => page.evaluate(() => (document.querySelector('video.bg-video') as HTMLVideoElement)?.videoWidth)).toBeGreaterThan(0);
  await page.getByTestId('cap-photo').click();
  await expect(page.getByTestId('cap-photo-count')).toHaveText('1');
  await expect(page.getByTestId('cap-review')).toHaveCount(0);
  const [before] = await entryRows(page);

  // The saved toast offers トリミング right away (optional); it opens the same crop screen.
  await page.getByTestId('cap-toast-crop').click();
  await expect(page.getByTestId('cap-review')).toBeVisible();
  await expect(page.getByTestId('cap-review-retake')).toHaveCount(0);
  // Cancelling changes nothing.
  await page.getByTestId('cap-review-cancel').click();
  await expect(page.getByTestId('cap-review')).toHaveCount(0);
  expect(await entryRows(page)).toEqual([before]);

  if (!(await page.getByTestId('cap-toast-crop').isVisible())) await page.getByTestId('cap-photo').click(); // the toast timed out: this one is cropped
  await page.getByTestId('cap-toast-crop').click();
  await expect(page.getByTestId('cap-review')).toBeVisible();
  // The OCR + translate overlay starts on its own, without a tap.
  await expect(page.getByTestId('cap-review-translate')).toContainText(/読み取り中|切り出しに戻る/, { timeout: 15_000 });
  await shot(page, '138-review-translated');
  await page.getByTestId('cap-review-translate').click();
  await expect(page.getByTestId('crop-box')).toBeVisible();
  await dragCrop(page);
  await expect(page.getByTestId('cap-review-save')).toContainText('切り出して保存');
  await shot(page, '138-review-cropped');

  // The corner handle also works from the keyboard (arrow keys).
  await page.getByTestId('crop-handle-nw').focus();
  const rectBefore = await page.evaluate(() => (document.querySelector('[data-testid=crop-box]') as HTMLElement).style.cssText);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowDown');
  const rectAfter = await page.evaluate(() => (document.querySelector('[data-testid=crop-box]') as HTMLElement).style.cssText);
  expect(rectAfter).not.toBe(rectBefore);

  await page.getByTestId('cap-review-save').click();
  await expect(page.getByTestId('cap-review')).toHaveCount(0);
  const rows = await entryRows(page);
  const target = rows.find((r) => r.w < before.w || r.h < before.h);
  expect(target, 'one photo was cropped').toBeTruthy();
  expect(target!.w).toBeGreaterThan(0);
  expect(target!.h).toBeGreaterThan(0);
  const orig = rows.find((r) => r.id === target!.id)!;
  expect(orig.caption).toMatch(/^字幕/);
  expect(rows.filter((r) => r.id === before.id)).toHaveLength(1); // no duplicate entry: replaced in place
  if (target!.id === before.id) { expect(target!.at).toBe(before.at); expect(target!.caption).toBe(before.caption); expect(target!.reportId).toBe(before.reportId); }
});

test('US177 あとからのトリミングが、過去の字幕・メモ・タイムラインの写真に反映される。変更しない保存とキャンセルは何も変えない', async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto('/');
  await goTab(page, 'subs');
  await page.getByTestId('cap-toggle').click();
  await expect(page.locator('.status')).toHaveText(/LIVE/);
  await expect.poll(() => page.evaluate(() => (document.querySelector('video.bg-video') as HTMLVideoElement)?.videoWidth)).toBeGreaterThan(0);
  await page.getByTestId('cap-photo').click();
  await expect(page.getByTestId('cap-photo-count')).toHaveText('1');
  await page.getByTestId('cap-toggle').click();
  await expect(page.locator('.status')).toContainText('停止中');
  const [before] = await entryRows(page);

  // 過去の字幕: cancel, then 切り出さずに保存, then crop.
  await page.getByTestId('cap-past').click();
  await page.getByTestId('cap-hist-run').click();
  await page.getByTestId('cap-hist-crop-btn').click();
  await expect(page.getByTestId('cap-review')).toBeVisible();
  await page.getByTestId('cap-review-cancel').click();
  await expect(page.getByTestId('cap-hist-photos')).toBeVisible();
  expect(await entryRows(page)).toEqual([before]);
  await page.getByTestId('cap-hist-crop-btn').click();
  await expect(page.getByTestId('cap-review-save')).toContainText('このまま保存');
  await page.getByTestId('cap-review-save').click();
  await expect(page.getByTestId('cap-hist-photos')).toBeVisible();
  expect(await entryRows(page)).toEqual([before]); // untouched bytes: full crop is a no-op
  await page.getByTestId('cap-hist-crop-btn').click();
  await expect(page.getByTestId('crop-box')).toBeVisible();
  // The auto OCR overlay may hide the crop box; wait for the crop box (hidden when boxes are shown).
  await dragCrop(page);
  await page.getByTestId('cap-review-save').click();
  await expect(page.getByTestId('cap-hist-photos')).toBeVisible();
  const [after] = await entryRows(page);
  expect(after.id).toBe(before.id);
  expect(after.at).toBe(before.at);
  expect(after.caption).toBe(before.caption);
  expect(after.reportId).toBe(before.reportId);
  expect(after.w).toBeLessThan(before.w);
  await expect.poll(() => page.getByTestId('cap-hist-photos').locator('img').evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(after.w);
  await shot(page, '177-hist-cropped');
  await page.keyboard.press('Escape');

  // Timeline shows the same (smaller) picture.
  await goTab(page, 'timeline');
  await page.getByTestId('tl-filter-usage').click();
  const item = page.getByTestId('tl-item').filter({ hasText: '字幕で聞いた' }).first();
  await item.getByRole('button').first().click();
  await page.getByTestId('tl-op-open-photo').first().click();
  const dlg = page.getByRole('dialog', { name: '詳細' });
  await expect(dlg).toBeVisible();
  await expect.poll(() => dlg.locator('img').first().evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(after.w);
  await page.keyboard.press('Escape');

  // Memo: the photo entry has トリミング too; cropping again makes it smaller still, caption kept.
  await goTab(page, 'memo');
  // The memo tab opens the current report (where caption photos go) or the list; open the report from the list if needed.
  await expect(page.getByTestId('memo-entry-crop').or(page.getByTestId('memo-row').first())).toBeVisible();
  if (!(await page.getByTestId('memo-entry-crop').isVisible())) await page.getByTestId('memo-row').first().click();
  await expect(page.getByTestId('memo-entry-crop')).toBeVisible();
  await page.getByTestId('memo-entry-crop').click();
  await expect(page.getByTestId('memo-crop')).toBeVisible();
  await page.getByTestId('cap-review-cancel').click();
  await expect(page.getByTestId('memo-crop')).toHaveCount(0);
  expect(await entryRows(page)).toEqual([after]);
  await page.getByTestId('memo-entry-crop').click();
  await expect(page.getByTestId('crop-box')).toBeVisible();
  await dragCrop(page);
  await page.getByTestId('cap-review-save').click();
  await expect(page.getByTestId('memo-crop')).toHaveCount(0);
  const [last] = await entryRows(page);
  expect(last.id).toBe(before.id);
  expect(last.caption).toBe(before.caption);
  expect(last.w).toBeLessThan(after.w);
  await expect(page.getByTestId('memo-entry').locator('img.entry-photo')).toBeVisible();
  await shot(page, '177-memo-cropped');
});
