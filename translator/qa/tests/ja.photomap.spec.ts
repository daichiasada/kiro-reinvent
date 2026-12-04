import { expect, type Page, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { checkLayout, goTab, shot } from './helpers';

// Issue #26 (US186 to US194): 写真を位置情報と連動して地図に表示する。写真に緯度経度はなく、時刻が最も近い位置記録 (15分以内) から位置を決める。
// 多数の写真でも重くならないよう、クラスタ表示・最大500枚・サムネイルは1枚ずつ遅延読み込み。
// Seed data is written straight into IndexedDB like ja.timelinemap.spec.ts. The map needs WebGL (SwiftShader).
test.use({ launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] } });

const png64 = readFileSync(path.join(import.meta.dirname, '../media/menu.png')).toString('base64');
const VENETIAN = { lat: 36.12117, lng: -115.16965 };
const FORUM = { lat: 36.11837, lng: -115.16628 };

type View = { rendered: () => { clusters: number; points: number; count: number }; target: (k: 'cluster' | 'point') => { x: number; y: number } | null; zoomTo: (z: number, lng: number, lat: number) => void };
type Stats = { fullBlobReads: number; created: number };

/** Opens the tab once so both databases exist, then writes: 28 entry photos + 2 cam shots at the Venetian,
 * 1 photo at the Forum, 1 photo with no fix within 15 min, and 1 hidden photo. All within the last 3 hours. */
