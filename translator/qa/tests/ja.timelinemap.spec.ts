import { expect, type Page, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { checkLayout, goTab, shot } from './helpers';

// US146-US148: タイムライン (時間の軸) と地図 (場所の軸) を相互に行き来する。時間軸と場所軸は別の画面のまま、
// 移動するときにもう一方の軸 (場所 / 日と時刻) を持っていく。Seed data is written straight into IndexedDB like ja.timeline.spec.ts.
// The map needs WebGL, so this file runs Chrome with SwiftShader (the ja project does not).
test.use({ launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] } });

const photoFile = path.join(import.meta.dirname, '../media/menu.png');
const png64 = readFileSync(photoFile).toString('base64');
const catalog = JSON.parse(readFileSync(path.join(import.meta.dirname, '../../web/src/data/events.json'), 'utf8')) as { events: { id: string; code?: string }[] };
const eid = (code: string) => catalog.events.find((e) => e.code === code && e.id.includes('2026-11-30'))!.id;
const KEY = eid('SNR302'); // 11/30 9:00-10:00 Venetian
const WS = eid('DVT409-R'); // 11/30 15:00-17:00 Caesars Forum workshop
// A day older than the team map's 30-day retention, so the map can only show the place.
const LATE = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(Date.now() - 40 * 86400_000);
const LATE_LABEL = `${Number(LATE.slice(5, 7))}/${Number(LATE.slice(8, 10))}`;
const VENETIAN = { lat: 36.12117, lng: -115.16965, id: 'venetian' };
const FORUM = { lat: 36.11837, lng: -115.16628, id: 'caesars-forum' };
const LUXOR = { lat: 36.0957, lng: -115.176, id: 'luxor' };

/** Opens the tab once so the app creates both databases, then writes the fixture and reloads. */
async function seed(page: Page) {
  await page.goto('/');
  await goTab(page, 'timeline');
  await expect(page.getByTestId('timeline')).toBeVisible();
  await page.evaluate(async ({ b64, key, ws, late, spots }) => {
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
    await put(main, 'reports', [{ id: 'qa-tl-r1', title: 'qa-tl 出張メモ', createdAt: t('2026-11-30T09:00:00-08:00'), updatedAt: t('2026-11-30T17:00:00-08:00') }]);
    const e = (id: string, iso: string, extra: object) => ({ id, reportId: 'qa-tl-r1', at: t(iso), ...extra });
    await put(main, 'entries', [
      e('qa-tl-m1', '2026-11-30T09:30:00-08:00', { kind: 'text', text: '基調の要点: エージェントの運用が主題。qa-tl-memo-1' }),
      e('qa-tl-p1', '2026-11-30T09:40:00-08:00', { kind: 'photo', photo, caption: 'スライド qa-tl-photo-1' }),
      e('qa-tl-m2', '2026-11-30T15:20:00-08:00', { kind: 'text', text: 'ワークショップのハマりどころ。qa-tl-memo-2' }),
      e('qa-tl-m3', '2026-11-30T18:30:00-08:00', { kind: 'text', text: '夜に考えたこと。qa-tl-memo-3' }),
    ]);
    const ev = { id: 'qa-tl-user-1', title: 'qa-tl 予定のみのセッション', start: `${late}T10:00:00-08:00`, end: `${late}T11:00:00-08:00`, venueId: 'venetian', room: 'Room 1', type: 'session', source: 'user' };
    await put(main, 'events', [ev]);
    await put(main, 'plans', [
      { eventId: key, status: 'attended', stampedAt: t('2026-11-30T09:02:00-08:00'), via: 'geofence', stampVenue: 'venetian' },
      { eventId: ws, status: 'attended', stampedAt: t('2026-11-30T15:05:00-08:00'), via: 'geofence', stampVenue: 'caesars-forum' },
      { eventId: 'qa-tl-user-1', status: 'planned' },
    ]);
    // A photo taken at Wynn while no location was recorded: shown as an inferred stay.
    await put(main, 'camShots', [{ id: 'qa-tl-c1', at: t('2026-11-30T12:00:00-08:00'), image: photo, thumb: photo, width: 8, height: 8, boxes: [], venue: 'Wynn' }]);
    main.close();

    const tl = await open('retranslate-timeline');
    const fixes: object[] = [];
    const run = (from: string, to: string, p: { lat: number; lng: number; id: string }) => {
      for (let ms = t(from); ms <= t(to); ms += 5 * 60_000) fixes.push({ ts: ms, lat: p.lat, lng: p.lng, placeId: p.id });
    };
    run('2026-11-30T08:30:00-08:00', '2026-11-30T10:00:00-08:00', spots.venetian);
    // gap: the screen was off from 10:00 to 14:50
    run('2026-11-30T14:50:00-08:00', '2026-11-30T17:10:00-08:00', spots.forum);
    run('2026-11-30T18:00:00-08:00', '2026-11-30T20:00:00-08:00', spots.luxor);
    await put(tl, 'fixes', fixes);
    tl.close();
  }, { b64: png64, key: KEY, ws: WS, late: LATE, spots: { venetian: VENETIAN, forum: FORUM, luxor: LUXOR } });
  await page.reload();
  await goTab(page, 'timeline');
}


