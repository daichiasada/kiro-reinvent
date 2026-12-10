import { expect, type Page, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { checkLayout, clearBackup, shot, storeCount, trackBackup } from './helpers';

// US256-US261: Issue #35 PC 用のシェル (左サイドバー、2 ペイン、初回の復元、マイクの無い PC)。
// PC は viewport 1280x800 / 1920x1080、isMobile false、hasTouch false (= pointer: fine, hover: hover)。スマホ側は下部タブバーのまま。
// 試験データは IndexedDB に app の実スキーマで直接入れる (試験用の入口は app に無い)。

const png64 = readFileSync(path.join(import.meta.dirname, '../media/menu.png')).toString('base64');
const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const PCS = [{ name: '1280x800', width: 1280, height: 800 }, { name: '1920x1080', width: 1920, height: 1080 }];
const PHONES = [{ name: '412x915', width: 412, height: 915 }, { name: '360x780', width: 360, height: 780 }, { name: '915x412', width: 915, height: 412 }, { name: '740x360', width: 740, height: 360 }];
// サイドバーの並びと数字キー: 1 イベント、2 会話、3 カメラ、4 メモ、5 位置、6 タイムライン、7 字幕、8 質問、9 ハンズオン、0 データ管理。
const TABS = ['events', 'conv', 'cam', 'memo', 'map', 'timeline', 'subs', 'ask', 'handson', 'data'] as const;
const TITLES: Record<string, string> = { conv: '会話', subs: '字幕', cam: 'カメラ', ask: '質問', timeline: 'タイムライン', events: 'イベント', map: '位置', memo: 'メモ', handson: 'ハンズオン', data: 'データ管理' };

/** Opens the app and waits for the shell. */
async function open(page: Page) {
  await page.goto('/');
  await expect(page.getByTestId('desk-shell')).toBeVisible();
}

/** Writes memos, a conversation, a caption run and two day items straight into the app's databases, then reloads. */
async function seed(page: Page) {
  await page.getByTestId('nav-memo').click(); // the app creates its databases when a view needs them
  await page.getByTestId('nav-timeline').click();
  await expect(page.getByTestId('timeline')).toBeVisible();
  await page.evaluate(async (b64) => {
    const open = (name: string, upgrade?: (d: IDBDatabase) => void) => new Promise<IDBDatabase>((res, rej) => {
      const q = indexedDB.open(name, ...(upgrade ? [1] : []));
      if (upgrade) q.onupgradeneeded = () => upgrade(q.result);
      q.onsuccess = () => res(q.result);
      q.onerror = () => rej(q.error);
    });
    const put = (db: IDBDatabase, store: string, rows: unknown[]) => new Promise<void>((res, rej) => {
      const tx = db.transaction(store, 'readwrite');
      rows.forEach((r) => tx.objectStore(store).put(r));
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
    const t = (s: string) => +new Date(s);
    const photo = await fetch(`data:image/png;base64,${b64}`).then((r) => r.blob());
    const main = await open('retranslate');
    await put(main, 'reports', [
      { id: 'qa-pc-r1', title: 'qa-pc メモ一', createdAt: t('2026-11-30T09:00:00-08:00'), updatedAt: t('2026-11-30T10:00:00-08:00') },
      { id: 'qa-pc-r2', title: 'qa-pc メモ二', createdAt: t('2026-11-29T09:00:00-08:00'), updatedAt: t('2026-11-29T10:00:00-08:00') },
    ]);
    await put(main, 'entries', [
      { id: 'qa-pc-e1', reportId: 'qa-pc-r1', at: t('2026-11-30T09:30:00-08:00'), kind: 'text', text: 'qa-pc-memo-one 本文' },
      { id: 'qa-pc-e2', reportId: 'qa-pc-r1', at: t('2026-11-30T09:40:00-08:00'), kind: 'photo', photo, caption: 'qa-pc-photo' },
      { id: 'qa-pc-e3', reportId: 'qa-pc-r2', at: t('2026-11-29T09:30:00-08:00'), kind: 'text', text: 'qa-pc-memo-two 本文' },
    ]);
    await put(main, 'convSessions', [{
      id: 'qa-pc-conv', startedAt: t('2026-11-30T15:00:00-08:00'), endedAt: t('2026-11-30T15:05:00-08:00'), title: 'qa-pc-conv-title', langs: ['ja', 'en'],
      items: [{ id: 'qa-pc-ci1', at: t('2026-11-30T15:01:00-08:00'), lang: 'ja', text: 'こんにちは qa-pc', translated: 'Hello qa-pc' }],
    }]);
    main.close();
    const op = await open('retranslate-oplog', (d) => {
      if (!d.objectStoreNames.contains('ops')) d.createObjectStore('ops', { keyPath: 'id' }).createIndex('at', 'at');
      if (!d.objectStoreNames.contains('texts')) d.createObjectStore('texts', { keyPath: 'id' });
    });
    const at = t('2026-11-30T08:35:00-08:00');
    await put(op, 'ops', [{ id: 'qa-pc-cap', kind: 'captions', at, end: at + 30 * 60_000, updatedAt: at + 30 * 60_000, done: true, v: 1, data: { lines: 1, ar: false, textSaved: true, stability: 'high', photoIds: [] } }]);
    await put(op, 'texts', [{ id: 'qa-pc-cap', at, bytes: 100, lines: [{ at, en: 'qa-pc-caption line', ja: 'qa-pc 字幕の行' }] }]);
    op.close();
  }, png64);
  await page.reload();
  await expect(page.getByTestId('desk-shell')).toBeVisible();
}

for (const vp of PCS) {
  test.describe(`PC ${vp.name}`, () => {
    test.use({ viewport: { width: vp.width, height: vp.height }, isMobile: false, hasTouch: false, userAgent: DESKTOP_UA });

    test(`US256 PC シェル (${vp.name}): 左のサイドバーから 10 個のタブすべてに行け、下部タブバーは無く、数字キーでも切り替わる`, async ({ page }) => {
      await open(page);
      await expect(page.locator('nav.tabbar')).toHaveCount(0);
      await expect(page.getByTestId('nav-more')).toHaveCount(0);
      await expect(page.getByTestId('nav-signout')).toBeVisible();
      for (const id of TABS) {
        await page.getByTestId(`nav-${id}`).click();
        await expect(page.getByTestId(`nav-${id}`)).toHaveAttribute('aria-current', 'page');
        await expect(page.getByTestId('desk-title')).toHaveText(TITLES[id]);
      }
      // 数字キー: 入力欄にフォーカスが無いときだけ。
      await page.getByTestId('nav-conv').click();
      await page.locator('body').click({ position: { x: vp.width - 5, y: vp.height - 5 } });
      await page.keyboard.press('4');
      await expect(page.getByTestId('desk-title')).toHaveText('メモ');
      await page.keyboard.press('0');
      await expect(page.getByTestId('desk-title')).toHaveText('データ管理');
      await page.keyboard.press('2');
      await expect(page.getByTestId('desk-title')).toHaveText('会話');
      await page.getByTestId('conv-input').click();
      await page.keyboard.type('5');
      await expect(page.getByTestId('desk-title')).toHaveText('会話'); // typing in a field does not switch tabs
      await expect(page.getByTestId('conv-input')).toHaveValue('5');
      await shot(page, `256-pc-shell-${vp.name}`);
    });

    test(`US257 PC のタイムラインとメモ (${vp.name}): 一覧の右に詳細が並び、選び直しと閉じるができる`, async ({ page }) => {
      await open(page);
      await seed(page);
      await page.getByTestId('nav-timeline').click();
      await page.getByRole('tab', { name: /^11\/30/ }).click();
      await expect(page.getByTestId('tl-pane-empty')).toBeVisible();
      await expect(page.getByTestId('tl-item').first()).toBeVisible();
      // Issue #41: captions open as a centered full-width reading surface, so use non-caption rows for the side-by-side check.
      const items = page.locator('[data-testid="tl-item"]:not([data-kind="captions"])');
      const n = await items.count();
      expect(n).toBeGreaterThanOrEqual(2);
      await items.nth(0).locator('.tl-main').click();
      await expect(page.getByTestId('tl-detail')).toBeVisible();
      await expect(page.getByTestId('tl-pane-empty')).toHaveCount(0);
      // 一覧は見えたまま (シートが覆わない)。
      await expect(items.nth(1)).toBeVisible();
      const first = await page.getByTestId('tl-detail-title').textContent();
      await items.nth(1).locator('.tl-main').click();
      await expect(page.getByTestId('tl-detail')).toBeVisible();
      await expect.poll(() => page.getByTestId('tl-detail-title').textContent()).not.toBe(first);
      await shot(page, `257-pc-timeline-${vp.name}`);
      await page.getByTestId('tl-pane-close').click();
      await expect(page.getByTestId('tl-pane-empty')).toBeVisible();
      await checkLayout(page, `pc-timeline-${vp.name}`, { tabbar: false });

      // Captions use the whole content width (the list is hidden) and can return to the list.
      const cap = page.locator('[data-testid="tl-item"][data-kind="captions"]').first();
      await cap.locator('.tl-main').click();
      await expect(page.getByTestId('tl-cap-full')).toBeVisible();
      await expect(page.getByTestId('timeline')).toHaveCount(0);
      await page.getByTestId('tl-pane-close').click();
      await expect(page.getByTestId('timeline')).toBeVisible();

      await page.getByTestId('nav-memo').click();
      await expect(page.getByTestId('memo-pane-empty')).toBeVisible();
      await expect(page.getByTestId('memo-row')).toHaveCount(2);
      await page.getByTestId('memo-row').filter({ hasText: 'qa-pc メモ一' }).click();
      await expect(page.getByText('qa-pc-memo-one 本文')).toBeVisible();
      await expect(page.getByTestId('memo-row').first()).toBeVisible(); // the list stays next to the memo
      await expect(page.getByTestId('memo-pane-empty')).toHaveCount(0);
      await page.getByTestId('memo-row').filter({ hasText: 'qa-pc メモ二' }).click();
      await expect(page.getByText('qa-pc-memo-two 本文')).toBeVisible();
      await expect(page.getByText('qa-pc-memo-one 本文')).toHaveCount(0);
      await page.getByTestId('memo-new').click();
      await expect(page.getByTestId('memo-pane-empty')).toHaveCount(0);
      await shot(page, `257-pc-memo-${vp.name}`);
      await checkLayout(page, `pc-memo-${vp.name}`, { tabbar: false });
    });

    test(`US258 PC の過去の字幕と会話の履歴 (${vp.name}): シートの中が左一覧と右詳細に分かれる`, async ({ page }) => {
      await open(page);
      await seed(page);
      await page.getByTestId('nav-subs').click();
      await page.getByTestId('cap-past').click();
      const cap = page.getByTestId('cap-hist-split');
      await expect(cap).toBeVisible();
      await expect(page.getByTestId('cap-hist-split-empty')).toBeVisible();
      await page.getByTestId('cap-hist-run').first().click();
      await expect(page.getByTestId('cap-hist-split-empty')).toHaveCount(0);
      await expect(page.getByTestId('cap-hist-line').first()).toContainText('qa-pc-caption line');
      await expect(page.getByTestId('cap-hist-run').first()).toBeVisible(); // the list stays
      await shot(page, `258-pc-cap-hist-${vp.name}`);
      await checkLayout(page, `pc-cap-hist-${vp.name}`, { tabbar: false });
      await page.keyboard.press('Escape');
      await expect(cap).toHaveCount(0);

      await page.getByTestId('nav-conv').click();
      await page.getByTestId('conv-history-open').click();
      await expect(page.getByTestId('conv-hist-split')).toBeVisible();
      await expect(page.getByTestId('conv-hist-split-empty')).toBeVisible();
      await page.getByTestId('conv-session').first().click();
      await expect(page.getByTestId('conv-hist-split-empty')).toHaveCount(0);
      await expect(page.getByTestId('conv-detail')).toContainText('qa-pc');
      await expect(page.getByTestId('conv-session').first()).toBeVisible();
      await shot(page, `258-pc-conv-hist-${vp.name}`);
      await checkLayout(page, `pc-conv-hist-${vp.name}`, { tabbar: false });
    });

    test(`US261 PC の各タブ (${vp.name}): 横にはみ出さず、操作できる大きさで、フォーカスリングが出る`, async ({ page }) => {
      await open(page);
      for (const id of ['conv', 'subs', 'events', 'ask', 'data'] as const) {
        await page.getByTestId(`nav-${id}`).click();
        await expect(page.getByTestId('desk-title')).toHaveText(TITLES[id]);
        await checkLayout(page, `pc-${id}-${vp.name}`, { tabbar: false });
      }
      await page.getByTestId('nav-conv').focus();
      await page.keyboard.press('Tab');
      const ring = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (!el) return null;
        const s = getComputedStyle(el);
        return { tag: el.tagName, outline: s.outlineStyle, width: parseFloat(s.outlineWidth), shadow: s.boxShadow };
      });
      expect(ring && (ring.outline !== 'none' && ring.width > 0 || ring.shadow !== 'none'), JSON.stringify(ring)).toBe(true);
    });
  });
}

// 初回の復元: 先に PC の 1 つ目の文脈でバックアップを作り (app 自身のバックアップ処理)、データの無い 2 つ目の文脈で案内から復元する。
test.describe('PC 初回の復元', () => {
  test.use({ viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false, userAgent: DESKTOP_UA });
  // US259 makes a real backup for the test user. Remove it afterwards so it does not leak into ja.backup (stale data.json).
  let backups = new Set<string>();
  test.beforeEach(({ page }) => { backups = trackBackup(page); });
  test.afterEach(() => clearBackup(backups));

  test('US259 PC 初回: ローカルが空でバックアップがあると案内が出て、1 回の操作でデータ管理の復元に着き、復元できる', async ({ page, browser }) => {
    // 1) the "phone": seed, then 今すぐバックアップ through the app.
    await open(page);
    await seed(page);
    await page.getByTestId('nav-data').click();
    await expect(page.getByTestId('backup-box')).toBeVisible();
    const last = await page.getByTestId('backup-last').textContent();
    await page.getByTestId('backup-now').click();
    await expect(page.getByTestId('backup-last')).not.toHaveText(last!, { timeout: 90_000 });
    await expect(page.getByTestId('backup-remote')).toContainText('写真', { timeout: 30_000 });

    // 2) a fresh PC browser: signed in, nothing stored locally.
    const ctx = await browser.newContext({ storageState: '.auth/state.json', viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false, userAgent: DESKTOP_UA, locale: 'ja-JP' });
    try {
      const pc = await ctx.newPage();
      await open(pc);
      await expect(pc.getByTestId('pc-empty')).toBeVisible({ timeout: 30_000 });
      await expect(pc.getByTestId('pc-empty')).toContainText('この PC にはまだデータがありません');
      await expect(pc.getByTestId('pc-empty')).toContainText('スマホ側のデータは変わりません');
      await shot(pc, '259-pc-empty');
      await checkLayout(pc, 'pc-empty', { tabbar: false });
      // The notice follows the tab, but not in データ管理 itself.
      await pc.getByTestId('nav-memo').click();
      await expect(pc.getByTestId('pc-empty')).toBeVisible();

      await pc.getByTestId('pc-empty-restore').click();
      await expect(pc.getByTestId('desk-title')).toHaveText('データ管理');
      await expect(pc.getByTestId('backup-restore')).toBeFocused({ timeout: 15_000 });
      await expect(pc.getByTestId('pc-empty')).toHaveCount(0);
      await pc.getByTestId('backup-restore').click();
      await pc.getByRole('alertdialog').getByRole('button', { name: '復元する' }).click();
      await expect.poll(() => storeCount(pc, 'reports'), { timeout: 90_000 }).toBeGreaterThanOrEqual(2);
      await pc.getByTestId('nav-memo').click();
      await expect(pc.getByTestId('memo-row').filter({ hasText: 'qa-pc メモ一' })).toBeVisible();
      await expect(pc.getByTestId('pc-empty')).toHaveCount(0); // data exists now
      await shot(pc, '259-pc-restored');
    } finally {
      await ctx.close();
    }
  });

  test('US262 PC 初回の案内: 閉じると同じブラウザでは二度と出ない', async ({ page }) => {
    await open(page);
    await expect(page.getByTestId('pc-empty')).toBeVisible({ timeout: 30_000 });
    await page.getByRole('button', { name: 'この案内を閉じる' }).click();
    await expect(page.getByTestId('pc-empty')).toHaveCount(0);
    await page.reload();
    await expect(page.getByTestId('desk-shell')).toBeVisible();
    await page.getByTestId('nav-memo').click();
    await page.waitForTimeout(1500);
    await expect(page.getByTestId('pc-empty')).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem('pcEmptyDismissed'))).toBe('1');
  });
});

