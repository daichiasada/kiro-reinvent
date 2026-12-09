import { expect, type Page, test } from '@playwright/test';
import { checkLayout, clearBackup, shot, storeCount, trackBackup } from './helpers';

// US279-US284: Issue #37 phase B. 写真の回転 (元に戻すで元のバイトに戻る)、向きの原因調査 (EXIF 6)、横向きの写真をまとめて直す。
const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const PHONES = [{ name: '360x800', width: 360, height: 800 }, { name: '412x915', width: 412, height: 915 }];
const PCS = [{ name: '1280x800', width: 1280, height: 800 }, { name: '1920x1080', width: 1920, height: 1080 }];

type Row = { id: string; at: number; w: number; h: number; hash: string; rev: number; rotation: number; origHash?: string };
/** Every entry: pixel size (EXIF applied), SHA-256 of the stored bytes, and of the kept original when there is one. */
const rows = (page: Page): Promise<Row[]> =>
  page.evaluate(async () => {
    const d = await new Promise<IDBDatabase>((res, rej) => { const q = indexedDB.open('retranslate'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    const all = await new Promise<{ id: string; at: number; photo?: Blob; photoOriginal?: Blob; rev?: number; rotation?: number }[]>((res) => { const q = d.transaction('entries').objectStore('entries').getAll(); q.onsuccess = () => res(q.result); });
    const sha = async (b: Blob) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', await b.arrayBuffer()))].map((x) => x.toString(16).padStart(2, '0')).join('');
    const out = [];
    for (const e of all.filter((x) => x.photo).sort((x, y) => x.at - y.at || x.id.localeCompare(y.id))) {
      const b = await createImageBitmap(e.photo!, { imageOrientation: 'from-image' });
      out.push({ id: e.id, at: e.at, w: b.width, h: b.height, hash: await sha(e.photo!), rev: e.rev ?? 0, rotation: e.rotation ?? 0, ...(e.photoOriginal ? { origHash: await sha(e.photoOriginal) } : {}) });
    }
    d.close();
    return out;
  });

/** Colour class of the stored picture at a fractional position: 'red' | 'blue' | 'other'. */
const colorAt = (page: Page, id: string, fx: number, fy: number): Promise<string> =>
  page.evaluate(async ([eid, x, y]) => {
    const d = await new Promise<IDBDatabase>((res, rej) => { const q = indexedDB.open('retranslate'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    const e = await new Promise<{ photo: Blob }>((res) => { const q = d.transaction('entries').objectStore('entries').get(eid as string); q.onsuccess = () => res(q.result); });
    const b = await createImageBitmap(e.photo, { imageOrientation: 'from-image' });
    const c = document.createElement('canvas');
    c.width = b.width; c.height = b.height;
    const ctx = c.getContext('2d')!;
    ctx.drawImage(b, 0, 0);
    const [r, , bl] = ctx.getImageData(Math.floor((x as number) * b.width), Math.floor((y as number) * b.height), 1, 1).data;
    d.close();
    return r > 150 && bl < 110 ? 'red' : bl > 150 && r < 110 ? 'blue' : 'other';
  }, [id, fx, fy] as const);

/** A w x h JPEG made in the page: left half red, right half blue. exif6 adds an EXIF Orientation = 6 segment (rotate 90 clockwise to display). */
async function makeJpeg(page: Page, w: number, h: number, exif6 = false): Promise<Buffer> {
  const b64 = await page.evaluate(async ([w, h, exif]) => {
    const c = document.createElement('canvas');
    c.width = w as number; c.height = h as number;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#ff0000'; ctx.fillRect(0, 0, (w as number) / 2, h as number);
    ctx.fillStyle = '#0000ff'; ctx.fillRect((w as number) / 2, 0, (w as number) / 2, h as number);
    const blob: Blob = await new Promise((res) => c.toBlob((x) => res(x!), 'image/jpeg', 0.95));
    let bytes = new Uint8Array(await blob.arrayBuffer());
    if (exif) {
      // APP1 "Exif\0\0", big-endian TIFF, one IFD0 entry: Orientation (0x0112, SHORT, 1) = 6.
      const tiff = [0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0];
      const payload = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
      const len = payload.length + 2;
      const seg = [0xff, 0xe1, len >> 8, len & 255, ...payload];
      bytes = new Uint8Array([0xff, 0xd8, ...seg, ...bytes.slice(2)]);
    }
    let s = '';
    for (const x of bytes) s += String.fromCharCode(x);
    return btoa(s);
  }, [w, h, exif6] as const);
  return Buffer.from(b64, 'base64');
}

const goto = async (page: Page, id: 'memo' | 'data' | 'timeline' | 'subs', pc: boolean) => {
  if (pc) await page.getByTestId(`nav-${id}`).click();
  else if (id === 'memo') await page.getByTestId('nav-memo').click();
  else { await page.getByTestId('nav-more').click(); await page.getByTestId(`nav-${id}`).click(); }
};

const photoInput = (page: Page) => page.locator('input[type=file]:not([capture])');
async function newMemo(page: Page, pc: boolean) {
  await page.goto('/');
  await goto(page, 'memo', pc);
  await page.getByTestId('memo-new').click();
  await expect(page.getByTestId('memo-text')).toBeVisible();
}
async function addPhoto(page: Page, buf: Buffer, n: number) {
  await photoInput(page).setInputFiles({ name: `p${n}.jpg`, mimeType: 'image/jpeg', buffer: buf });
  await expect(page.locator('.entry-photo')).toHaveCount(n);
  await expect.poll(async () => (await rows(page)).length).toBe(n);
}
const memoImg = (page: Page) => page.locator('.entry-photo').first().evaluate((i: HTMLImageElement) => [i.naturalWidth, i.naturalHeight]);

async function dragCrop(page: Page, dx = 40, dy = 40) {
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

let backups = new Set<string>();
test.beforeEach(({ page }) => { backups = trackBackup(page); });
test.afterEach(() => clearBackup(backups));

function suite(pc: boolean) {
  const tag = pc ? 'pc' : 'phone';

  test('US279 回転でメモとタイムラインの写真が回り、元に戻すで元のバイトに戻る', async ({ page }) => {
    await newMemo(page, pc);
    await addPhoto(page, await makeJpeg(page, 200, 100), 1);
    const [before] = await rows(page);
    expect([before.w, before.h]).toEqual([200, 100]);
    expect(await colorAt(page, before.id, 0.25, 0.5)).toBe('red');
    await expect(page.getByTestId('memo-entry-restore')).toHaveCount(0);

    // Targets: the rotate icon sits next to the crop icon and is at least 40px.
    const rot = page.getByTestId('memo-entry-rotate-right');
    await rot.scrollIntoViewIfNeeded();
    const rb = (await rot.boundingBox())!, cb = (await page.getByTestId('memo-entry-crop').boundingBox())!;
    expect(Math.min(rb.width, rb.height)).toBeGreaterThanOrEqual(40);
    expect(Math.abs(rb.y - cb.y)).toBeLessThan(4);
    await rot.focus(); // keyboard access on PC
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await rows(page))[0].w).toBe(100);
    let [r1] = await rows(page);
    expect(r1.h).toBe(200);
    expect(r1.rotation).toBe(90);
    expect(r1.rev).toBe(1);
    expect(r1.origHash, 'the original bytes are kept').toBe(before.hash);
    expect(await colorAt(page, r1.id, 0.5, 0.25), 'right turn: left (red) is now on top').toBe('red');
    expect(await colorAt(page, r1.id, 0.5, 0.75)).toBe('blue');
    await expect.poll(() => memoImg(page)).toEqual([100, 200]);
    await expect(page.getByTestId('memo-entry-restore')).toBeVisible();
    await checkLayout(page, `rotate-memo-${tag}`, { tabbar: !pc });
    await shot(page, `i37-rotate-${tag}`);

    // Timeline shows the rotated picture.
    await goto(page, 'timeline', pc);
    await expect(page.getByTestId('timeline')).toBeVisible();
    await expect.poll(() => page.locator('.tl-list img').evaluateAll((els) => els.filter((i) => (i as HTMLImageElement).naturalHeight > (i as HTMLImageElement).naturalWidth).length)).toBeGreaterThan(0);

    // A left turn from there (net 0) and a left turn again (net 270) keep the first original.
    await goto(page, 'memo', pc);
    await page.getByTestId('memo-entry-rotate-left').click();
    await expect.poll(async () => (await rows(page))[0].w).toBe(200);
    expect(await colorAt(page, r1.id, 0.25, 0.5)).toBe('red');
    await page.getByTestId('memo-entry-rotate-left').click();
    await expect.poll(async () => (await rows(page))[0].h).toBe(200);
    expect(await colorAt(page, r1.id, 0.5, 0.75), 'left turn from the original: left (red) is at the bottom').toBe('red');
    [r1] = await rows(page);
    expect(r1.origHash).toBe(before.hash);

    // 元に戻す: the exact original bytes come back and the extra fields go.
    await page.getByTestId('memo-entry-restore').click();
    await expect.poll(async () => (await rows(page))[0].hash).toBe(before.hash);
    const [after] = await rows(page);
    expect(after.origHash).toBeUndefined();
    expect(after.rotation).toBe(0);
    expect([after.w, after.h]).toEqual([200, 100]);
    await expect(page.getByTestId('memo-entry-restore')).toHaveCount(0);
    await expect.poll(() => memoImg(page)).toEqual([200, 100]);
  });

  test('US280 過去の字幕の写真も回せて、元に戻せる', async ({ page }) => {
    await newMemo(page, pc);
    await addPhoto(page, await makeJpeg(page, 200, 100), 1);
    const [before] = await rows(page);
    await page.evaluate(async (pid) => {
      const d = await new Promise<IDBDatabase>((res, rej) => {
        const q = indexedDB.open('retranslate-oplog', 1);
        q.onupgradeneeded = () => {
          if (!q.result.objectStoreNames.contains('ops')) q.result.createObjectStore('ops', { keyPath: 'id' }).createIndex('at', 'at');
          if (!q.result.objectStoreNames.contains('texts')) q.result.createObjectStore('texts', { keyPath: 'id' });
        };
        q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error);
      });
      const at = Date.now() - 600_000;
      const tx = d.transaction(['ops', 'texts'], 'readwrite');
      tx.objectStore('ops').put({ id: 'seed-rot', kind: 'captions', at, end: at + 60_000, updatedAt: at + 60_000, done: true, v: 1, data: { lines: 1, ar: false, textSaved: true, stability: 'high', photoIds: [pid] } });
      tx.objectStore('texts').put({ id: 'seed-rot', at, lines: [{ at, en: 'Hello keynote.', ja: 'こんにちは。' }], bytes: 100 });
      await new Promise((res) => (tx.oncomplete = () => res(null)));
      d.close();
    }, before.id);
    await page.reload();
    await goto(page, 'subs', pc);
    await page.getByTestId('cap-past').click();
    await page.getByTestId('cap-hist-run').click();
    const img = page.getByTestId('cap-hist-photos').locator('img');
    await expect.poll(() => img.evaluate((i: HTMLImageElement) => [i.naturalWidth, i.naturalHeight])).toEqual([200, 100]);
    await page.getByTestId('cap-hist-rotate-btn').click();
    await expect.poll(() => img.evaluate((i: HTMLImageElement) => [i.naturalWidth, i.naturalHeight])).toEqual([100, 200]);
    const rb = (await page.getByTestId('cap-hist-rotate-btn').boundingBox())!;
    expect(Math.min(rb.width, rb.height)).toBeGreaterThanOrEqual(40);
    await shot(page, `i37-rotate-hist-${tag}`);
    await page.getByTestId('cap-hist-restore-btn').click();
    await expect.poll(() => img.evaluate((i: HTMLImageElement) => [i.naturalWidth, i.naturalHeight])).toEqual([200, 100]);
    expect((await rows(page))[0].hash).toBe(before.hash);
  });

  test('US281 回転してからトリミングでき、元に戻すで元のバイトに戻る', async ({ page }) => {
    await newMemo(page, pc);
    await addPhoto(page, await makeJpeg(page, 200, 100), 1);
    const [before] = await rows(page);
    await page.getByTestId('memo-entry-rotate-right').click();
    await expect.poll(async () => (await rows(page))[0].rev).toBe(1);
    const rotated = (await rows(page))[0];

    // Cancel changes nothing.
    await page.getByTestId('memo-entry-crop').click();
    await expect(page.getByTestId('cap-review-img')).toBeVisible();
    expect(await page.getByTestId('cap-review-img').evaluate((i: HTMLImageElement) => [i.naturalWidth, i.naturalHeight]), 'the crop screen starts from the ROTATED original').toEqual([100, 200]);
    await page.getByTestId('cap-review-cancel').click();
    expect(await rows(page)).toEqual([rotated]);

    // Crop: the result is cut from the rotated picture, and the first original is still the kept one.
    await page.getByTestId('memo-entry-crop').click();
    await dragCrop(page);
    await page.getByTestId('cap-review-save').click();
    await expect(page.getByTestId('cap-review')).toHaveCount(0);
    const [cropped] = await rows(page);
    expect(cropped.origHash).toBe(before.hash);
    expect(cropped.rotation).toBe(90);
    expect(cropped.w * cropped.h).toBeLessThan(100 * 200);
    expect(cropped.h, 'still portrait: cut from the rotated picture').toBeGreaterThan(cropped.w);
    expect(await colorAt(page, cropped.id, 0.5, 0.05), 'red (the original left half) is on top').toBe('red');

    // Whole-frame save on a rotated photo keeps it rotated (it does not fall back to the unrotated original).
    await page.getByTestId('memo-entry-crop').click();
    await expect(page.getByTestId('cap-review-img')).toBeVisible();
    await page.getByTestId('cap-review-save').click();
    await expect(page.getByTestId('cap-review')).toHaveCount(0);
    const [whole] = await rows(page);
    expect([whole.w, whole.h]).toEqual([100, 200]);

    await page.getByTestId('memo-entry-restore').click();
    await expect.poll(async () => (await rows(page))[0].hash).toBe(before.hash);
    expect((await rows(page))[0].origHash).toBeUndefined();
  });

  test('US282 回転後のバックアップは写真を上げ直し、復元すると回転後と元の写真が戻る', async ({ page }) => {
    await newMemo(page, pc);
    await addPhoto(page, await makeJpeg(page, 120, 120), 1); // square: the rotated JPEG is about the same size as the original
    const [before] = await rows(page);
    const backup = async () => {
      await goto(page, 'data', pc);
      await expect(page.getByTestId('backup-box')).toBeVisible();
      const last = await page.getByTestId('backup-last').textContent();
      await page.waitForTimeout(1_100);
      await page.getByTestId('backup-now').click();
      await expect(page.getByTestId('backup-last')).not.toHaveText(last!, { timeout: 60_000 });
    };
    await backup();
    await goto(page, 'memo', pc);
    await page.getByTestId('memo-entry-rotate-right').click();
    await expect.poll(async () => (await rows(page))[0].rev).toBe(1);
    const rotated = (await rows(page))[0];
    expect(rotated.hash).not.toBe(before.hash);
    await backup();
    await expect(page.getByTestId('backup-remote')).toContainText('写真 1 枚', { timeout: 30_000 });
    await page.evaluate(async () => {
      for (const n of ['retranslate', 'retranslate-timeline', 'retranslate-oplog']) await new Promise((res) => { const r = indexedDB.deleteDatabase(n); r.onsuccess = r.onerror = r.onblocked = () => res(null); });
    });
    await page.reload();
    await goto(page, 'data', pc);
    await expect.poll(() => storeCount(page, 'entries')).toBe(0);
    await expect(page.getByTestId('backup-remote')).toContainText('写真 1 枚', { timeout: 30_000 });
    await page.getByTestId('backup-restore').click();
    await page.getByRole('alertdialog').getByRole('button', { name: '復元する' }).click();
    await expect.poll(() => storeCount(page, 'entries'), { timeout: 60_000 }).toBe(1);
    const [back] = await rows(page);
    expect(back.hash, 'the rotated picture (not the stale pre-rotation upload) is restored').toBe(rotated.hash);
    expect(back.origHash, 'and the true original with it').toBe(before.hash);
    expect(back.rotation).toBe(90);
  });

  test('US283 EXIF の向き 6 の JPEG を取り込むと、縦向きに正しく直って入る', async ({ page }) => {
    await newMemo(page, pc);
    await addPhoto(page, await makeJpeg(page, 200, 100, true), 1);
    const [e] = await rows(page);
    expect([e.w, e.h], 'stored 200x100 with Orientation 6 is shown upright as 100x200').toEqual([100, 200]);
    expect(await colorAt(page, e.id, 0.5, 0.25), 'the left (red) side is at the top after a 90 degree clockwise turn').toBe('red');
    expect(await colorAt(page, e.id, 0.5, 0.75)).toBe('blue');
    await expect.poll(() => memoImg(page)).toEqual([100, 200]);
    // Control: the same picture without the EXIF tag stays landscape (the test can tell the two apart).
    await photoInput(page).setInputFiles({ name: 'plain.jpg', mimeType: 'image/jpeg', buffer: await makeJpeg(page, 200, 100, false) });
    await expect.poll(async () => (await rows(page)).length).toBe(2);
    const sizes = (await rows(page)).map((r) => `${r.w}x${r.h}`).sort();
    expect(sizes).toEqual(['100x200', '200x100']);
  });

  test('US284 横向きの写真をまとめて直す: 選んだ写真だけ、確認のあとに回り、まとめて元に戻せる', async ({ page }) => {
    await newMemo(page, pc);
    const portrait = await makeJpeg(page, 100, 200);
    const landscape = await makeJpeg(page, 200, 100);
    // Three photos with different times so the order is known (newest first in the tool).
    for (const [i, [name, buf]] of ([['a', portrait], ['b', portrait], ['c', landscape]] as const).entries()) {
      await photoInput(page).setInputFiles({ name: `${name}.jpg`, mimeType: 'image/jpeg', buffer: buf });
      // Three consecutive photos show as one group card (Issue #37 phase C), so count the stored photos instead of the cards.
      await expect.poll(async () => (await rows(page)).length).toBe(i + 1);
      await page.waitForTimeout(1_100);
    }
    await expect.poll(async () => (await rows(page)).length).toBe(3);
    // Same bytes for a and b (same input): make them distinguishable only by id.
    const [ra, rb, rc] = await rows(page);
    const snap = (r: Row) => ({ hash: r.hash, rev: r.rev, w: r.w, h: r.h });
    const untouchedBefore = [snap(rb), snap(rc)];

    await page.getByTestId('memo-back').click();
    await page.getByTestId('memo-fix-sideways').click();
    await expect(page.getByTestId('rb-root')).toBeVisible();
    const cells = page.getByTestId('rb-cell');
    await expect(cells).toHaveCount(2); // the landscape photo is not offered
    await expect(page.getByTestId('rb-count')).toContainText('2 枚中 0 枚を選択');
    await expect(page.getByTestId('rb-go')).toBeDisabled(); // nothing is selected by default
    await expect(page.getByTestId('rb-go')).toContainText('写真を選んでください');
    await page.getByTestId('rb-range-day').click();
    await expect(cells).toHaveCount(2);
    await checkLayout(page, `rotate-batch-${tag}`, { tabbar: false });
    await shot(page, `i37-batch-${tag}`);

    // Preview: the "after" view shows each photo turned (landscape), the "now" view as it is (portrait).
    const nat = () => cells.locator('img').evaluateAll((els) => els.map((i) => (i as HTMLImageElement).naturalWidth > (i as HTMLImageElement).naturalHeight));
    await expect.poll(nat).toEqual([false, false]);
    await page.getByTestId('rb-view-after').click();
    await expect.poll(nat).toEqual([true, true]);

    // Select only photo a, turn left.
    await page.getByTestId('rb-dir-left').click();
    await cells.locator(`xpath=self::*[@data-photo-id="${ra.id}"]`).getByTestId('rb-check').click();
    await expect(page.getByTestId('rb-count')).toContainText('2 枚中 1 枚を選択');
    await page.getByTestId('rb-go').click();
    await expect(page.getByTestId('rb-confirm')).toContainText('選んだ 1 枚');
    expect((await rows(page)).map(snap)).toEqual([snap(ra), ...untouchedBefore]); // nothing written before the confirmation
    await page.getByTestId('rb-cancel').click();
    expect((await rows(page)).map(snap)).toEqual([snap(ra), ...untouchedBefore]);
    await page.getByTestId('rb-go').click();
    await page.getByTestId('rb-apply').click();
    await expect(page.getByTestId('rb-done')).toContainText('1 枚を回転しました');
    await expect(page.getByTestId('rb-failed'), 'no failure list when every photo was rotated').toHaveCount(0);
    await expect(page.getByTestId('rb-close')).toBeEnabled(); // closing is only blocked while the batch is running
    const after = await rows(page);
    expect([after[0].w, after[0].h]).toEqual([200, 100]);
    expect(after[0].origHash, 'the original of the fixed photo is kept').toBe(ra.hash);
    expect(await colorAt(page, ra.id, 0.5, 0.75), 'left turn: left (red) side ends at the bottom').toBe('red');
    expect(after.slice(1).map(snap), 'the unselected photos are untouched').toEqual(untouchedBefore);

    // Batch undo: the exact earlier state returns.
    await page.getByTestId('rb-undo-all').click();
    await expect(page.getByTestId('rb-msg')).toContainText('まとめて元に戻しました');
    const undone = await rows(page);
    expect(undone[0].hash).toBe(ra.hash);
    expect(undone[0].origHash).toBeUndefined();
    expect(undone.slice(1).map(snap)).toEqual(untouchedBefore);
    await expect(cells).toHaveCount(2);
    await page.getByTestId('rb-close').click();
    await expect(page.getByTestId('rb-root')).toHaveCount(0);
  });
}

for (const vp of PHONES) {
  test.describe(`スマホ ${vp.name}`, () => {
    test.use({ viewport: { width: vp.width, height: vp.height } });
    suite(false);
  });
}
for (const vp of PCS) {
  test.describe(`PC ${vp.name}`, () => {
    test.use({ viewport: { width: vp.width, height: vp.height }, isMobile: false, hasTouch: false, userAgent: DESKTOP_UA });
    suite(true);
  });
}
