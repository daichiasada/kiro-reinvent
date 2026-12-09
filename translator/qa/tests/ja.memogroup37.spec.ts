import { expect, type Page, test } from '@playwright/test';
import { checkLayout, goTab, shot } from './helpers';

// US285-US288: Issue #37 Phase C. 続く写真 (3枚以上) は 1 枚のまとまりカードにサムネイルが並ぶ。表示だけで、保存データは変わらない。
const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const PHONES = [{ name: '360x800', width: 360, height: 800 }, { name: '412x915', width: 412, height: 915 }];
const PCS = [{ name: '1280x800', width: 1280, height: 800 }, { name: '1920x1080', width: 1920, height: 1080 }];
const LONG = '長い文章でスクロールできるようにします。'.repeat(3);
const scroller = (page: Page) => page.locator('.memo:has(.memo-head) .memo-scroll');

/** r1: 6 texts, 4 photos (group), 1 text, 2 photos (stay single), 6 texts. */
async function seed(page: Page, pc: boolean) {
  await page.goto('/');
  if (pc) await page.getByTestId('nav-memo').click(); else await goTab(page, 'memo');
  await expect(page.getByTestId('memo-new')).toBeVisible();
  await page.evaluate(async (long) => {
    const mk = async (hue: number) => {
      const c = document.createElement('canvas'); c.width = 400; c.height = 300;
      const g = c.getContext('2d')!; g.fillStyle = `hsl(${hue} 70% 50%)`; g.fillRect(0, 0, 400, 300);
      return new Promise<Blob>((r) => c.toBlob((x) => r(x!), 'image/jpeg', 0.8));
    };
    const base = Date.now() - 3_600_000;
    let t = base;
    const es: Record<string, unknown>[] = [];
    const text = (n: string) => es.push({ id: `t${n}`, reportId: 'r1', at: (t += 1000), kind: 'text', text: `項目${n} ${long}` });
    const photo = async (n: number) => es.push({ id: `p${n}`, reportId: 'r1', at: (t += 1000), kind: 'photo', photo: await mk(n * 50), caption: `写真の説明${n}` });
    for (let i = 1; i <= 6; i++) text(`A${i}`);
    for (let n = 1; n <= 4; n++) await photo(n);
    text('B');
    for (let n = 5; n <= 6; n++) await photo(n);
    for (let i = 1; i <= 6; i++) text(`C${i}`);
    const d = await new Promise<IDBDatabase>((res, rej) => { const q = indexedDB.open('retranslate'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    await new Promise<void>((res, rej) => {
      const tx = d.transaction(['reports', 'entries'], 'readwrite');
      tx.objectStore('reports').put({ id: 'r1', title: 'QA グループ', createdAt: Date.now(), updatedAt: Date.now() });
      for (const e of es) tx.objectStore('entries').put(e);
      tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error);
    });
    d.close();
    localStorage.setItem('currentReportId', 'r1');
  }, LONG);
  await page.reload();
  if (pc) await page.getByTestId('nav-memo').click(); else await goTab(page, 'memo');
  const row = page.getByTestId('memo-row').first();
  if (await row.isVisible().catch(() => false)) await row.click();
  await expect(page.getByTestId('memo-group')).toHaveCount(1);
}

const storedEntries = (page: Page) => page.evaluate(async () => {
  const d = await new Promise<IDBDatabase>((res, rej) => { const q = indexedDB.open('retranslate'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
  const all = await new Promise<Record<string, unknown>[]>((res, rej) => { const q = d.transaction('entries').objectStore('entries').getAll(); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
  d.close();
  return all.filter((e) => e.reportId === 'r1').sort((a, b) => (a.at as number) - (b.at as number)).map((e) => ({ id: e.id, kind: e.kind, keys: Object.keys(e).filter((k) => !['rev', 'photo', 'photoOriginal', 'caption', 'text'].includes(k)).sort().join(',') }));
});

function suite(pc: boolean) {
  test('US285 続く写真が 1 枚のカードにサムネイルで並び、2 枚だけの写真は今までどおり', async ({ page }) => {
    await seed(page, pc);
    const grid = page.getByTestId('memo-group-grid');
    await grid.scrollIntoViewIfNeeded();
    await expect(page.getByTestId('memo-group-thumb')).toHaveCount(4);
    // 6 + 1 + 6 texts and the 2 ungrouped photos are ordinary cards; the 4 grouped photos are not.
    await expect(page.getByTestId('memo-entry')).toHaveCount(15);
    const thumb = (await page.getByTestId('memo-group-thumb').first().boundingBox())!;
    expect(thumb.width).toBeGreaterThanOrEqual(40);
    expect(thumb.height).toBeGreaterThanOrEqual(40);
    await shot(page, `i37-group-${pc ? 'pc' : 'phone'}`);
    await checkLayout(page, `memo-group-${pc ? 'pc' : 'phone'}`, { tabbar: !pc });
  });

  test('US286 サムネイルを選ぶとその写真のトリミング・回転・削除・説明が使え、削除してもスクロールが動かない', async ({ page }) => {
    page.on('dialog', (d) => void d.accept());
    await seed(page, pc);
    const sc = scroller(page);
    const thumbs = page.getByTestId('memo-group-thumb');
    await thumbs.nth(1).scrollIntoViewIfNeeded();
    if (pc) { await thumbs.nth(1).focus(); await page.keyboard.press('Enter'); } else await thumbs.nth(1).click();
    await expect(page.getByTestId('memo-entry')).toHaveCount(16);
    await expect(page.getByTestId('memo-entry-crop')).toHaveCount(3 /* selected + 2 single photos */);
    const card = page.getByTestId('memo-group').getByTestId('memo-entry'); // the opened photo sits inside the group
    await expect(card).toHaveCount(1);
    await expect(card.getByLabel('写真の説明')).toHaveValue('写真の説明2');
    await expect(card.getByTestId('memo-entry-crop')).toBeVisible();
    await expect(card.getByTestId('memo-entry-rotate-right')).toBeVisible();
    await card.getByTestId('memo-entry-rotate-right').click();
    await expect(card.getByTestId('memo-entry-restore')).toBeVisible(); // rotated: 元に戻す appears
    await card.getByTestId('memo-entry-restore').click();
    await expect(card.getByTestId('memo-entry-restore')).toHaveCount(0);
    await card.getByTestId('memo-entry-crop').click();
    await expect(page.getByTestId('memo-crop')).toBeVisible();
    await page.keyboard.press('Escape');
    if (await page.getByTestId('memo-crop').isVisible()) await page.getByTestId('memo-crop').getByRole('button', { name: /キャンセル|閉じる|戻る/ }).first().click();
    await expect(page.getByTestId('memo-crop')).toHaveCount(0);
    // Caption edit persists.
    await card.getByLabel('写真の説明').fill('編集後の説明');
    await card.getByLabel('写真の説明').blur();
    await expect(card.getByTestId('caption-mic')).toBeVisible();
    await expect.poll(async () => page.evaluate(async () => {
      const d = await new Promise<IDBDatabase>((res, rej) => { const q = indexedDB.open('retranslate'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
      const e = await new Promise<{ caption?: string }>((res, rej) => { const q = d.transaction('entries').objectStore('entries').get('p2'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
      d.close(); return e.caption;
    })).toBe('編集後の説明');
    // Delete the selected photo from inside the group: scroll position stays.
    await card.scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
    const before = await sc.evaluate((e) => e.scrollTop);
    await card.getByTestId('memo-entry-delete').click();
    await expect(page.getByTestId('memo-group-thumb')).toHaveCount(3);
    await page.waitForTimeout(1200);
    // The browser may only clamp the position when the shorter list no longer scrolls that far.
    const now = await sc.evaluate((e) => ({ top: e.scrollTop, max: e.scrollHeight - e.clientHeight }));
    expect(Math.abs(now.top - Math.min(before, now.max)), `scrollTop ${before} -> ${now.top} (max ${now.max})`).toBeLessThanOrEqual(2);
    expect((await storedEntries(page)).filter((e) => e.kind === 'photo').map((e) => e.id)).toEqual(['p1', 'p3', 'p4', 'p5', 'p6']);
  });

  test('US287 展開で全部の写真が並び、間にメモを挿入するとまとまりが分かれ、開閉は覚えている', async ({ page }) => {
    await seed(page, pc);
    await page.getByTestId('memo-group-toggle').scrollIntoViewIfNeeded();
    await expect(page.getByTestId('memo-group-toggle')).toHaveText('展開');
    expect((await page.getByTestId('memo-group-toggle').boundingBox())!.height).toBeGreaterThanOrEqual(40);
    await page.getByTestId('memo-group-toggle').click();
    await expect(page.getByTestId('memo-group-toggle')).toHaveText('まとめる');
    await expect(page.getByTestId('memo-group-grid')).toHaveCount(0);
    await expect(page.getByTestId('memo-entry')).toHaveCount(19); // every photo is a card again
    // Remembered after a reload.
    await page.reload();
    if (pc) await page.getByTestId('nav-memo').click(); else await goTab(page, 'memo');
    await expect(page.getByTestId('memo-entry').first()).toBeVisible();
    await expect(page.getByTestId('memo-group-toggle')).toHaveText('まとめる');
    // Insert between the 1st and 2nd photo: 4 photos become 1 + 3, and the run of 3 is still a group.
    const card = page.getByTestId('memo-entry').filter({ has: page.locator('input[value="写真の説明1"]') });
    const ins = card.locator('xpath=ancestor::*[@data-testid="memo-group"]').getByTestId('memo-insert').first();
    await ins.scrollIntoViewIfNeeded();
    await ins.focus();
    await page.keyboard.press('Enter');
    await page.getByLabel('挿入するメモ').fill('写真の間のメモ');
    await page.getByTestId('memo-insert-save').click();
    await expect(page.getByTestId('memo-group')).toHaveCount(1);
    await expect(page.getByTestId('memo-group-toggle')).toHaveText('展開'); // new group (first photo p2) starts collapsed
    await expect(page.getByTestId('memo-group-thumb')).toHaveCount(3);
    expect(await page.locator('textarea').evaluateAll((els) => els.some((e) => (e as HTMLTextAreaElement).value === '写真の間のメモ'))).toBe(true);
  });

  test('US288 まとまりは表示だけで、保存データ・タイムライン・メモ一覧の件数は変わらない', async ({ page }) => {
    await seed(page, pc);
    const stored = await storedEntries(page);
    expect(stored).toHaveLength(19);
    expect(stored.every((e) => e.keys === 'at,id,kind,reportId'.split(',').sort().join(','))).toBe(true); // no groupId or other new field
    expect(stored.filter((e) => e.kind === 'photo')).toHaveLength(6);
    if (pc) await page.getByTestId('nav-timeline').click(); else await goTab(page, 'timeline');
    await expect(page.getByTestId('timeline')).toBeVisible();
    await expect(page.getByText('項目B').first()).toBeVisible(); // memo text shows as before
    // Back in the list: counts are all entries.
    if (pc) await page.getByTestId('nav-memo').click(); else await goTab(page, 'memo');
    if (!pc) await page.getByTestId('memo-back').click().catch(() => undefined);
    await expect(page.getByTestId('memo-row').first()).toContainText('写真 6');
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