// マイクもカメラも無い PC (getUserMedia が NotFoundError)。
test.describe('PC マイク無し', () => {
  test.use({ viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false, userAgent: DESKTOP_UA });

  test('US260 マイクもカメラも無い PC: 会話・カメラ・字幕に「マイクまたはカメラが見つかりません」と分かる文言が出て、画面は崩れない', async ({ page }) => {
    await page.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('Requested device not found', 'NotFoundError'); };
      navigator.mediaDevices.enumerateDevices = async () => [];
    });
    await open(page);
    const msg = 'マイクまたはカメラが見つかりません';
    await page.getByTestId('nav-cam').click();
    await expect(page.getByText(msg).first()).toBeVisible({ timeout: 30_000 });
    await shot(page, '260-pc-no-cam');
    await checkLayout(page, 'pc-no-cam', { tabbar: false });

    await page.getByTestId('nav-conv').click();
    await expect(page.getByText(msg).first()).toBeVisible({ timeout: 30_000 });
    await shot(page, '260-pc-no-mic-conv');
    await checkLayout(page, 'pc-no-mic-conv', { tabbar: false });

    await page.getByTestId('nav-subs').click();
    await expect(page.getByText(msg).first()).toBeVisible({ timeout: 30_000 });
    await shot(page, '260-pc-no-mic-subs');
    await checkLayout(page, 'pc-no-mic-subs', { tabbar: false });
    await expect(page.getByTestId('desk-shell')).toBeVisible();
  });
});

// スマホ (縦も横も) は今までどおり下部タブバー。サイドバーも PC 用シェルも出ない。
for (const vp of PHONES) {
  test.describe(`スマホ ${vp.name}`, () => {
    test.use({ viewport: { width: vp.width, height: vp.height } });

    test(`US256 スマホ (${vp.name}): 下部タブバーのまま。サイドバーと PC 用シェルは出ない`, async ({ page }) => {
      await page.goto('/');
      await expect(page.locator('nav.tabbar')).toBeVisible();
      await expect(page.getByTestId('nav-conv')).toBeVisible();
      await expect(page.getByTestId('nav-more')).toBeVisible();
      await expect(page.getByTestId('desk-shell')).toHaveCount(0);
      expect(await page.evaluate(() => matchMedia('(min-width: 900px) and (pointer: fine) and (hover: hover)').matches)).toBe(false);
      await checkLayout(page, `phone-${vp.name}`);
      // その他 sheet still holds the rest
      await page.getByTestId('nav-more').click();
      await expect(page.getByTestId('nav-data')).toBeVisible();
      await expect(page.getByTestId('desk-shell')).toHaveCount(0);
    });
  });
}
