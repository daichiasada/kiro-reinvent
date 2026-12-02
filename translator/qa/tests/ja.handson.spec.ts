import { expect, test, devices, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { checkLayout, goTab, storeCount } from './helpers';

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

// ---- Issue #16 phase 2: phone -> PC hand-off of camera photos (S3, on demand) ----
// "Phone" and "PC" are two separate browser contexts (own IndexedDB) signed in as the same Cognito user, so they share
// one identity id and therefore one S3 hand-off prefix. Uploads and downloads go to the real bucket.
test.describe('スマホから PC への受け渡し', () => {
  const phoneUse = { ...devices['Pixel 7'], locale: 'ja-JP', storageState: '.auth/state.json' };
  const pcUse = { ...desktop, locale: 'ja-JP', viewport: { width: 1280, height: 800 }, storageState: '.auth/state.json' };

  /** Puts n camera-tab photos (real JPEGs with different text) into the app's own camShots store, as the shutter would. */
  async function seedCamPhotos(page: Page, n: number) {
    await page.goto('/');
    await expect(page.getByTestId('nav-conv')).toBeVisible();
    await goTab(page, 'memo'); // the memo tab opens the shared database, which creates its stores
    await expect.poll(() => page.evaluate(async () => (await indexedDB.databases()).some((d) => d.name === 'retranslate' && (d.version ?? 0) >= 4))).toBe(true);
    await page.evaluate(async (count) => {
      const db = await new Promise<IDBDatabase>((res, rej) => { const q = indexedDB.open('retranslate'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
      for (let i = 0; i < count; i++) {
        const c = document.createElement('canvas');
        c.width = 640; c.height = 480;
        const g = c.getContext('2d')!;
        g.fillStyle = i ? '#cde' : '#fff'; g.fillRect(0, 0, 640, 480);
        g.fillStyle = '#000'; g.font = 'bold 48px sans-serif'; g.fillText(`Phone photo ${i + 1}`, 40, 200);
        const image: Blob = await new Promise((r) => c.toBlob((b) => r(b!), 'image/jpeg', 0.8));
        await new Promise<void>((res, rej) => {
          const tx = db.transaction('camShots', 'readwrite');
          tx.objectStore('camShots').put({
            id: `qa-phone-${Date.now()}-${i}`, at: Date.now() - i * 1000, image, thumb: image, width: 640, height: 480,
            boxes: [{ id: 0, text: `aws s3 mb s3://qa-bucket-${i + 1}`, translated: '', left: 0.1, top: 0.1, width: 0.5, height: 0.1 }],
          });
          tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error);
        });
      }
      db.close();
    }, n);
  }

  async function pcOpenLab(page: Page, title: string) {
    await openHandson(page);
    await startLab(page, title);
  }

  test('US162 スマホで選んだ写真だけが、PC のハンズオンに「スマホの写真」として入り、再読み込み・再確認・削除後も重複や復活がない', async ({ browser }) => {
    const phoneCtx = await browser.newContext(phoneUse);
    const pcCtx = await browser.newContext(pcUse);
    try {
      const phone = await phoneCtx.newPage();
      const pc = await pcCtx.newPage();
      await seedCamPhotos(phone, 2);
      await openHandson(phone);
      await expect(phone.getByTestId('handson-send')).toHaveCount(0); // nothing shown until asked
      await phone.getByTestId('handson-send-toggle').click();
      await expect(phone.getByTestId('handson-send')).toContainText('自動的に消えます');
      await expect(phone.getByTestId('handson-pick')).toHaveCount(2);
      await expect(phone.getByTestId('handson-send-go')).toBeDisabled(); // nothing is sent unless picked
      await phone.getByTestId('handson-pick').first().click();
      await expect(phone.getByTestId('handson-send-go')).toContainText('選んだ 1 枚を送る');
      await phone.getByTestId('handson-send-go').click();
      await expect(phone.getByTestId('handson-send')).toHaveCount(0, { timeout: 60_000 }); // closes only after a successful send

      await pcOpenLab(pc, '受け渡し QA');
      await pc.getByTestId('handson-pull').click();
      await expect(pc.getByText(/スマホの写真を \d+ 枚取り込みました/).first()).toBeVisible({ timeout: 60_000 });
      // Only the picked photo (bucket-1) arrives; a re-run with the same account may bring older ones from earlier runs too.
      const n = await pc.getByTestId('handson-shot').count();
      expect(n).toBeGreaterThanOrEqual(1);
      await expect(pc.getByTestId('handson-shot').first()).toContainText('スマホの写真');
      await expect(pc.getByLabel('読み取った文字').first()).toHaveValue(/aws s3 mb s3:\/\/qa-bucket-1/);
      expect(await pc.getByTestId('handson-thumb').first().evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(50);
      // Stored as a phone shot of this lab, with the full image.
      const stored = await pc.evaluate(() => new Promise<{ source: string; texts: string; labs: number; size: number }>((res) => {
        const q = indexedDB.open('retranslate-handson');
        q.onsuccess = () => {
          const g = q.result.transaction('shots').objectStore('shots').getAll();
          g.onsuccess = () => res({ source: g.result[0].source, texts: g.result.map((r: { ocrText: string }) => r.ocrText).join('|'), labs: g.result.length, size: g.result[0].image.size });
        };
      }));
      expect(stored).toMatchObject({ source: 'phone', labs: n });
      expect(stored.size).toBeGreaterThan(1000);
      expect(stored.texts).not.toContain('qa-bucket-2'); // the photo that was not picked never left the phone

      // A second check finds nothing new; reload keeps the one shot.
      await pc.getByTestId('handson-pull').click();
      await expect(pc.getByText('新しいスマホの写真はありません').first()).toBeVisible({ timeout: 60_000 });
      await expect(pc.getByTestId('handson-shot')).toHaveCount(n);
      await pc.reload();
      await pc.getByTestId('nav-more').click();
      await pc.getByTestId('nav-handson').click();
      await pc.getByTestId('handson-row').first().click();
      await expect(pc.getByTestId('handson-shot')).toHaveCount(n);

      // Deleting locally is final: it is not synced, and the photo does not come back on the next check.
      for (let i = 0; i < n; i++) await pc.getByTestId('handson-shot-delete').first().click();
      await expect(pc.getByTestId('handson-shot')).toHaveCount(0);
      await pc.getByTestId('handson-pull').click();
      await expect(pc.getByText('新しいスマホの写真はありません').first()).toBeVisible({ timeout: 60_000 });
      await expect(pc.getByTestId('handson-shot')).toHaveCount(0);
      // The phone still has both of its photos (nothing was deleted there).
      expect(await storeCount(phone, 'camShots')).toBe(2);
    } finally {
      await phoneCtx.close();
      await pcCtx.close();
    }
  });

  test('US163 通信が失敗しても、確認は失敗の案内だけで終わり、ハンズオンの既存の取り込みは変わらない', async ({ browser }) => {
    const ctx = await browser.newContext(pcUse);
    try {
      const pc = await ctx.newPage();
      await pcOpenLab(pc, '失敗 QA');
      await pc.route(/\.s3\.[a-z0-9-]+\.amazonaws\.com\//, (r) => r.abort());
      await pc.getByTestId('handson-pull').click();
      await expect(pc.getByRole('alert').getByText(/確認できませんでした/)).toBeVisible({ timeout: 60_000 });
      await expect(pc.getByTestId('handson-shot')).toHaveCount(0);
      await expect(pc.getByTestId('handson-pull')).toBeEnabled();
    } finally {
      await ctx.close();
    }
  });

  test('US164 幅 360px で、写真を選ぶ画面と詳細の確認ボタンが横にはみ出さず押せる', async ({ browser }) => {
    const ctx = await browser.newContext({ ...pcUse, viewport: { width: 360, height: 740 } });
    try {
      const page = await ctx.newPage();
      await seedCamPhotos(page, 3);
      await openHandson(page);
      await page.getByTestId('handson-send-toggle').click();
      await expect(page.getByTestId('handson-pick')).toHaveCount(3);
      await checkLayout(page, 'handson-send');
      await startLab(page, '幅 360 受け渡し');
      await checkLayout(page, 'handson-pull');
    } finally {
      await ctx.close();
    }
  });
});