const rows = (page: Page) => page.getByTestId('tl-item');
const row = (page: Page, text: string | RegExp) => rows(page).filter({ hasText: text }).first();
const day = (page: Page, d: string) => page.getByRole('tab', { name: new RegExp(`^${d}`) }).click();
/** The Las Vegas wall clock `minsAgo` minutes ago, as HH:MM (clamped to today). */
const laClock = (minsAgo: number) => {
  const p = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Los_Angeles', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date()).split(':').map(Number);
  const m = Math.max(0, p[0] * 60 + p[1] - minsAgo);
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};
/** Adds a manual 「ここにいた」 on the day that is currently shown. */
async function addHere(page: Page, title: string, place: string | null, clock: string) {
  await page.getByTestId('tl-add').click();
  await expect(page.getByTestId('tl-add-sheet')).toBeVisible();
  await page.getByTestId('tl-add-title').fill(title);
  if (place) {
    await page.getByTestId('tl-add-place').click();
    await page.getByRole('option', { name: place }).click();
  }
  await page.getByTestId('tl-add-start').fill(clock);
  await page.getByTestId('tl-add-end').fill(clock);
  await page.getByTestId('tl-add-save').click();
  await expect(page.getByTestId('tl-add-sheet')).toHaveCount(0);
}
const openDetail = async (page: Page, text: string | RegExp) => {
  await row(page, text).getByRole('button').first().click();
  await expect(page.getByTestId('tl-detail')).toBeVisible();
};
const mapReady = (page: Page) => expect(page.getByTestId('map')).toBeVisible({ timeout: 30_000 });

test('US146 タイムラインの項目から地図へ: 30日以内は「その時刻」の位置、それより前は場所だけ', async ({ page }) => {
  await seed(page);
  // An item older than the 30-day team window: the map cannot replay it, so only the place is shown and the sheet says so.
  await day(page, LATE_LABEL);
  await openDetail(page, 'qa-tl 予定のみのセッション');
  await expect(page.getByTestId('tl-open-map')).toHaveText(/^地図で見る$/);
  await expect(page.getByTestId('tl-map-link')).toContainText('30日間分の位置しか残らない');
  await page.getByTestId('tl-open-map').click();
  await mapReady(page);
  await expect(page.getByTestId('tl-detail')).toHaveCount(0);
  await expect(page.getByTestId('map-from-timeline')).toContainText('Venetian');
  await expect(page.getByTestId('map-from-timeline')).toContainText('場所だけを表示');
  await expect(page.getByTestId('team-tab-history')).not.toContainText('再生中'); // still live
  await page.getByRole('button', { name: '閉じる' }).first().click();
  await expect(page.getByTestId('map-from-timeline')).toHaveCount(0);

  // An item inside the 30-day window: the map opens replaying that moment.
  await goTab(page, 'timeline');
  await day(page, '11/30');
  await addHere(page, 'qa-tlmap 今ここ', 'The Venetian / Palazzo', laClock(30));
  await openDetail(page, 'qa-tlmap 今ここ');
  await expect(page.getByTestId('tl-open-map')).toHaveText(/地図で見る \(この時刻\)/);
  await checkLayout(page, 'timelinemap-sheet-412');
  await shot(page, '146-timelinemap-sheet');
  await page.getByTestId('tl-open-map').click();
  await mapReady(page);
  await expect(page.getByTestId('map-from-timeline')).toContainText('時点の位置を表示');
  await expect(page.getByTestId('team-tab-history')).toContainText('再生中');
  await checkLayout(page, 'timelinemap-map-412');
  await shot(page, '147-timelinemap-map');
  await page.setViewportSize({ width: 360, height: 780 });
  await checkLayout(page, 'timelinemap-map-360');
  await shot(page, '148-timelinemap-map-360');
  await page.getByTestId('map-live').click();
  await expect(page.getByTestId('team-tab-history')).not.toContainText('再生中');
});