async function seed(page: Page, withPhotos = true) {
  // Photos sit 0 to 20 min before now; just after midnight in Los Angeles some would fall on yesterday.
  const la = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Los_Angeles', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date()).split(':').map(Number);
  test.skip(la[0] === 0 && la[1] < 25, 'within 25 min after Los Angeles midnight the seeded photos would not all be today');
  await page.goto('/?qa=1'); // ?qa=1 installs the test seams window.__photoMapView and __photoMapStats
  await goTab(page, 'timeline');
  await expect(page.getByTestId('timeline')).toBeVisible();
  await page.evaluate(async ({ b64, v, f, withPhotos }) => {
    const blob = await fetch(`data:image/png;base64,${b64}`).then((r) => r.blob());
    const open = (name: string) => new Promise<IDBDatabase>((res, rej) => { const q = indexedDB.open(name); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    const put = (db: IDBDatabase, store: string, rows: unknown[]) => new Promise<void>((res, rej) => {
      const tx = db.transaction(store, 'readwrite');
      rows.forEach((r) => tx.objectStore(store).put(r));
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
    const MIN = 60_000;
    const base = Math.floor((Date.now() - 20 * MIN) / MIN) * MIN; // photos sit in the last ~20 min so they stay "today"
    const tl = await open('retranslate-timeline');
    const fixes: object[] = [];
    for (let i = 0; i <= 20; i++) fixes.push({ ts: base + i * MIN, ...(i < 14 ? v : f) });
    await put(tl, 'fixes', fixes);
    if (withPhotos) {
      const main = await open('retranslate');
      await put(main, 'reports', [{ id: 'qa-pm-r', title: 'qa-pm', createdAt: base, updatedAt: base }]);
      const e = (id: string, at: number) => ({ id, reportId: 'qa-pm-r', at, kind: 'photo', photo: blob, caption: id });
      const entries = [];
      for (let i = 0; i < 28; i++) entries.push(e(`qa-pm-e${i}`, base + (i % 12) * MIN + 10_000 + i));
      entries.push(e('qa-pm-forum', base + 18 * MIN)); // a lone pin at the Forum
      entries.push(e('qa-pm-far', base - 6 * 60 * MIN)); // no fix within 15 min: not shown
      entries.push(e('qa-pm-hidden', base + 3 * MIN + 30_000)); // hidden on the timeline: not shown
      await put(main, 'entries', entries);
      await put(main, 'camShots', [0, 1].map((i) => ({ id: `qa-pm-c${i}`, at: base + (4 + i) * MIN + 20_000, image: blob, thumb: blob, width: 8, height: 8, boxes: [] })));
      await put(tl, 'overrides', [{ id: 'entry:qa-pm-hidden', hidden: true }]);
      main.close();
    }
    tl.close();
  }, { b64: png64, v: VENETIAN, f: FORUM, withPhotos });
  await page.reload();
}

const mapReady = (page: Page) => expect(page.getByTestId('map')).toBeVisible({ timeout: 30_000 });
const openMap = async (page: Page) => {
  await goTab(page, 'map');
  await mapReady(page);
  await page.waitForFunction(() => !!(window as unknown as { __photoMapView?: unknown }).__photoMapView, undefined, { timeout: 30_000 }); // map style loaded
};
const view = (page: Page) => page.evaluate(() => (window as unknown as { __photoMapView?: View }).__photoMapView?.rendered());
const stats = (page: Page) => page.evaluate(() => (window as unknown as { __photoMapStats: Stats }).__photoMapStats);
/** Taps the first rendered cluster/point through the canvas. */
async function tap(page: Page, kind: 'cluster' | 'point') {
  const pos = await page.evaluate((k) => (window as unknown as { __photoMapView: View }).__photoMapView.target(k), kind);
  expect(pos, `a ${kind} is on screen`).not.toBeNull();
  const box = (await page.getByTestId('map').boundingBox())!;
  await page.mouse.click(box.x + pos!.x, box.y + pos!.y);
}

test('US186 写真は初期状態でオフ。「写真」を押すと位置のある写真だけがクラスタで出て、設定は再読み込み後も残る', async ({ page }) => {
  await seed(page);
  await openMap(page);
  const toggle = page.getByTestId('photo-toggle');
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  expect(await view(page)).toMatchObject({ count: 0 });
  expect((await stats(page)).fullBlobReads).toBe(0);
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('photo-day-today')).toBeVisible();
  await expect.poll(async () => (await view(page))?.count ?? 0, { timeout: 30_000 }).toBeGreaterThan(0);
  await expect.poll(async () => { const v = await view(page); return (v?.clusters ?? 0) + (v?.points ?? 0); }).toBeGreaterThan(0);
  // Pins are map features, not DOM markers, and nothing read a full image yet.
  await expect(page.locator('.maplibregl-marker', { hasText: /写真/ })).toHaveCount(0);
  expect((await stats(page)).fullBlobReads).toBe(0);
  await shot(page, '26-photomap-on');

  await page.reload();
  await openMap(page);
  await expect(page.getByTestId('photo-toggle')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('photo-day-all').click();
  await page.reload();
  await openMap(page);
  await expect(page.getByTestId('photo-day-all')).toHaveAttribute('aria-checked', 'true');
  await page.getByTestId('photo-toggle').click();
  await expect(page.getByTestId('photo-day-today')).toHaveCount(0);
});

test('US187 クラスタをタップすると詳細シートに最大12枚。「もっと見る」で次の12枚。位置のない写真と非表示の写真は含まれない', async ({ page }) => {
  await seed(page);
  await openMap(page);
  await page.getByTestId('photo-toggle').click();
  await expect.poll(async () => (await view(page))?.clusters ?? 0, { timeout: 30_000 }).toBeGreaterThan(0);
  // Zoom to the Venetian, past the clustering zoom, where the 30 photos at one fix are still one cluster of 30 until z17.
  await page.evaluate((p) => (window as unknown as { __photoMapView: View }).__photoMapView.zoomTo(16.9, p.lng, p.lat), VENETIAN);
  await expect.poll(async () => (await view(page))?.clusters ?? 0).toBeGreaterThan(0);
  await tap(page, 'cluster');
  // 30 photos share one fix, so the cluster cannot split at any zoom and the sheet opens on the first tap.
  const sheet = page.getByTestId('photo-sheet');
  await expect(sheet).toBeVisible();
  // 28 entry photos + 2 camera shots; the far photo and the hidden one are not among them.
  await expect(sheet).toContainText('写真 30枚');
  await expect(page.getByTestId('photo-thumb')).toHaveCount(12);
  await expect.poll(async () => (await stats(page)).created).toBe(12);
  expect((await stats(page)).fullBlobReads).toBeLessThanOrEqual(12);
  // The sheet is modal (its scrim covers the page), so check its own button here and the page after closing.
  expect((await page.getByTestId('photo-more').boundingBox())!.height).toBeGreaterThanOrEqual(40);
  await shot(page, '26-photomap-sheet');
  await page.getByTestId('photo-more').click();
  await expect(page.getByTestId('photo-thumb')).toHaveCount(24);
  await page.getByTestId('photo-more').click();
  await expect(page.getByTestId('photo-thumb')).toHaveCount(30);
  await expect(page.getByTestId('photo-more')).toHaveCount(0);
  expect((await stats(page)).fullBlobReads).toBeLessThanOrEqual(28); // one blob per distinct entry photo at most
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.waitForTimeout(800); // scrim fade-out
  await checkLayout(page, 'photomap-map-412');
});

test('US188 1枚だけの場所はピンで、タップすると1枚のシートが開く', async ({ page }) => {
  await seed(page);
  await openMap(page);
  await page.getByTestId('photo-toggle').click();
  await page.evaluate((p) => (window as unknown as { __photoMapView: View }).__photoMapView.zoomTo(17.5, p.lng, p.lat), FORUM);
  await expect.poll(async () => (await view(page))?.points ?? 0, { timeout: 30_000 }).toBeGreaterThan(0);
  await tap(page, 'point');
  await expect(page.getByTestId('photo-sheet')).toContainText('写真 1枚');
  await expect(page.getByTestId('photo-thumb')).toHaveCount(1);
  await expect(page.getByTestId('photo-more')).toHaveCount(0);
});

test('US189 位置のついた写真がないときは案内を出す。360pxでも崩れない', async ({ page }) => {
  await seed(page, false);
  await openMap(page);
  await page.getByTestId('photo-toggle').click();
  await expect(page.getByTestId('photo-note')).toContainText('位置情報つきの写真がありません。タイムラインの位置記録をオンにすると、写真が地図に表示されます');
  await checkLayout(page, 'photomap-empty-412');
  await page.setViewportSize({ width: 360, height: 780 });
  await page.waitForTimeout(500);
  await checkLayout(page, 'photomap-empty-360');
  await shot(page, '26-photomap-empty-360');
});

test('US190 既存の地図の動き: 写真をオンにしても会場のタップとフロア図の切り替えは変わらない', async ({ page }) => {
  await seed(page);
  await openMap(page);
  await page.getByTestId('photo-toggle').click();
  await page.setViewportSize({ width: 360, height: 780 });
  await checkLayout(page, 'photomap-on-360');
  await page.getByTestId('map-mode-floor').click();
  await expect(page.getByTestId('photo-toggle')).toHaveCount(0);
  await expect(page.getByTestId('venue-card').first()).toBeVisible();
  await page.getByTestId('map-mode-map').click();
  await mapReady(page);
  await expect(page.getByTestId('photo-toggle')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('map-open-timeline')).toBeVisible();
  await expect(page.getByTestId('map-live')).toBeVisible();
});

test('US191 シートの写真を選んで「タイムラインで見る」を押すと、その日のタイムラインでその写真が見える', async ({ page }) => {
  await seed(page);
  await openMap(page);
  await page.getByTestId('photo-toggle').click();
  await page.evaluate((p) => (window as unknown as { __photoMapView: View }).__photoMapView.zoomTo(17.5, p.lng, p.lat), FORUM);
  await expect.poll(async () => (await view(page))?.points ?? 0, { timeout: 30_000 }).toBeGreaterThan(0);
  await tap(page, 'point');
  await expect(page.getByTestId('photo-sheet')).toContainText('写真 1枚');
  await page.getByTestId('photo-thumb').first().click();
  await page.getByTestId('photo-open-timeline').click();
  await expect(page.getByTestId('timeline')).toBeVisible();
  await expect(page.locator('[data-testid="tl-item"][data-item-id="entry:qa-pm-forum"]')).toBeInViewport();
});

test('US192 シートを開いたときだけグループを調べる。同じ場所で続けて撮った写真にはグループの枚数が出る', async ({ page }) => {
  await seed(page);
  await openMap(page);
  await page.getByTestId('photo-toggle').click();
  await expect.poll(async () => (await view(page))?.clusters ?? 0, { timeout: 30_000 }).toBeGreaterThan(0);
  await page.evaluate((p) => (window as unknown as { __photoMapView: View }).__photoMapView.zoomTo(16.9, p.lng, p.lat), VENETIAN);
  await expect.poll(async () => (await view(page))?.clusters ?? 0).toBeGreaterThan(0);
  await tap(page, 'cluster');
  const sheet = page.getByTestId('photo-sheet');
  await expect(sheet).toBeVisible();
  await expect(page.getByTestId('photo-group').first()).toContainText(/グループ \d+枚/);
});

test('US193 タイムラインの「地図で見る」から来たときは、この訪問だけ写真をオンにする (保存済みの設定は変えない)', async ({ page }) => {
  await seed(page);
  await page.evaluate(() => sessionStorage.setItem('openMapAt', JSON.stringify({ place: 'venetian' })));
  await page.reload();
  await goTab(page, 'map');
  await mapReady(page);
  await expect(page.getByTestId('map-from-timeline')).toBeVisible();
  await expect(page.getByTestId('photo-toggle')).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate(() => localStorage.getItem('photoMapOn'))).toBeNull();
  await page.reload();
  await openMap(page);
  await expect(page.getByTestId('photo-toggle')).toHaveAttribute('aria-pressed', 'false');
});

test('US194 共有しない設定の写真も地図には出る。写真の位置は外へ送られない', async ({ page }) => {
  // Everything the page sends while photos are on (the team poll still talks to DynamoDB, so look at the payload).
  const bodies: string[] = [];
  page.on('request', (r) => { if (r.method() !== 'GET' && r.method() !== 'OPTIONS') bodies.push(`${r.url()} ${r.postData() ?? ''}`); });
  await seed(page);
  await page.evaluate(async () => {
    const q = indexedDB.open('retranslate-timeline');
    await new Promise<void>((res) => { q.onsuccess = () => res(); });
    const tx = q.result.transaction('overrides', 'readwrite');
    tx.objectStore('overrides').put({ id: 'entry:qa-pm-forum', shareHidden: true });
    await new Promise<void>((res) => { tx.oncomplete = () => res(); });
    q.result.close();
  });
  await page.reload();
  await openMap(page);
  const before = bodies.length;
  await page.getByTestId('photo-toggle').click();
  await page.evaluate((p) => (window as unknown as { __photoMapView: View }).__photoMapView.zoomTo(17.5, p.lng, p.lat), FORUM);
  await expect.poll(async () => (await view(page))?.points ?? 0, { timeout: 30_000 }).toBeGreaterThan(0);
  expect(bodies.slice(before).filter((b) => /qa-pm|36\.118|-115\.166/.test(b))).toEqual([]);
});

test('US195 時刻を編集した写真は、期間の絞り込みもタイムラインへのリンクも編集後の日で扱う', async ({ page }) => {
  await seed(page);
  await page.evaluate(async () => {
    const open = (name: string) => new Promise<IDBDatabase>((res) => { const q = indexedDB.open(name); q.onsuccess = () => res(q.result); });
    const tl = await open('retranslate-timeline');
    const tx = tl.transaction(['fixes', 'overrides'], 'readwrite');
    const moved = Math.floor((Date.now() - 36 * 3_600_000) / 60_000) * 60_000;
    tx.objectStore('fixes').put({ ts: moved, lat: 36.12117, lng: -115.16965 });
    tx.objectStore('overrides').put({ id: 'entry:qa-pm-forum', start: moved });
    await new Promise<void>((res) => { tx.oncomplete = () => res(); });
    tl.close();
  });
  await page.reload();
  await openMap(page);
  await page.getByTestId('photo-toggle').click();
  await page.evaluate((p) => (window as unknown as { __photoMapView: View }).__photoMapView.zoomTo(16.9, p.lng, p.lat), VENETIAN);
  await expect.poll(async () => (await view(page))?.clusters ?? 0, { timeout: 30_000 }).toBeGreaterThan(0);
  await tap(page, 'cluster');
  await expect(page.getByTestId('photo-sheet')).toContainText('写真 30枚'); // the edited photo is yesterday: not in "今日だけ"
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('photo-sheet')).toHaveCount(0);
  await page.waitForTimeout(800); // scrim fade-out
  await page.getByTestId('photo-day-all').click();
  await expect.poll(async () => (await view(page))?.clusters ?? 0).toBeGreaterThan(0);
  await tap(page, 'cluster');
  await expect(page.getByTestId('photo-sheet')).toContainText('写真 31枚');
});

test('US196 タイムラインから来たあとフロア図を往復しても、写真のオン/オフは保存した設定のまま', async ({ page }) => {
  await seed(page);
  await page.evaluate(() => sessionStorage.setItem('openMapAt', JSON.stringify({ place: 'venetian' })));
  await page.reload();
  await goTab(page, 'map');
  await mapReady(page);
  const toggle = page.getByTestId('photo-toggle');
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await toggle.click(); // the user switches photos off
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await page.getByTestId('map-mode-floor').click();
  await page.getByTestId('map-mode-map').click();
  await mapReady(page);
  await expect(page.getByTestId('photo-toggle')).toHaveAttribute('aria-pressed', 'false');
});
