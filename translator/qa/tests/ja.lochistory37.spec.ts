import { expect, type Page, test } from '@playwright/test';
import { checkLayout, goTab, shot } from './helpers';

// US289-US293: Issue #37 Phase D. 位置の記録を、24時間より前の日でも後から確認できる (自分の端末に保存した記録だけ。チームの共有は30日間)。
// Local fixes are written straight into IndexedDB like ja.photomap.spec.ts. The map needs WebGL (SwiftShader).
test.use({ launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] } });

const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const PHONES = [{ name: '360x800', width: 360, height: 800 }, { name: '412x915', width: 412, height: 915 }];
const PCS = [{ name: '1280x800', width: 1280, height: 800 }, { name: '1920x1080', width: 1920, height: 1080 }];
const VENETIAN = { lat: 36.12117, lng: -115.16965 };
const FORUM = { lat: 36.11837, lng: -115.16628 };
const LA = 'America/Los_Angeles';
const laKey = (ms: number) => new Intl.DateTimeFormat('en-CA', { timeZone: LA, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms);
const laHour = (ms: number) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: LA, hour: '2-digit', hourCycle: 'h23' }).format(ms));
/** About `daysAgo` days back, moved forward to 12:00 Los Angeles time so that 12 samples 5 minutes apart stay inside one LA day. */
function noon(daysAgo: number) {
  let t = Math.floor((Date.now() - daysAgo * 86_400_000) / 3_600_000) * 3_600_000;
  while (laHour(t) !== 12) t += 3_600_000;
  return t;
}
const mdLabel = (key: string) => { const [, m, d] = key.split('-').map(Number); return `${m}/${d}`; };

const OLD = noon(4); // more than 3 days ago
const OTHER = noon(9);
const ANCIENT = noon(40); // older than the team map's 30-day window: the timeline links to 自分の記録
const OLD_KEY = laKey(OLD);
const OTHER_KEY = laKey(OTHER);
const ANCIENT_KEY = laKey(ANCIENT);
const EMPTY_KEY = laKey(noon(6));
type Own = { ready: boolean; day: string; points: number; line: boolean; selectedTs: number | null; days: string[] };
const own = (page: Page) => page.evaluate(() => (window as unknown as { __ownTrack?: Own }).__ownTrack ?? null);

async function openApp(page: Page, pc: boolean, tab: 'map' | 'timeline') {
  if (pc) await page.getByTestId(`nav-${tab}`).click(); else await goTab(page, tab);
}