test('US147 地図からタイムラインへ: 見ている日に開く。会場のフロア図からはその場所だけに絞る', async ({ page }) => {
  await seed(page);
  await goTab(page, 'map');
  await mapReady(page);
  await page.getByTestId('map-open-timeline').click();
  await expect(page.getByTestId('timeline')).toBeVisible();
  await expect(page.getByTestId('tl-place-filter')).toHaveCount(0);
  // The map was live, so the timeline opens on today (Las Vegas).
  const today = await page.evaluate(() => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date()));
  const [, mm, dd] = today.split('-').map(Number);
  await expect(page.getByRole('tab', { selected: true })).toHaveText(new RegExp(`^${mm}/${dd}`));

  await goTab(page, 'map');
  await page.getByTestId('map-mode-floor').click();
  await page.getByTestId('venue-card').filter({ hasText: 'Venetian' }).first().click();
  await page.getByTestId('floor-open-timeline').click();
  await expect(page.getByTestId('timeline')).toBeVisible();
  await expect(page.getByTestId('tl-place-filter')).toContainText('Venetian');
  // the place's items are listed across days (grouped by day), and only that place is listed
  await expect(page.getByTestId('tl-day-head').first()).toBeVisible();
  await expect(row(page, 'SNR302')).toBeVisible();
  await expect(row(page, 'DVT409-R')).toHaveCount(0);
  await checkLayout(page, 'timelinemap-filter-412');
  await shot(page, '149-timelinemap-place-filter');
  await page.setViewportSize({ width: 360, height: 780 });
  await checkLayout(page, 'timelinemap-filter-360');
  await shot(page, '150-timelinemap-place-filter-360');
  // "すべての日" off: back to the newest day that has something at the Venetian (11/30)
  await page.getByTestId('tl-place-alldays').click();
  await expect(page.getByRole('tab', { selected: true })).toHaveText(/^11\/30/);
  await expect(row(page, 'SNR302')).toBeVisible();
  await page.getByTestId('tl-place-filter').click();
  await expect(page.getByTestId('tl-place-filter')).toHaveCount(0);
  await expect(row(page, 'DVT409-R')).toBeVisible();
});

test('US148 場所のない項目に「地図で見る」は出ない。フロア図の既存の動きはそのまま', async ({ page }) => {
  await seed(page);
  await addHere(page, 'qa-tlmap 場所なし', null, laClock(40));
  await openDetail(page, 'qa-tlmap 場所なし');
  await expect(page.getByTestId('tl-detail')).toBeVisible();
  await expect(page.getByTestId('tl-open-map')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('tl-detail')).toHaveCount(0);
  // The floor list, opening a venue and going back still work, and no timeline banner shows without a jump.
  await goTab(page, 'map');
  await mapReady(page);
  await expect(page.getByTestId('map-from-timeline')).toHaveCount(0);
  await page.getByTestId('map-mode-floor').click();
  await page.getByTestId('venue-card').filter({ hasText: 'Venetian' }).first().click();
  await expect(page.getByTestId('floor-back')).toBeVisible();
  await page.getByTestId('floor-back').click();
  await expect(page.getByTestId('venue-card').first()).toBeVisible();
});
