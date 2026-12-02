import { expect, type Page, test } from '@playwright/test';
import { checkLayout, goTab, shot } from './helpers';

// US173-US176 (Issue #22): 字幕で保存した内容を、あとから字幕タブの「過去の字幕」で見る。

async function run(page: Page, opts: { photo?: boolean } = {}) {
  await page.getByTestId('cap-toggle').click();
  await expect(page.locator('.status')).toHaveText(/LIVE/);
  await expect(page.locator('.sub-line:not(.partial) .ja').first()).toContainText(/[ぁ-んァ-ン一-龥]/, { timeout: 40_000 });
  if (opts.photo) {
    await expect.poll(() => page.evaluate(() => (document.querySelector('video.bg-video') as HTMLVideoElement)?.videoWidth)).toBeGreaterThan(0);
    await page.getByTestId('cap-photo').click();
    await page.getByTestId('cap-review-save').click();
    await expect(page.getByTestId('cap-photo-count')).toHaveText('1');
  }
  await page.getByTestId('cap-toggle').click();
  await expect(page.locator('.status')).toContainText('停止中');
}
const openPast = async (page: Page) => {
  await page.getByTestId('cap-past').click();
  await expect(page.getByTestId('cap-hist')).toBeVisible();
};
const closePast = (page: Page) => page.keyboard.press('Escape');

test('US173 まだ字幕を使っていないときは、空の案内が出る', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/');
  await goTab(page, 'subs');
  await openPast(page);
  await expect(page.getByTestId('cap-hist-empty')).toContainText('保存された字幕はまだありません');
  await expect(page.getByTestId('cap-hist-run')).toHaveCount(0);
  await shot(page, '173-cap-hist-empty');
  await checkLayout(page, 'cap-hist-empty');
});

test('US174 字幕を止めたあと、離れても再読み込みしても、過去の字幕に本文と写真が残り、コピーできる', async ({ page }) => {
  await page.goto('/');
  await goTab(page, 'subs');
  await expect(page.getByTestId('cap-past')).toBeVisible();
  await run(page, { photo: true });
  await goTab(page, 'conv');
  await page.reload();
  await goTab(page, 'subs');
  await openPast(page);
  await expect(page.getByTestId('cap-hist-run')).toHaveCount(1);
  await expect(page.getByTestId('cap-hist-run')).toContainText('写真 1 枚');
  await page.getByTestId('cap-hist-run').click();
  await expect(page.getByTestId('cap-hist-detail')).toBeVisible();
  const lines = page.getByTestId('cap-hist-line');
  await expect.poll(() => lines.count()).toBeGreaterThan(0);
  await expect(lines.first().locator('.ja')).toContainText(/[ぁ-んァ-ン一-龥]/);
  await expect(lines.first().locator('.en')).toContainText(/welcome|invent/i);
  // 日本語は英語より大きい (字幕画面と同じ 1.3 倍)。
  const [ja, en] = await lines.first().evaluate((el) => [parseFloat(getComputedStyle(el.querySelector('.ja')!).fontSize), parseFloat(getComputedStyle(el.querySelector('.en')!).fontSize)]);
  expect(ja / en).toBeCloseTo(1.3, 1);
  await expect(page.getByTestId('cap-hist-photos').locator('img')).toHaveCount(1);
  await expect.poll(() => page.getByTestId('cap-hist-photos').locator('img').evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0);
  await shot(page, '174-cap-hist-detail');

  await page.getByTestId('cap-hist-copy').click();
  await expect(page.getByTestId('cap-hist-copy')).toContainText('コピー済');
  const clip = await page.evaluate(() => navigator.clipboard.readText());
  expect(clip).toMatch(/welcome|invent/i);
  expect(clip).toMatch(/[ぁ-んァ-ン一-龥]/);
  expect(clip.indexOf((await lines.first().locator('.ja').textContent())!)).toBe(0); // 日本語が先、時間順

  await page.getByTestId('cap-hist-back').click();
  await expect(page.getByTestId('cap-hist-run')).toHaveCount(1);
});

test('US175 字幕を2回使うと、新しい順に並ぶ。360px でも崩れない', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/');
  await goTab(page, 'subs');
  await run(page, { photo: true });
  await page.reload(); // 撮った写真のサムネイルは画面の状態なので、2 回目の前に消す (サムネイルの拡大ボタンは 360px で 37px 幅の既存の挙動)
  await goTab(page, 'subs');
  await run(page);
  await openPast(page);
  const runs = page.getByTestId('cap-hist-run');
  await expect(runs).toHaveCount(2);
  await expect(runs.nth(0)).not.toContainText('写真'); // 2 回目 (写真なし) が先頭
  await expect(runs.nth(1)).toContainText('写真 1 枚');
  await shot(page, '175-cap-hist-list');
  await checkLayout(page, 'cap-hist-list');
  await closePast(page);
  await expect(page.getByTestId('cap-hist')).toHaveCount(0);
  await checkLayout(page, 'captions-with-past');
});

test('US176 長い字幕 (500 行) も最後まで開ける', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/');
  await goTab(page, 'subs');
  await page.evaluate(async () => {
    const d = await new Promise<IDBDatabase>((res, rej) => {
      const q = indexedDB.open('retranslate-oplog', 1);
      q.onupgradeneeded = () => {
        if (!q.result.objectStoreNames.contains('ops')) q.result.createObjectStore('ops', { keyPath: 'id' }).createIndex('at', 'at');
        if (!q.result.objectStoreNames.contains('texts')) q.result.createObjectStore('texts', { keyPath: 'id' });
      };
      q.onsuccess = () => res(q.result);
      q.onerror = () => rej(q.error);
    });
    const at = Date.now() - 3_600_000;
    const lines = Array.from({ length: 500 }, (_, i) => ({ at: at + i * 5000, en: `Line number ${i + 1} of a long keynote talk.`, ja: `長い基調講演の ${i + 1} 行目です。` }));
    const tx = d.transaction(['ops', 'texts'], 'readwrite');
    tx.objectStore('ops').put({ id: 'seed-long', kind: 'captions', at, end: at + 2_600_000, updatedAt: at + 2_600_000, done: true, v: 1, data: { lines: 500, ar: false, textSaved: true, stability: 'high', photoIds: [] } });
    tx.objectStore('texts').put({ id: 'seed-long', at, lines, bytes: 500 * 100 });
    await new Promise((res) => (tx.oncomplete = () => res(null)));
    d.close();
  });
  await openPast(page);
  await expect(page.getByTestId('cap-hist-run')).toContainText('500 行');
  await page.getByTestId('cap-hist-run').click();
  await expect(page.getByTestId('cap-hist-line')).toHaveCount(500);
  await expect(page.getByTestId('cap-hist-line').last()).toContainText('500 行目');
  await checkLayout(page, 'cap-hist-long');
  await page.getByTestId('cap-hist-copy').click();
  expect((await page.evaluate(() => navigator.clipboard.readText())).split('\n\n')).toHaveLength(500);
});
