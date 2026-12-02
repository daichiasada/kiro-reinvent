import { expect, test, devices, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { checkLayout } from './helpers';

// ハンズオン tab (Issue #16, phase 1). Real getDisplayMedia needs a human to pick a screen, so these tests
// replace navigator.mediaDevices.getDisplayMedia with a stub that returns a canvas MediaStream showing lab-like text.
// Everything after the stream (frame grab, JPEG, Rekognition OCR on the real service, IndexedDB, memo, export) is real.
const { defaultBrowserType: _ignored, ...desktop } = devices['Desktop Chrome'];

async function stubScreen(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __screenTracks: MediaStreamTrack[] };
    w.__screenTracks = [];
    navigator.mediaDevices.getDisplayMedia = async () => {
      const c = document.createElement('canvas');
      c.width = 1280;
      c.height = 720;
      const g = c.getContext('2d')!;
      let n = 0;
      const draw = () => {
        g.fillStyle = '#ffffff';
        g.fillRect(0, 0, 1280, 720);
        g.fillStyle = '#000000';
        g.font = 'bold 64px sans-serif';
        g.fillText('AWS Lab Step 1', 80, 160);
        g.font = '48px sans-serif';
        g.fillText('Create an S3 bucket', 80, 300);
        g.fillText('Open the Amazon Bedrock console', 80, 420);
        g.fillRect(1200 + (n++ % 2), 700, 2, 2); // keeps the stream producing frames
      };
      draw();
      const t = setInterval(draw, 200);
      const s = c.captureStream(5);
      s.getTracks().forEach((tr) => {
        w.__screenTracks.push(tr);
        tr.addEventListener('ended', () => clearInterval(t));
        const stop = tr.stop.bind(tr);
        tr.stop = () => { clearInterval(t); stop(); };
      });
      return s;
    };
  });
}
const live = (page: Page) => page.evaluate(() => (window as unknown as { __screenTracks: MediaStreamTrack[] }).__screenTracks.filter((t) => t.readyState === 'live').length);

async function openHandson(page: Page) {
  await page.goto('/');
  await page.getByTestId('nav-more').click();
  await page.getByTestId('nav-handson').click();
  await expect(page.getByTestId('nav-more')).toHaveAttribute('aria-current', 'page');
  await expect(page.getByTestId('handson-start')).toBeVisible();
}

async function startLab(page: Page, title: string) {
  await page.getByLabel('ハンズオンの名前').fill(title);
  await page.getByTestId('handson-start').click();
  await expect(page.getByLabel('ハンズオン名')).toHaveValue(title);
}

async function grabOne(page: Page) {
  await page.getByTestId('handson-share').click();
  await expect(page.getByTestId('handson-grab')).toBeVisible();
  await page.getByTestId('handson-grab').click();
  await expect(page.getByTestId('handson-shot')).toHaveCount(1);
  await expect(page.getByLabel('読み取った文字')).toHaveValue(/bucket/i, { timeout: 60_000 });
}

