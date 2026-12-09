import { expect, type Page, test } from '@playwright/test';
import { checkLayout, goTab, shot } from './helpers';

// US276-US278: Issue #37 Phase A. 写真/メモを消してもスクロールが動かない、末尾に足したときだけ下へ、メモを後から途中に挿入。
const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const PHONES = [{ name: '360x800', width: 360, height: 800 }, { name: '412x915', width: 412, height: 915 }];
const PCS = [{ name: '1280x800', width: 1280, height: 800 }, { name: '1920x1080', width: 1920, height: 1080 }];
const N = 9;
const body = (i: number) => `項目${i} ${'長い文章でスクロールできるようにします。'.repeat(3)}`;

const scroller = (page: Page) => page.locator('.memo:has(.memo-head) .memo-scroll');
const entryTexts = (page: Page) => page.getByTestId('memo-entry').locator('textarea').evaluateAll((els) => els.map((e) => (e as HTMLTextAreaElement).value.slice(0, 6)));

async function addTyped(page: Page, text: string) {
  await page.getByTestId('memo-text').click();
  await page.getByLabel('下書き').fill(text);
  await page.getByTestId('memo-add-draft').click();
}

/** Opens the memo tab on whichever layout and fills a fresh report with N typed memos. */
async function setup(page: Page, pc: boolean) {
  await page.goto('/');
  if (pc) await page.getByTestId('nav-memo').click();
  else await goTab(page, 'memo');
  await page.getByTestId('memo-new').click();
  for (let i = 1; i <= N; i++) {
    await addTyped(page, body(i));
    await expect(page.getByTestId('memo-entry')).toHaveCount(i);
  }
}

function suite(pc: boolean) {
  test('US276 末尾に足すと下へ、途中のメモを削除してもスクロール位置が動かない', async ({ page }) => {
    page.on('dialog', (d) => void d.accept());
    await setup(page, pc);
    const sc = scroller(page);
    // Appending scrolls to the end.
    await expect.poll(async () => sc.evaluate((e) => e.scrollHeight - e.scrollTop - e.clientHeight), { timeout: 10_000 }).toBeLessThan(4);
    // Scroll to the middle and delete a visible entry.
    const top = await sc.evaluate((e) => { e.scrollTop = e.scrollHeight * 0.45; return e.scrollTop; });
    await page.waitForTimeout(300);
    const before = await sc.evaluate((e) => e.scrollTop);
    const target = await page.getByTestId('memo-entry').evaluateAll((els, st) => {
      const box = els[0].closest('.memo-scroll')!.getBoundingClientRect();
      return els.findIndex((el) => { const r = el.getBoundingClientRect(); return r.top > box.top + 5 && r.bottom < box.bottom - 5; });
    }, top);
    expect(target).toBeGreaterThan(0);
    await page.getByTestId('memo-entry-delete').nth(target).click();
    await expect(page.getByTestId('memo-entry')).toHaveCount(N - 1);
    await page.waitForTimeout(1200); // a smooth scroll would still be moving
    const after = await sc.evaluate((e) => e.scrollTop);
    expect(Math.abs(after - before), `scrollTop ${before} -> ${after}`).toBeLessThanOrEqual(2);
    await shot(page, `i37-delete-${pc ? 'pc' : 'phone'}`);
    // Appending afterwards still scrolls to the end.
    await addTyped(page, '末尾に追加');
    await expect(page.getByTestId('memo-entry')).toHaveCount(N);
    await expect.poll(async () => sc.evaluate((e) => e.scrollHeight - e.scrollTop - e.clientHeight), { timeout: 10_000 }).toBeLessThan(4);
  });

  test('US277 ここにメモを追加で、前後の間にメモが入りタイムラインも同じ順', async ({ page }) => {
    await setup(page, pc);
    const sc = scroller(page);
    const inserts = page.getByTestId('memo-insert');
    await expect(inserts).toHaveCount(N - 1); // none after the last entry (the bottom bar covers that)
    // Tap target and keyboard access.
    await inserts.nth(1).scrollIntoViewIfNeeded();
    const box = (await inserts.nth(1).boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(40);
    await inserts.nth(1).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('memo-insert-box')).toBeVisible();
    await expect(page.getByTestId('memo-insert-save')).toBeDisabled(); // empty text is not saved
    const y = await sc.evaluate((e) => e.scrollTop);
    await page.getByLabel('挿入するメモ').fill('あとから挿入したメモ');
    await page.getByTestId('memo-insert-save').click();
    await expect(page.getByTestId('memo-entry')).toHaveCount(N + 1);
    await expect(page.getByTestId('memo-insert-box')).toHaveCount(0);
    expect(await entryTexts(page)).toEqual(['項目1 長い', '項目2 長い', 'あとから挿入', '項目3 長い', '項目4 長い', '項目5 長い', '項目6 長い', '項目7 長い', '項目8 長い', '項目9 長い']);
    expect(Math.abs((await sc.evaluate((e) => e.scrollTop)) - y)).toBeLessThanOrEqual(2); // inserting does not jump to the bottom
    await checkLayout(page, `memo-insert-${pc ? 'pc' : 'phone'}`, { tabbar: !pc });
    await shot(page, `i37-insert-${pc ? 'pc' : 'phone'}`);
    // Order survives a reload (stored with its own timestamp between the neighbours).
    await page.reload();
    if (pc) await page.getByTestId('nav-memo').click(); else await goTab(page, 'memo');
    await expect(page.getByTestId('memo-entry').or(page.getByTestId('memo-row')).first()).toBeVisible(); // the open report is remembered across reloads
    if (!(await page.getByTestId('memo-entry').count())) await page.getByTestId('memo-row').first().click();
    await expect(page.getByTestId('memo-entry')).toHaveCount(N + 1);
    expect((await entryTexts(page)).slice(1, 5)).toEqual(['項目2 長い', 'あとから挿入', '項目3 長い', '項目4 長い']);
    // Timeline lists the memos in the same order.
    if (pc) await page.getByTestId('nav-timeline').click(); else await goTab(page, 'timeline');
    await expect(page.getByTestId('timeline')).toBeVisible();
    await expect(page.getByText('あとから挿入したメモ').first()).toBeVisible();
    const text = await page.getByTestId('timeline').innerText();
    const idx = ['項目2 ', 'あとから挿入したメモ', '項目3 '].map((s) => text.indexOf(s));
    expect(idx.every((i) => i >= 0), `timeline text: ${idx}`).toBe(true);
    expect(idx[0]).toBeLessThan(idx[1]);
    expect(idx[1]).toBeLessThan(idx[2]);
  });

  test('US278 挿入のキャンセルでは何も増えない', async ({ page }) => {
    await setup(page, pc);
    await page.getByTestId('memo-insert').first().click();
    await page.getByLabel('挿入するメモ').fill('入れない');
    await page.getByTestId('memo-insert-cancel').click();
    await expect(page.getByTestId('memo-insert-box')).toHaveCount(0);
    await expect(page.getByTestId('memo-entry')).toHaveCount(N);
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