/** 12 fixes on OLD (Venetian, then Forum for the last 4), 6 on OTHER, 1 recent; plus a memo on OLD for the timeline link. */
async function seed(page: Page, pc: boolean) {
  await page.goto('/?qa=1');
  await openApp(page, pc, 'timeline');
  await expect(page.getByTestId('timeline')).toBeVisible();
  await page.evaluate(async ({ old, other, ancient, v, f }) => {
    const open = (name: string) => new Promise<IDBDatabase>((res, rej) => { const q = indexedDB.open(name); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    const put = (db: IDBDatabase, store: string, rows: unknown[]) => new Promise<void>((res, rej) => {
      const tx = db.transaction(store, 'readwrite');
      rows.forEach((r) => tx.objectStore(store).put(r));
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
    const MIN = 60_000;
    const fixes: object[] = [];
    for (let i = 0; i < 12; i++) fixes.push({ ts: old + i * 5 * MIN, ...(i < 8 ? v : f) });
    for (let i = 0; i < 6; i++) fixes.push({ ts: other + i * 5 * MIN, ...v });
    for (let i = 0; i < 6; i++) fixes.push({ ts: ancient + i * 5 * MIN, ...v });
    fixes.push({ ts: Math.floor(Date.now() / MIN) * MIN, ...v });
    const tl = await open('retranslate-timeline');
    await put(tl, 'fixes', fixes);
    tl.close();
    const main = await open('retranslate');
    await put(main, 'reports', [
      { id: 'qa-lh-r', title: 'qa-lh', createdAt: old, updatedAt: old },
      { id: 'qa-lh-ancient-r', title: 'qa-lh-ancient', createdAt: ancient, updatedAt: ancient },
    ]);
    await put(main, 'entries', [
      { id: 'qa-lh-e', reportId: 'qa-lh-r', at: old + 10 * MIN, kind: 'text', text: 'QA-OLD-MEMO' },
      { id: 'qa-lh-ancient-e', reportId: 'qa-lh-ancient-r', at: ancient + 10 * MIN, kind: 'text', text: 'QA-ANCIENT-MEMO' },
    ]);
    main.close();
  }, { old: OLD, other: OTHER, ancient: ANCIENT, v: VENETIAN, f: FORUM });
  await page.reload();
}

async function openOwn(page: Page, pc: boolean) {
  await openApp(page, pc, 'map');
  await expect(page.getByTestId('map')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('map-mode-own').click();
  await expect(page.getByTestId('own-history')).toBeVisible();
  await page.waitForFunction(() => (window as unknown as { __ownTrack?: Own }).__ownTrack?.ready === true, undefined, { timeout: 30_000 });
}
const pickDay = async (page: Page, key: string) => { await page.getByTestId('own-date').fill(key); };

function suite(pc: boolean) {
  test('US289 地図の「自分の記録」で、24時間より前の日の自分の軌跡と点が見られる', async ({ page }) => {
    await seed(page, pc);
    await openOwn(page, pc);
    await pickDay(page, OLD_KEY);
    await expect.poll(() => own(page).then((o) => o?.points)).toBe(12);
    const o = (await own(page))!;
    expect(o.day).toBe(OLD_KEY);
    expect(o.line).toBe(true);
    await pickDay(page, OTHER_KEY);
    await expect.poll(() => own(page).then((x) => x?.points)).toBe(6);
    await expect(page.getByTestId('own-empty')).toHaveCount(0);
    await checkLayout(page, 'own-history', pc ? { tabbar: false } : {});
    await shot(page, `lochistory-${pc ? 'pc' : 'phone'}`);
  });

  test('US290 時刻のスライダーで選んだ時刻の位置と場所名が出て、キーボードでも動かせる', async ({ page }) => {
    await seed(page, pc);
    await openOwn(page, pc);
    await pickDay(page, OLD_KEY);
    await expect.poll(() => own(page).then((o) => o?.points)).toBe(12);
    const slider = page.getByTestId('own-slider');
    await slider.fill('0');
    await expect(page.getByTestId('own-readout')).toContainText('Venetian');
    await expect(page.getByTestId('own-readout')).toContainText('1/12点');
    expect((await own(page))!.selectedTs).toBe(OLD);
    await slider.focus();
    await page.keyboard.press('End');
    await expect(page.getByTestId('own-readout')).toContainText('12/12点');
    await expect(page.getByTestId('own-readout')).toContainText('Forum');
    expect((await own(page))!.selectedTs).toBe(OLD + 11 * 5 * 60_000);
  });

  test('US291 記録のない日は空の説明が出て、前の日・次の日のボタンで日を移れる', async ({ page }) => {
    await seed(page, pc);
    await openOwn(page, pc);
    await pickDay(page, EMPTY_KEY);
    await expect(page.getByTestId('own-empty')).toContainText('位置の記録はありません');
    await expect(page.getByTestId('own-empty')).toContainText('位置の記録');
    expect((await own(page))!.points).toBe(0);
    await pickDay(page, OLD_KEY);
    await expect(page.getByTestId('own-empty')).toHaveCount(0);
    await page.getByTestId('own-prev').click();
    await expect(page.getByTestId('own-date')).toHaveValue(laKey(Date.parse(`${OLD_KEY}T12:00:00Z`) - 86_400_000));
    await page.getByTestId('own-next').click();
    await expect(page.getByTestId('own-date')).toHaveValue(OLD_KEY);
    await expect.poll(() => own(page).then((o) => o?.points)).toBe(12);
  });

  test('US292 30日より前のタイムライン項目から「自分の記録」のその日その時刻が開く', async ({ page }) => {
    await seed(page, pc);
    await openApp(page, pc, 'timeline');
    await page.getByRole('tab', { name: new RegExp(`^${mdLabel(ANCIENT_KEY)}`) }).click();
    await page.getByTestId('tl-item').filter({ hasText: 'QA-ANCIENT-MEMO' }).first().getByRole('button').first().click();
    await expect(page.getByTestId('tl-own-link')).toBeVisible();
    await page.getByTestId('tl-open-own').click();
    await expect(page.getByTestId('own-history')).toBeVisible();
    await page.waitForFunction(() => (window as unknown as { __ownTrack?: Own }).__ownTrack?.ready === true, undefined, { timeout: 30_000 });
    await expect(page.getByTestId('own-date')).toHaveValue(ANCIENT_KEY);
    await expect.poll(() => own(page).then((o) => o?.points)).toBe(6);
    expect((await own(page))!.selectedTs).toBe(ANCIENT + 10 * 60_000); // the fix at the memo time
    await expect(page.getByTestId('tl-detail')).toHaveCount(0);
  });

  test('US293 チームの地図 (30日間の再生とチームパネル) は今までどおり', async ({ page }) => {
    await seed(page, pc);
    await openOwn(page, pc);
    await page.getByTestId('map-mode-map').click();
    await expect(page.getByTestId('map')).toBeVisible();
    await expect(page.getByTestId('team-handle')).toBeVisible();
    await expect(page.getByTestId('map-play')).toBeVisible();
    await expect(page.getByRole('button', { name: '30日間を再生' })).toBeVisible();
    await expect(page.getByTestId('own-history')).toHaveCount(0);
    expect(await own(page)).toBeNull();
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
