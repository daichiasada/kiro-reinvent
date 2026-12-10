import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { checkLayout, goTab, shot, shownTextCount, storeCount } from './helpers';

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
  await expect(item.getByTestId('tl-run-photo')).toHaveCount(2);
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

type Row = { id: string; at: number; caption: string; reportId: string; size: number; w: number; h: number; hash: string; rev: number; origSize?: number; origHash?: string };
/** Every entry with its photo's size, pixel size and SHA-256 (and the kept pre-crop original's, when there is one). */
const entryRows = (page: Page): Promise<Row[]> =>
  page.evaluate(async () => {
    const d = await new Promise<IDBDatabase>((res, rej) => { const q = indexedDB.open('retranslate'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    const rows = await new Promise<{ id: string; at: number; caption: string; reportId: string; photo: Blob; photoOriginal?: Blob; rev?: number }[]>((res) => { const q = d.transaction('entries').objectStore('entries').getAll(); q.onsuccess = () => res(q.result); });
    const sha = async (b: Blob) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', await b.arrayBuffer()))].map((x) => x.toString(16).padStart(2, '0')).join('');
    const out = [];
    for (const e of rows.sort((x, y) => x.at - y.at)) {
      const b = await createImageBitmap(e.photo);
      out.push({ id: e.id, at: e.at, caption: e.caption, reportId: e.reportId, size: e.photo.size, w: b.width, h: b.height, hash: await sha(e.photo), rev: e.rev ?? 0, ...(e.photoOriginal ? { origSize: e.photoOriginal.size, origHash: await sha(e.photoOriginal) } : {}) });
    }
    d.close();
    return out;
  });

/** Drags the crop box's se corner inward (real pointer path) so the crop is no longer the full frame. */
async function dragCrop(page: Page, dx = 80, dy = 80) {
  // The crop screen starts the OCR overlay on its own; wait for it to settle and go back to the crop box.
  const tr = page.getByTestId('cap-review-translate');
  await expect(tr).not.toContainText('読み取り中', { timeout: 30_000 });
  if ((await tr.textContent())?.includes('切り出しに戻る')) await tr.click();
  await expect(page.getByTestId('crop-box')).toBeVisible();
  const box = (await page.getByTestId('crop-handle-se').boundingBox())!;
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx - dx, cy - dy, { steps: 15 });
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
  // Issue #31: saving shows no toast, so トリミング is reached later from the icon on the photo in 過去の字幕.
  await expect(page.getByTestId('cap-toast')).toHaveCount(0);
  await page.getByTestId('cap-toggle').click();
  await expect(page.locator('.status')).toContainText('停止中');
  const [before] = await entryRows(page);
  await page.getByTestId('cap-past').click();
  await page.getByTestId('cap-hist-run').click();
  await page.getByTestId('cap-hist-crop-btn').click();
  await expect(page.getByTestId('cap-review')).toBeVisible();
  await expect(page.getByTestId('cap-review-retake')).toHaveCount(0);
  // Cancelling changes nothing.
  await page.getByTestId('cap-review-cancel').click();
  await expect(page.getByTestId('cap-review')).toHaveCount(0);
  expect(await entryRows(page)).toEqual([before]);

  await page.getByTestId('cap-hist-crop-btn').click();
  await expect(page.getByTestId('cap-review')).toBeVisible();
  // The crop screen shows the full saved picture.
  await expect.poll(() => page.getByTestId('cap-review-img').evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(before.w);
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
  await expect(page.getByTestId('cap-hist-photos')).toBeVisible();
  const rows = await entryRows(page);
  expect(rows, 'replaced in place: still exactly one entry').toHaveLength(1);
  const [after] = rows;
  expect(after.id).toBe(before.id);
  expect(after.at).toBe(before.at);
  expect(after.caption).toBe(before.caption); // compared with the value before the crop
  expect(after.caption).toMatch(/^字幕/);
  expect(after.reportId).toBe(before.reportId);
  expect(after.hash, 'the picture changed').not.toBe(before.hash);
  expect(after.w * after.h, 'smaller than the full frame').toBeLessThan(before.w * before.h);
  expect(after.w).toBeGreaterThan(0);
  expect(after.h).toBeGreaterThan(0);
  expect(after.origHash, 'the full frame is kept').toBe(before.hash);
  // The picture in 過去の字幕 now shows the cropped picture (natural size proves the image changed, not only the row).
  await expect.poll(() => page.getByTestId('cap-hist-photos').locator('img').evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(after.w);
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
  let [after] = await entryRows(page);
  expect(after.id).toBe(before.id);
  expect(after.at).toBe(before.at);
  expect(after.caption).toBe(before.caption);
  expect(after.reportId).toBe(before.reportId);
  expect(after.w).toBeLessThan(before.w);
  await expect.poll(() => page.getByTestId('cap-hist-photos').locator('img').evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(after.w);
  await shot(page, '177-hist-cropped');
  expect(after.origHash, 'the full frame is kept').toBe(before.hash);
  // 元に戻す next to トリミング: the exact original bytes come back (one write), then crop again for the checks below.
  await page.getByTestId('cap-hist-restore-btn').click();
  await expect(page.getByTestId('cap-hist-restore-btn')).toHaveCount(0);
  const [restored] = await entryRows(page);
  expect(restored.hash).toBe(before.hash);
  expect(restored.size).toBe(before.size);
  expect(restored.origHash).toBeUndefined();
  await expect.poll(() => page.getByTestId('cap-hist-photos').locator('img').evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(before.w);
  await page.getByTestId('cap-hist-crop-btn').click();
  await expect(page.getByTestId('crop-box')).toBeVisible();
  await dragCrop(page);
  await page.getByTestId('cap-review-save').click();
  await expect(page.getByTestId('cap-hist-restore-btn')).toBeVisible();
  [after] = await entryRows(page);
  expect(after.w).toBeLessThan(before.w);
  await expect.poll(() => page.getByTestId('cap-hist-photos').locator('img').evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(after.w);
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
  // A second crop starts from the kept original (full frame), so a larger crop than the first is possible.
  await expect.poll(() => page.getByTestId('cap-review-img').evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(before.w);
  await dragCrop(page, 160, 160);
  await page.getByTestId('cap-review-save').click();
  await expect(page.getByTestId('memo-crop')).toHaveCount(0);
  const [last] = await entryRows(page);
  expect(last.id).toBe(before.id);
  expect(last.caption).toBe(before.caption);
  expect(last.w).toBeLessThan(after.w);
  expect(last.origHash, 'the original survives a second crop').toBe(before.hash);
  await expect(page.getByTestId('memo-entry').locator('img.entry-photo')).toBeVisible();
  await shot(page, '177-memo-cropped');
  await page.getByTestId('memo-entry-restore').click();
  await expect(page.getByTestId('memo-entry-restore')).toHaveCount(0);
  const [back] = await entryRows(page);
  expect(back.hash, 'the exact original bytes').toBe(before.hash);
  expect(back.origHash).toBeUndefined();
});

// ---- Fix round for Issue #25: the crop keeps the original (非破壊), writes are atomic, stale copies cannot revert a crop ----

/** A report with one 1200x800 noisy JPEG photo, written straight into IndexedDB (the full-frame original a capture would save). */
async function seedPhoto(page: Page, caption = '字幕: 元の説明') {
  await page.goto('/');
  await goTab(page, 'memo'); // the app creates the IndexedDB stores on first use
  await expect(page.getByTestId('memo-new')).toBeVisible();
  await page.evaluate(async (cap) => {
    const c = document.createElement('canvas');
    c.width = 1200; c.height = 800;
    const g = c.getContext('2d')!;
    const grad = g.createLinearGradient(0, 0, 1200, 800); grad.addColorStop(0, '#246'); grad.addColorStop(1, '#fc8');
    g.fillStyle = grad; g.fillRect(0, 0, 1200, 800);
    for (let i = 0; i < 4000; i++) { g.fillStyle = `hsl(${(i * 37) % 360} 70% 50%)`; g.fillRect((i * 97) % 1200, (i * 53) % 800, 12, 12); }
    const photo = await new Promise<Blob>((r) => c.toBlob((x) => r(x!), 'image/jpeg', 0.9));
    const d = await new Promise<IDBDatabase>((res, rej) => { const q = indexedDB.open('retranslate'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    await new Promise<void>((res, rej) => {
      const tx = d.transaction(['reports', 'entries'], 'readwrite');
      tx.objectStore('reports').put({ id: 'r1', title: 'QA 写真', createdAt: Date.now(), updatedAt: Date.now() });
      tx.objectStore('entries').put({ id: 'p1', reportId: 'r1', at: Date.now(), kind: 'photo', photo, caption: cap });
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
    d.close();
    localStorage.setItem('currentReportId', 'r1');
  }, caption);
  await page.reload();
}
async function openMemoPhoto(page: Page) {
  await goTab(page, 'memo');
  await expect(page.getByTestId('memo-entry-crop').or(page.getByTestId('memo-row').first())).toBeVisible();
  if (!(await page.getByTestId('memo-entry-crop').isVisible())) await page.getByTestId('memo-row').first().click();
  await expect(page.getByTestId('memo-entry-crop')).toBeVisible();
}
/** Raw IndexedDB write on entry p1 (what another tab, an older screen or a different writer would do). */
const rawEntry = (page: Page, op: 'delete' | 'caption' | 'swapPhoto', value = '') =>
  page.evaluate(async ({ op, value }) => {
    const d = await new Promise<IDBDatabase>((res, rej) => { const q = indexedDB.open('retranslate'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    let hash = '';
    let swapped: Blob | undefined;
    if (op === 'swapPhoto') {
      const c = document.createElement('canvas'); c.width = 600; c.height = 400;
      const g = c.getContext('2d')!; g.fillStyle = '#c33'; g.fillRect(0, 0, 600, 400); g.fillStyle = '#fff'; g.fillRect(100, 100, 123, 77);
      swapped = await new Promise<Blob>((r) => c.toBlob((x) => r(x!), 'image/jpeg', 0.9));
      hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', await swapped.arrayBuffer()))].map((x) => x.toString(16).padStart(2, '0')).join('');
    }
    const tx = d.transaction('entries', 'readwrite');
    const s = tx.objectStore('entries');
    const e = await new Promise<Record<string, unknown> | undefined>((res) => { const q = s.get('p1'); q.onsuccess = () => res(q.result); });
    if (op === 'delete') s.delete('p1');
    else if (e && op === 'caption') s.put({ ...e, caption: value });
    else if (e && swapped) s.put({ ...e, photo: swapped, photoOriginal: e.photoOriginal ?? e.photo, rev: ((e.rev as number) ?? 0) + 1 });
    await new Promise<void>((res, rej) => { tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); });
    d.close();
    return hash;
  }, { op, value });

test('US214 写真を保存しても「保存しました」の通知は出ない (通常・集中表示とも)。保存は残り、読み上げ用の状態が更新され、失敗したときだけ知らせる (Issue #31)', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/');
  await goTab(page, 'subs');
  await page.getByTestId('cap-toggle').click();
  await expect(page.locator('.status')).toHaveText(/LIVE/);
  await expect.poll(() => page.evaluate(() => (document.querySelector('video.bg-video') as HTMLVideoElement)?.videoWidth)).toBeGreaterThan(0);
  const noToast = async () => {
    await expect(page.getByTestId('cap-toast')).toHaveCount(0);
    await expect(page.getByTestId('cap-toast-crop')).toHaveCount(0);
    await expect(page.getByTestId('cap-toast-restore')).toHaveCount(0);
    expect(await shownTextCount(page, '写真を保存しました')).toBe(0);
    expect(await shownTextCount(page, 'トリミングしました')).toBe(0);
  };
  const nPhotos = async () => Math.max(0, await storeCount(page, 'entries'));
  const n0 = await nPhotos();

  // Normal mode: the count badge and thumbnail are the feedback; the status region (sr-only) carries the text.
  await page.getByTestId('cap-photo').click();
  await expect.poll(nPhotos).toBe(n0 + 1);
  await expect(page.getByTestId('cap-photo-count')).toHaveText('1');
  await expect(page.getByTestId('cap-photo-thumb')).toBeVisible();
  await expect(page.getByTestId('cap-photo-status')).toContainText('写真を保存しました (1 枚目)');
  await noToast();
  await page.waitForTimeout(3000); // the old toast stayed for 2.5 to 4 s
  await noToast();

  // Focus mode: thumbnail and badge are hidden, nothing else appears either.
  await page.getByTestId('cap-focus').click();
  await expect(page.getByTestId('cap-focus-exit')).toBeVisible();
  await page.getByTestId('cap-photo').click();
  await expect.poll(nPhotos).toBe(n0 + 2);
  await expect(page.getByTestId('cap-photo-status')).toContainText('写真を保存しました (2 枚目)');
  await noToast();
  await page.waitForTimeout(1000);
  await noToast();

  // A failed write is still reported (an error toast), and nothing is counted as saved.
  await page.evaluate(() => {
    IDBObjectStore.prototype.put = function () { throw new Error('forced failure'); };
    IDBObjectStore.prototype.add = function () { throw new Error('forced failure'); };
  });
  await page.getByTestId('cap-photo').click();
  await expect(page.getByText('写真を保存できませんでした').first()).toBeVisible();
  await expect.poll(nPhotos).toBe(n0 + 2);
  await expect(page.getByTestId('cap-photo-status')).toContainText('写真を保存しました (2 枚目)');
});

test('US179 トリミングしても元の写真は残り、元に戻すと元のバイト列に戻る。2 回目のトリミングでも元は失われない', async ({ page }) => {
  test.setTimeout(180_000);
  await seedPhoto(page);
  const [orig] = await entryRows(page);
  expect(orig.origHash).toBeUndefined();
  expect(orig.rev).toBe(0);
  await openMemoPhoto(page);
  await expect(page.getByTestId('memo-entry-restore'), 'nothing to restore before a crop').toHaveCount(0);

  await page.getByTestId('memo-entry-crop').click();
  await dragCrop(page);
  await page.getByTestId('cap-review-save').click();
  await expect(page.getByTestId('memo-crop')).toHaveCount(0);
  const [c1] = await entryRows(page);
  expect(c1.hash).not.toBe(orig.hash);
  expect(c1.w * c1.h).toBeLessThan(orig.w * orig.h);
  expect(c1.origHash, 'full-frame original kept').toBe(orig.hash);
  expect(c1.origSize).toBe(orig.size);
  expect(c1.rev).toBe(1);
  expect(c1.caption).toBe(orig.caption);

  // Second crop: opens on the ORIGINAL (so the crop can be widened) and keeps the true original.
  await page.getByTestId('memo-entry-crop').click();
  await expect.poll(() => page.getByTestId('cap-review-img').evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(orig.w);
  await dragCrop(page, 160, 160);
  await page.getByTestId('cap-review-save').click();
  await expect(page.getByTestId('memo-crop')).toHaveCount(0);
  const [c2] = await entryRows(page);
  expect(c2.hash).not.toBe(c1.hash);
  expect(c2.origHash, 'the second crop did not replace the original with the first crop').toBe(orig.hash);
  expect(c2.rev).toBe(2);

  await page.getByTestId('memo-entry-restore').click();
  await expect(page.getByTestId('memo-entry-restore')).toHaveCount(0);
  const [back] = await entryRows(page);
  expect(back.hash, 'exact original bytes').toBe(orig.hash);
  expect(back.size).toBe(orig.size);
  expect(back.origHash).toBeUndefined();
  expect(back.caption).toBe(orig.caption);
  expect(back.id).toBe(orig.id);
  expect(back.at).toBe(orig.at);
  await expect(page.locator('img.entry-photo')).toBeVisible();
  await expect.poll(() => page.locator('img.entry-photo').evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(orig.w);

  // Cropping after a restore keeps the original again; saving the whole frame of a cropped photo puts the original back.
  await page.getByTestId('memo-entry-crop').click();
  await dragCrop(page);
  await page.getByTestId('cap-review-save').click();
  await expect(page.getByTestId('memo-crop')).toHaveCount(0);
  expect((await entryRows(page))[0].origHash).toBe(orig.hash);
  await page.getByTestId('memo-entry-crop').click();
  await expect(page.getByTestId('crop-box')).toBeVisible();
  const tr = page.getByTestId('cap-review-translate');
  await expect(tr).not.toContainText('読み取り中', { timeout: 30_000 });
  if ((await tr.textContent())?.includes('切り出しに戻る')) await tr.click();
  await expect(page.getByTestId('cap-review-save')).toContainText('このまま保存');
  await page.getByTestId('cap-review-save').click();
  await expect(page.getByTestId('memo-crop')).toHaveCount(0);
  const [whole] = await entryRows(page);
  expect(whole.hash).toBe(orig.hash);
  expect(whole.origHash).toBeUndefined();
});

test('US180 書き込みに失敗しても、元の写真と photoOriginal は変わらない。やり直せる', async ({ page }) => {
  test.setTimeout(180_000);
  await seedPhoto(page);
  const [orig] = await entryRows(page);
  await openMemoPhoto(page);

  // First crop succeeds, so the entry has both a cropped photo and a kept original.
  await page.getByTestId('memo-entry-crop').click();
  await dragCrop(page);
  await page.getByTestId('cap-review-save').click();
  await expect(page.getByTestId('memo-crop')).toHaveCount(0);
  const [c1] = await entryRows(page);
  expect(c1.origHash).toBe(orig.hash);

  // Now every put into `entries` fails (as a full disk or a blocked database would).
  await page.evaluate(() => {
    const w = window as unknown as { __put?: IDBObjectStore['put'] };
    w.__put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...a: Parameters<IDBObjectStore['put']>) {
      if (this.name === 'entries') throw new DOMException('forced failure', 'DataError');
      return w.__put!.apply(this, a);
    };
  });
  await page.getByTestId('memo-entry-crop').click();
  await dragCrop(page, 160, 160);
  await page.getByTestId('cap-review-save').click();
  await expect(page.getByTestId('cap-review-error')).toContainText('保存できませんでした');
  await expect(page.getByTestId('cap-review')).toBeVisible(); // stays open so the user can retry
  expect(await entryRows(page), 'nothing changed').toEqual([c1]);

  // The same for 元に戻す: a failure leaves the cropped photo and the original as they were.
  await page.getByTestId('cap-review-cancel').click();
  await page.getByTestId('memo-entry-restore').click();
  await expect(page.getByTestId('memo-entry-restore-error')).toBeVisible();
  expect(await entryRows(page)).toEqual([c1]);

  // The failure goes away: the retry works.
  await page.evaluate(() => { const w = window as unknown as { __put: IDBObjectStore['put'] }; IDBObjectStore.prototype.put = w.__put; });
  await page.getByTestId('memo-entry-restore').click();
  await expect(page.getByTestId('memo-entry-restore')).toHaveCount(0);
  expect((await entryRows(page))[0].hash).toBe(orig.hash);
});

test('US181 トリミングの途中でキャプションが編集されても失われない。トリミング後の編集でトリミングが元に戻らない', async ({ page }) => {
  test.setTimeout(180_000);
  await seedPhoto(page);
  const [orig] = await entryRows(page);
  await openMemoPhoto(page);

  // The crop screen is open; the caption changes elsewhere (another tab); then the crop is saved.
  await page.getByTestId('memo-entry-crop').click();
  await expect(page.getByTestId('cap-review')).toBeVisible();
  await rawEntry(page, 'caption', '別の画面で書いた説明');
  await dragCrop(page);
  await page.getByTestId('cap-review-save').click();
  await expect(page.getByTestId('memo-crop')).toHaveCount(0);
  const [c1] = await entryRows(page);
  expect(c1.caption, 'the caption edit was not overwritten by the crop').toBe('別の画面で書いた説明');
  expect(c1.hash).not.toBe(orig.hash);
  expect(c1.origHash).toBe(orig.hash);

  // A caption saved from a screen that still holds the old copy must not bring back the uncropped (or any older) picture.
  await page.reload();
  await openMemoPhoto(page); // this screen holds the entry as it is now
  const swappedHash = await rawEntry(page, 'swapPhoto'); // the picture changes elsewhere (e.g. a crop from 過去の字幕)
  const caption = page.getByRole('textbox', { name: '写真の説明', exact: true });
  await caption.fill('このあと書いた説明');
  await caption.blur();
  await expect.poll(async () => (await entryRows(page))[0].caption).toBe('このあと書いた説明');
  const [c2] = await entryRows(page);
  expect(c2.hash, 'the caption save did not revert the picture').toBe(swappedHash);
  expect(c2.origHash, 'and kept the original').toBe(orig.hash);
});

test('US182 削除された写真のトリミングは、エラーを出して何も書き込まない (消えた写真が復活しない)', async ({ page }) => {
  test.setTimeout(120_000);
  await seedPhoto(page);
  await openMemoPhoto(page);
  await page.getByTestId('memo-entry-crop').click();
  await expect(page.getByTestId('cap-review')).toBeVisible();
  await rawEntry(page, 'delete'); // deleted elsewhere while the crop screen is open
  await dragCrop(page);
  await page.getByTestId('cap-review-save').click();
  await expect(page.getByTestId('cap-review-error')).toContainText('写真が見つかりません');
  expect(await entryRows(page), 'the deleted entry was not written back').toEqual([]);
  await page.getByTestId('cap-review-cancel').click();
  expect(await entryRows(page)).toEqual([]);
});

test('US183 書き出しと共有には、トリミング後の写真だけが入り、元の写真 (photoOriginal) は入らない', async ({ page }) => {
  test.setTimeout(180_000);
  await seedPhoto(page);
  const [orig] = await entryRows(page);
  await openMemoPhoto(page);
  await page.getByTestId('memo-entry-crop').click();
  await dragCrop(page, 200, 40); // changes the aspect ratio on purpose
  await page.getByTestId('cap-review-save').click();
  await expect(page.getByTestId('memo-crop')).toHaveCount(0);
  const [c1] = await entryRows(page);
  expect(c1.origHash).toBe(orig.hash);
  expect(Math.abs(c1.w / c1.h - orig.w / orig.h), 'the crop changed the aspect ratio').toBeGreaterThan(0.1);

  await goTab(page, 'timeline');
  await page.getByTestId('tl-export-open').click();
  const d = page.waitForEvent('download');
  await page.getByTestId('tl-export-json').click();
  const text = readFileSync((await (await d).path())!, 'utf8');
  expect(text).not.toContain('photoOriginal');
  const parsed = JSON.parse(text) as { items: { id: string; photo?: string }[] };
  const mine = parsed.items.filter((i) => i.id === 'entry:p1');
  expect(mine, 'the photo is exported once').toHaveLength(1);
  expect(mine[0].photo).toMatch(/^data:image\/jpeg;base64,/);
  const ratio = await page.evaluate(async (u) => { const b = await createImageBitmap(await (await fetch(u)).blob()); return b.width / b.height; }, mine[0].photo!);
  expect(Math.abs(ratio - c1.w / c1.h), 'exported picture is the displayed (cropped) one').toBeLessThan(0.02);
  expect(Math.abs(ratio - orig.w / orig.h), 'not the original frame').toBeGreaterThan(0.1);
});

// ---- Issue #29: the crop and undo actions are icons inside the thumbnail, next to the zoom icon (no labelled buttons) ----
for (const vp of [{ width: 412, height: 915 }, { width: 360, height: 780 }]) {
  test(`US205 メモの写真のトリミングは、サムネイル内の拡大アイコンの隣のアイコン (${vp.width}px)`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize(vp);
    await seedPhoto(page);
    const [orig] = await entryRows(page);
    await openMemoPhoto(page);
    const entry = page.getByTestId('memo-entry');
    await expect(entry.getByRole('button', { name: 'トリミング', exact: true })).toHaveCount(1);
    expect(await entry.getByText('トリミング', { exact: true }).count(), 'no visible text label').toBe(0);
    await expect(entry.getByText('元に戻す', { exact: true })).toHaveCount(0);

    const box = async (id: string) => (await page.getByTestId(id).boundingBox())!;
    const thumb = (await entry.locator('.zoom-frame').boundingBox())!;
    const crop = await box('memo-entry-crop');
    const zoomBadge = (await entry.getByTestId('zoom-open').locator('.zoom-badge').boundingBox())!;
    for (const b of [crop]) {
      expect(b.width).toBeGreaterThanOrEqual(40);
      expect(b.height).toBeGreaterThanOrEqual(40);
      expect(b.x).toBeGreaterThanOrEqual(thumb.x);
      expect(b.y).toBeGreaterThanOrEqual(thumb.y);
      expect(b.x + b.width).toBeLessThanOrEqual(thumb.x + thumb.width + 0.5);
      expect(b.y + b.height).toBeLessThanOrEqual(thumb.y + thumb.height + 0.5);
    }
    expect(crop.x + crop.width, 'does not overlap the zoom icon').toBeLessThanOrEqual(zoomBadge.x + 0.5);
    expect(crop.width * crop.height, 'does not cover the thumbnail').toBeLessThan(thumb.width * thumb.height * 0.1);
    await shot(page, `205-memo-icons-${vp.width}`);
    await checkLayout(page, `memo-photo-icons-${vp.width}`);

    // The image body still opens the zoom.
    await entry.getByTestId('zoom-open').click({ position: { x: 20, y: 20 } });
    await expect(page.getByRole('dialog').last()).toBeVisible();
    await page.keyboard.press('Escape');

    await page.getByTestId('memo-entry-crop').click();
    await expect(page.getByTestId('memo-crop')).toBeVisible();
    await dragCrop(page);
    await page.getByTestId('cap-review-save').click();
    await expect(page.getByTestId('memo-crop')).toHaveCount(0);

    const undo = await box('memo-entry-restore');
    const crop2 = await box('memo-entry-crop');
    expect(undo.width).toBeGreaterThanOrEqual(40);
    expect(undo.height).toBeGreaterThanOrEqual(40);
    expect(undo.x + undo.width, 'undo and crop do not overlap').toBeLessThanOrEqual(crop2.x + 0.5);
    await expect(page.getByTestId('memo-entry-restore')).toHaveAttribute('aria-label', '元に戻す');
    await shot(page, `205-memo-cropped-${vp.width}`);
    await page.getByTestId('memo-entry-restore').click();
    await expect(page.getByTestId('memo-entry-restore')).toHaveCount(0);
    const [back] = await entryRows(page);
    expect(back.hash).toBe(orig.hash);
  });
}