test.describe('PC (desktop browser)', () => {
  test.use({ ...desktop, viewport: { width: 1280, height: 800 } });

  test('US154 ハンズオンを始めて画面を取り込むと、画像と読み取った文字が残り、再読み込み後も見える。既存の下のタブは 5 つのまま', async ({ page }) => {
    await stubScreen(page);
    await openHandson(page);
    await expect(page.locator('nav.tabbar [data-testid^="nav-"]')).toHaveCount(5);
    await startLab(page, 'Bedrock ハンズオン QA');
    await grabOne(page);
    await expect(page.getByTestId('handson-thumb')).toBeVisible();
    // The captured frame is a real image with pixels.
    const natural = await page.getByTestId('handson-thumb').evaluate((i: HTMLImageElement) => i.naturalWidth);
    expect(natural).toBeGreaterThan(100);

    const note = page.getByRole('textbox', { name: 'メモ', exact: true });
    await note.fill('バケット名は小文字');
    await note.blur();
    const ocr = page.getByLabel('読み取った文字');
    await ocr.fill('Create an S3 bucket\n(編集済み)');
    await ocr.blur();

    await page.reload();
    await page.getByTestId('nav-more').click();
    await page.getByTestId('nav-handson').click();
    await page.getByTestId('handson-row').first().click();
    await expect(page.getByTestId('handson-shot')).toHaveCount(1);
    await expect(page.getByLabel('読み取った文字')).toHaveValue(/編集済み/);
    await expect(page.getByRole('textbox', { name: 'メモ', exact: true })).toHaveValue('バケット名は小文字');
    await expect(page.getByTestId('handson-thumb')).toBeVisible();
  });

  test('US155 メモに追加すると、メモタブの現在のメモにハンズオンの要約が 1 件のテキストで入る', async ({ page }) => {
    await stubScreen(page);
    await openHandson(page);
    await startLab(page, 'メモ連携ラボ');
    await grabOne(page);
    await page.getByTestId('handson-memo').click();
    await expect(page.getByText(/に追加しました/).first()).toBeVisible();
    await page.getByTestId('nav-memo').click();
    await expect(page.getByTestId('nav-memo')).toHaveAttribute('aria-current', 'page');
    // The current report opens directly (ensureCurrentReport); the summary is one text entry.
    const memos = page.getByRole('textbox', { name: 'メモ', exact: true });
    await expect(memos.filter({ hasText: /ハンズオン「メモ連携ラボ」/ })).toHaveCount(1);
    await expect(memos.filter({ hasText: /Create an S3 bucket|bucket/i }).first()).toBeVisible();
    await expect(page.getByTestId('memo-report')).toBeEnabled(); // the report flow sees an entry
  });

  test('US156 スライド用に書き出すと、取り込み 1 枚ごとに 1 枚のスライドの Marp の Markdown が落ちる', async ({ page }) => {
    await stubScreen(page);
    await openHandson(page);
    await startLab(page, 'スライドラボ');
    await grabOne(page);
    await page.getByTestId('handson-grab').click();
    await expect(page.getByTestId('handson-shot')).toHaveCount(2);
    await expect(page.getByLabel('読み取った文字').nth(1)).toHaveValue(/bucket/i, { timeout: 60_000 });
    const dl = page.waitForEvent('download');
    await page.getByTestId('handson-slides').click();
    const d = await dl;
    expect(d.suggestedFilename()).toBe('スライドラボ.md');
    const md = readFileSync((await d.path())!, 'utf8');
    expect(md.startsWith('---\nmarp: true')).toBe(true);
    expect(md.split('\n\n---\n\n')).toHaveLength(2 + 2); // header, title, 2 shots
    expect(md).toContain('## 手順 1');
    expect(md).toContain('## 手順 2');
    expect(md).toMatch(/bucket/i);
    expect(md.match(/!\[w:800\]\(data:image\/jpeg;base64,/g)).toHaveLength(2);
    // Copy as plain text for later.
    await page.getByTestId('handson-copy').click();
    await expect(page.getByText('テキストをコピーしました').first()).toBeVisible();
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    expect(clip).toContain('# スライドラボ');
    expect(clip).not.toContain('marp:');
  });

  test('US157 読み取りに失敗しても画面は残り、「もう一度読み取る」で文字が入る', async ({ page }) => {
    await stubScreen(page);
    await openHandson(page);
    await startLab(page, 'OCR 失敗ラボ');
    await page.route(/rekognition\..*amazonaws\.com/, (r) => r.abort());
    await page.getByTestId('handson-share').click();
    await page.getByTestId('handson-grab').click();
    await expect(page.getByTestId('handson-shot')).toHaveCount(1);
    await expect(page.getByText(/文字を読み取れませんでした/).first()).toBeVisible();
    await expect(page.getByTestId('handson-thumb')).toBeVisible();
    await expect(page.getByLabel('読み取った文字')).toHaveValue('');
    await page.unroute(/rekognition\..*amazonaws\.com/);
    await page.getByTestId('handson-ocr-retry').click();
    await expect(page.getByLabel('読み取った文字')).toHaveValue(/bucket/i, { timeout: 60_000 });
  });

  test('US158 共有を止める、別のタブへ移る、のどちらでも画面の共有 (ストリーム) が解放される', async ({ page }) => {
    await stubScreen(page);
    await openHandson(page);
    await startLab(page, '解放ラボ');
    await page.getByTestId('handson-share').click();
    await expect(page.getByTestId('handson-grab')).toBeVisible();
    expect(await live(page)).toBe(1);
    await page.getByTestId('handson-stop').click();
    await expect.poll(() => live(page)).toBe(0);

    await page.getByTestId('handson-share').click();
    await expect(page.getByTestId('handson-grab')).toBeVisible();
    expect(await live(page)).toBe(1);
    await page.getByTestId('nav-memo').click();
    await expect.poll(() => live(page)).toBe(0);
  });

  test('US160 ハンズオンの削除で取り込みごと消え、ハンズオンを終える・再開するが使える', async ({ page }) => {
    await stubScreen(page);
    await openHandson(page);
    await startLab(page, '削除ラボ');
    await grabOne(page);
    await page.getByTestId('handson-end').click();
    await expect(page.getByTestId('handson-share')).toBeDisabled();
    await page.getByTestId('handson-end').click();
    await expect(page.getByTestId('handson-share')).toBeEnabled();
    await page.getByTestId('handson-delete').click();
    await page.getByTestId('handson-delete-confirm').click();
    await expect(page.getByTestId('handson-start')).toBeVisible();
    await expect(page.getByTestId('handson-row').filter({ hasText: '削除ラボ' })).toHaveCount(0);
  });
});

test.describe('360px', () => {
  test.use({ ...desktop, viewport: { width: 360, height: 740 } });
  test('US159 幅 360px でも横にはみ出さず、押せる大きさ', async ({ page }) => {
    await stubScreen(page);
    await openHandson(page);
    await checkLayout(page, 'handson-list');
    await startLab(page, '幅 360 ラボ');
    await grabOne(page);
    await checkLayout(page, 'handson-detail');
  });
});

test.describe('スマホ (画面共有ができない端末)', () => {
  test('US161 スマホでは「画面を共有」が使えず、理由が出る。ほかの機能は使える', async ({ page }) => {
    await openHandson(page);
    await startLab(page, 'スマホ表示');
    await expect(page.getByTestId('handson-unsupported')).toContainText('この端末では画面を共有できません');
    await expect(page.getByTestId('handson-share')).toBeDisabled();
    await expect(page.getByTestId('handson-memo')).toBeDisabled(); // nothing captured yet
  });
});

test.describe('getDisplayMedia が無いブラウザ', () => {
  test.use({ ...desktop });
  test('US161b PC でも API が無ければ同じ案内が出る', async ({ page }) => {
    await page.addInitScript(() => { (navigator.mediaDevices as unknown as { getDisplayMedia?: unknown }).getDisplayMedia = undefined; });
    await openHandson(page);
    await startLab(page, 'API なし');
    await expect(page.getByTestId('handson-unsupported')).toBeVisible();
    await expect(page.getByTestId('handson-share')).toBeDisabled();
  });
});
