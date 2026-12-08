import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { goTab, shot } from './helpers';

// Issue #4: 共有リンク. タイムライン全体のスナップショットを、未認証の別ページ (/share/) から読む。
// 「共有に出さない」にした項目は次の発行から除かれる。取り消すと以後は見られない。写真を含む。

const photoFile = path.join(import.meta.dirname, '../media/menu.png');
const png64 = readFileSync(photoFile).toString('base64');

async function seed(page: Page) {
  await page.goto('/');
  await goTab(page, 'timeline');
  await expect(page.getByTestId('timeline')).toBeVisible();
  await page.evaluate(async (b64) => {
    const blob = () => fetch(`data:image/png;base64,${b64}`).then((r) => r.blob());
    const open = (name: string) => new Promise<IDBDatabase>((res, rej) => { const q = indexedDB.open(name); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    const put = (db: IDBDatabase, store: string, rows: unknown[]) => new Promise<void>((res, rej) => {
      const tx = db.transaction(store, 'readwrite');
      rows.forEach((r) => tx.objectStore(store).put(r));
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
    const t = (s: string) => +new Date(s);
    const main = await open('retranslate');
    const photo = await blob();
    await put(main, 'reports', [{ id: 'qa-sh-r1', title: 'qa-sh 出張メモ', createdAt: t('2026-11-30T09:00:00-08:00'), updatedAt: t('2026-11-30T09:00:00-08:00') }]);
    await put(main, 'entries', [
      { id: 'qa-sh-public', reportId: 'qa-sh-r1', at: t('2026-11-30T10:00:00-08:00'), kind: 'text', text: 'qa-sh-public 公開してよいメモ' },
      { id: 'qa-sh-secret', reportId: 'qa-sh-r1', at: t('2026-11-30T11:00:00-08:00'), kind: 'text', text: 'qa-sh-secret 共有に出さないメモ' },
      { id: 'qa-sh-photo', reportId: 'qa-sh-r1', at: t('2026-11-30T12:00:00-08:00'), kind: 'photo', photo, caption: 'qa-sh-photo 共有する写真' },
    ]);
    main.close();
  }, png64);
  await page.reload();
  await goTab(page, 'timeline');
}

const openDetail = async (page: Page, text: string) => {
  await page.getByTestId('tl-item').filter({ hasText: text }).first().click();
  await expect(page.getByTestId('tl-detail')).toBeVisible();
};

test('US141 共有リンク: 発行したタイムラインを未認証のページから見られ、「共有に出さない」にした項目は入らない。写真も見られる。取り消すと見られなくなる', async ({ page, browser }) => {
  await seed(page);
  await page.getByRole('tab', { name: /^11\/30/ }).click();

  // 共有に出さない one memo before publishing.
  await openDetail(page, 'qa-sh-secret');
  await page.getByTestId('tl-share-hide').click();
  await expect(page.getByText('次に発行する共有リンクには、この項目を入れません')).toBeVisible();
  await page.keyboard.press('Escape');

  // Publish.
  await page.getByTestId('tl-share-open').click();
  const sheet = page.getByTestId('tl-share-sheet');
  await expect(sheet).toBeVisible();
  // 参照モード (Issue #35): メモは既定でオフ。このテストはメモの除外を見るので、オーナーが自分で入れる。
  await sheet.getByRole('switch', { name: 'メモ', exact: true }).click();
  await sheet.getByTestId('tl-share-publish').click();
  await expect(page.getByTestId('tl-share-new-url')).toBeVisible({ timeout: 20_000 });
  const urlText = await page.getByTestId('tl-share-new-url').textContent();
  const url = urlText!.match(/https:\/\/\S+/)![0];
  await shot(page, '141-share-sheet');

  // Open the link as a brand new, unauthenticated browser context: no cookies, no Cognito session at all.
  const viewer = await browser.newContext();
  const vp = await viewer.newPage();
  await vp.goto(url);
  await expect(vp.getByText('共有されたタイムライン')).toBeVisible();
  await expect(vp.getByText('qa-sh-public')).toBeVisible();
  await expect(vp.getByText('qa-sh-secret')).toHaveCount(0); // 共有に出さない item is excluded
  await expect(vp.locator('img[alt*="qa-sh-photo"]').first()).toBeVisible(); // the photo itself comes through
  await shot(vp, '141-share-viewer');

  // The share sheet is still open from publishing; it lists the new share. Revoke it.
  await expect(sheet.getByTestId('tl-share-row').first()).toBeVisible();
  const before = await sheet.getByTestId('tl-share-row').count();
  expect(before).toBeGreaterThan(0);
  await sheet.getByTestId('tl-share-revoke').first().click();
  await page.getByRole('alertdialog').getByRole('button', { name: '取り消す' }).click();
  await expect(sheet.getByTestId('tl-share-row')).toHaveCount(before - 1);

  // The same link no longer serves the data.
  await vp.reload();
  await expect(vp.getByText('この共有は取り消されています')).toBeVisible();
  // Clean up links left over from earlier runs of this user so the test stays re-runnable.
  while ((await sheet.getByTestId('tl-share-row').count()) > 0) {
    const n = await sheet.getByTestId('tl-share-row').count();
    await sheet.getByTestId('tl-share-revoke').first().click();
    await page.getByRole('alertdialog').getByRole('button', { name: '取り消す' }).click();
    await expect(sheet.getByTestId('tl-share-row')).toHaveCount(n - 1);
  }
  await viewer.close();
});

test('US141b 共有リンクが未発行・URL が不正なときは、その場で分かるメッセージが出る', async ({ browser }) => {
  const viewer = await browser.newContext();
  const vp = await viewer.newPage();
  await vp.goto('https://d2bf5zclm989ck.cloudfront.net/share/');
  await expect(vp.getByText('共有リンクが正しくありません')).toBeVisible();
  await vp.goto('https://d2bf5zclm989ck.cloudfront.net/share/#00000000-0000-0000-0000-000000000000');
  await expect(vp.getByText('開けませんでした')).toBeVisible();
  await expect(vp.getByText(/見つかりません/)).toBeVisible();
  await viewer.close();
});
