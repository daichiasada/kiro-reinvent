import { expect, type Page, test } from '@playwright/test';
import { checkLayout, goTab, pickVenue, shot } from './helpers';

// US21-US24: stamp rally (イベント tab). Everything is stored on the device, so each test
// starts from a fresh browser context and leaves nothing behind in AWS.
const card = (p: Page, title: string) => p.getByTestId('event-card').filter({ has: p.getByRole('heading', { name: title }) });

async function openEvents(page: Page) {
  await page.goto('/');
  await goTab(page, 'events');
  await expect(page.getByText(/^スタンプ \d+\/\d+$/)).toBeVisible();
}

async function addEvent(page: Page, f: { title: string; date: string; start: string; end: string; venue?: string; room?: string }) {
  await page.getByTestId('ev-add').click();
  await page.getByLabel('タイトル').fill(f.title);
  await page.getByLabel(/^日付 \(/).fill(f.date);
  await page.getByLabel('開始').fill(f.start);
  await page.getByLabel('終了').fill(f.end);
  if (f.venue) await pickVenue(page, f.venue);
  if (f.room) await page.getByLabel('部屋・場所').fill(f.room);
  await page.getByTestId('add-save').click();
}

test('US21 イベント: 公式データを日別に見て、参加する/見送る/参加済みが再読み込み後も残る', async ({ page }) => {
  await openEvents(page);
  await checkLayout(page, 'events-initial');

  // Bundled public data: the CEO keynote on 12/1 (Venetian), 8:30-10:45 Las Vegas time
  // (the catalog extended it from 10:30 to 10:45 after the 2026-11-22 snapshot; see EVENT_SOURCES.md).
  await page.getByRole('tab', { name: /12\/1/ }).click();
  await page.getByLabel('イベントを検索').fill('CEO Keynote');
  const keynote = card(page, 'CEO Keynote').first();
  await expect(keynote).toContainText('08:30–10:45');
  await expect(keynote).toContainText('Venetian');
  await expect(keynote).toContainText('状態: 未選択');

  await keynote.getByRole('button', { name: '参加する' }).click();
  await expect(keynote).toContainText('状態: 参加予定');
  await expect(page.getByText('スタンプ 0/1')).toBeVisible();
  await keynote.getByRole('button', { name: '参加済み' }).click();
  await expect(keynote).toContainText('参加済み (スタンプ済み)');
  await expect(page.getByText('スタンプ 1/1')).toBeVisible();
  await expect(page.getByLabel('会場バッジ').locator('.vbadge.on')).toHaveCount(1);
  await expect(page.getByLabel('実績').getByText('初スタンプ')).toBeVisible();
  await shot(page, '22-events-stamped');

  // Another day: the 12/3 Technical Innovations keynote, skipped (dimmed, can be hidden).
  await page.getByRole('tab', { name: /12\/3/ }).click();
  await page.getByLabel('イベントを検索').fill('Technical Innovations Keynote');
  const tech = card(page, 'Technical Innovations Keynote').first();
  await tech.getByRole('button', { name: '見送る' }).click();
  await expect(tech).toHaveAttribute('data-status', 'skipped');
  await page.getByTestId('ev-hide-skipped').click();
  await expect(card(page, 'Technical Innovations Keynote')).toHaveCount(0);
  await page.getByTestId('ev-hide-skipped').click();

  // State survives a reload.
  await page.reload();
  await goTab(page, 'events');
  await expect(page.getByText('スタンプ 1/1')).toBeVisible();
  await page.getByRole('tab', { name: /12\/3/ }).click();
  await page.getByLabel('イベントを検索').fill('Technical Innovations Keynote');
  await expect(card(page, 'Technical Innovations Keynote').first()).toHaveAttribute('data-status', 'skipped');
  await page.getByRole('tab', { name: /12\/1/ }).click();
  await page.getByLabel('イベントを検索').fill('CEO Keynote');
  await expect(card(page, 'CEO Keynote').first()).toHaveAttribute('data-status', 'attended');

  // Tapping the active state clears it.
  await card(page, 'CEO Keynote').first().getByRole('button', { name: '参加済み' }).click();
  await expect(card(page, 'CEO Keynote').first()).toHaveAttribute('data-status', 'none');
  await checkLayout(page, 'events-list');
});

test('US22 イベント: 会場別の一覧と会場ごとの件数が分かり、フロア図に移れる', async ({ page }) => {
  await openEvents(page);
  await page.getByRole('tab', { name: /12\/2/ }).click();
  const chips = page.getByLabel('会場で絞り込み');
  for (const v of ['Venetian', 'Forum', 'Caesars', 'Wynn', 'MGM']) await expect(chips.getByRole('button', { name: new RegExp(`^${v} [1-9]\\d*`) })).toBeVisible();
  await chips.getByRole('button', { name: /^Venetian/ }).click();
  await page.getByTestId('ev-group-venue').click();
  await expect(page.locator('.ev-group').first()).toContainText('The Venetian');
  await expect(page.locator('.ev-group')).toHaveCount(1);
  await expect(page.getByTestId('event-card').first()).toContainText('Venetian');
  await shot(page, '23-events-by-venue');
  await checkLayout(page, 'events-by-venue');

  // Floor map link opens the 位置 tab on that venue's floor maps.
  await page.locator('.ev-group').getByRole('button', { name: /フロア図/ }).click();
  await expect(page.getByTestId('nav-more')).toHaveAttribute('aria-current', 'page');
  await expect(page.getByText(/フロア図|Venetian/).first()).toBeVisible();
});

test('US23 イベント: 手動追加、貼り付け、CSV、ICS で取り込み、時間が重なると警告する', async ({ page }) => {
  await openEvents(page);
  await page.getByRole('tab', { name: /11\/30/ }).click();

  // Manual add.
  await addEvent(page, { title: 'qa-手動ランチ', date: '2026-11-30', start: '12:00', end: '13:00', venue: 'wynn', room: 'Tableau' });
  const search = page.getByLabel('イベントを検索');
  // After an add/import the app searches for the new title; wait for that, then widen to all QA items.
  const showQa = async (title?: string) => {
    if (title) await expect(search).toHaveValue(title);
    await search.fill('qa-');
  };
  await showQa('qa-手動ランチ');
  const lunch = card(page, 'qa-手動ランチ');
  await expect(lunch).toContainText('12:00–13:00');
  await expect(lunch).toContainText('Wynn · Tableau');
  await expect(lunch).toContainText('マイ予定');

  // Paste import (one per line) overlapping the lunch.
  await page.getByTestId('ev-import').click();
  await page.getByRole('textbox', { name: '貼り付け' }).fill('11/30 12:30-13:30 qa-貼り付け会議 @Venetian Hall B\nこれは不正な行');
  await page.getByTestId('import-run').click();
  await showQa('qa-貼り付け会議');
  await expect(card(page, 'qa-貼り付け会議')).toContainText('Venetian · Hall B');
  await showQa();
  await expect(lunch).toBeVisible();

  await lunch.getByRole('button', { name: '参加する' }).click();
  await card(page, 'qa-貼り付け会議').getByRole('button', { name: '参加する' }).click();
  await expect(lunch.getByTestId('ev-conflict')).toContainText('時間が重なっています');
  await expect(lunch.getByTestId('ev-conflict')).toContainText('qa-貼り付け会議');
  await shot(page, '24-events-conflict');
  await card(page, 'qa-貼り付け会議').getByRole('button', { name: '見送る' }).click();
  await expect(lunch.getByTestId('ev-conflict')).toHaveCount(0);

  // CSV.
  await page.getByTestId('ev-import').click();
  await page.getByRole('textbox', { name: '貼り付け' }).fill('title,start,end,venue,room\n"qa-CSV, 打ち合わせ",2026-11-30 15:00,2026-11-30 16:00,Caesars Forum,Summit 100');
  await page.getByTestId('import-run').click();
  await showQa('qa-CSV, 打ち合わせ');
  await expect(card(page, 'qa-CSV, 打ち合わせ')).toContainText('Forum · Summit 100');

  // ICS file; LOCATION maps to a venue.
  const ics = [
    'BEGIN:VCALENDAR', 'VERSION:2.0',
    'BEGIN:VEVENT', 'SUMMARY:qa-ICS 朝食', 'DTSTART:20261130T073000', 'DTEND:20261130T083000', 'LOCATION:MGM Grand\\, Level 1', 'END:VEVENT',
    'END:VCALENDAR', '',
  ].join('\r\n');
  await page.getByTestId('ev-import').click();
  await page.locator('input[type=file]').setInputFiles({ name: 'qa.ics', mimeType: 'text/calendar', buffer: Buffer.from(ics) });
  await showQa('qa-ICS 朝食');
  const icsCard = card(page, 'qa-ICS 朝食');
  await expect(icsCard).toContainText('07:30–08:30');
  await expect(icsCard).toContainText('MGM');

  // User events survive a reload and can be deleted.
  await page.reload();
  await goTab(page, 'events');
  await page.getByRole('tab', { name: /11\/30/ }).click();
  await showQa();
  await expect(card(page, 'qa-手動ランチ')).toHaveAttribute('data-status', 'planned');
  await card(page, 'qa-手動ランチ').getByRole('button', { name: /を削除/ }).click();
  await expect(card(page, 'qa-手動ランチ')).toHaveCount(0);
  await checkLayout(page, 'events-imported');
});

test('US24 IndexedDB v2 移行: 既存のメモが消えない', async ({ page }) => {
  // Build a version 1 database (reports + entries only) with one memo, as an older app did.
  await page.goto('/manifest.webmanifest');
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const del = indexedDB.deleteDatabase('retranslate');
        del.onsuccess = del.onerror = () => {
          const req = indexedDB.open('retranslate', 1);
          req.onupgradeneeded = () => {
            req.result.createObjectStore('reports', { keyPath: 'id' });
            req.result.createObjectStore('entries', { keyPath: 'id' }).createIndex('reportId', 'reportId');
          };
          req.onsuccess = () => {
            const tx = req.result.transaction('reports', 'readwrite');
            tx.objectStore('reports').put({ id: 'qa-old', title: '移行前のメモ', createdAt: 1, updatedAt: 1 });
            tx.oncomplete = () => { req.result.close(); resolve(); };
          };
          req.onerror = () => reject(req.error);
        };
      }),
  );
  await page.goto('/');
  await goTab(page, 'memo');
  await expect(page.getByText('移行前のメモ')).toBeVisible();
  // The new stores work in the upgraded database.
  await goTab(page, 'events');
  await page.getByRole('tab', { name: /12\/1/ }).click();
  await page.getByLabel('イベントを検索').fill('CEO Keynote');
  await card(page, 'CEO Keynote').first().getByRole('button', { name: '参加する' }).click();
  await page.reload();
  await goTab(page, 'memo');
  await expect(page.getByText('移行前のメモ')).toBeVisible();
  const version = await page.evaluate(() => new Promise<number>((r) => { const q = indexedDB.open('retranslate'); q.onsuccess = () => { r(q.result.version); q.result.close(); }; }));
  expect(version).toBe(4); // v3 adds 'prefs' (おすすめ), v4 the history stores
});

test('US24b IndexedDB v2 から v3 への移行: 予定 (plans) とイベント履歴 (events) が消えない', async ({ page }) => {
  // Build a version 2 database (reports, entries, events, plans) holding one plan and one event.
  await page.goto('/manifest.webmanifest');
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const del = indexedDB.deleteDatabase('retranslate');
        del.onsuccess = del.onerror = () => {
          const req = indexedDB.open('retranslate', 2);
          req.onupgradeneeded = () => {
            const db = req.result;
            db.createObjectStore('reports', { keyPath: 'id' });
            db.createObjectStore('entries', { keyPath: 'id' }).createIndex('reportId', 'reportId');
            db.createObjectStore('events', { keyPath: 'id' });
            db.createObjectStore('plans', { keyPath: 'eventId' });
          };
          req.onsuccess = () => {
            const tx = req.result.transaction(['reports', 'plans', 'events'], 'readwrite');
            tx.objectStore('events').put({ id: 'qa-v2-event', title: 'v2 event' });
            tx.objectStore('reports').put({ id: 'qa-v2', title: 'v2 のメモ', createdAt: 1, updatedAt: 1 });
            tx.objectStore('plans').put({ eventId: 'qa-v2-plan', status: 'planned' });
            tx.oncomplete = () => { req.result.close(); resolve(); };
          };
          req.onerror = () => reject(req.error);
        };
      }),
  );
  await page.goto('/');
  await goTab(page, 'memo');
  await expect(page.getByText('v2 のメモ')).toBeVisible();
  const after = await page.evaluate(() => new Promise<{ version: number; stores: string[]; plan: unknown; event: unknown }>((resolve, reject) => {
    const q = indexedDB.open('retranslate');
    q.onerror = () => reject(q.error);
    q.onsuccess = () => {
      const db = q.result;
      const tx = db.transaction(['plans', 'events']);
      const g = tx.objectStore('plans').get('qa-v2-plan');
      const e = tx.objectStore('events').get('qa-v2-event');
      tx.oncomplete = () => { const r = { version: db.version, stores: [...db.objectStoreNames].sort(), plan: g.result, event: e.result }; db.close(); resolve(r); };
    };
  }));
  expect(after.version).toBe(4);
  expect(after.stores).toEqual(['askThreads', 'camShots', 'convSessions', 'entries', 'events', 'plans', 'prefs', 'recoAi', 'reports']);
  expect(after.plan).toEqual({ eventId: 'qa-v2-plan', status: 'planned' });
  expect(after.event).toEqual({ id: 'qa-v2-event', title: 'v2 event' });
});

test('US24c IndexedDB v3 から v4 への移行: メモ・写真・予定・イベント・好みが消えず、履歴の保存先が増える', async ({ page }) => {
  // Build a version 3 database (reports, entries, events, plans, prefs) as the previous app did.
  await page.goto('/manifest.webmanifest');
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const del = indexedDB.deleteDatabase('retranslate');
        del.onsuccess = del.onerror = () => {
          const req = indexedDB.open('retranslate', 3);
          req.onupgradeneeded = () => {
            const db = req.result;
            db.createObjectStore('reports', { keyPath: 'id' });
            db.createObjectStore('entries', { keyPath: 'id' }).createIndex('reportId', 'reportId');
            db.createObjectStore('events', { keyPath: 'id' });
            db.createObjectStore('plans', { keyPath: 'eventId' });
            db.createObjectStore('prefs', { keyPath: 'key' });
          };
          req.onsuccess = () => {
            const tx = req.result.transaction(['reports', 'entries', 'events', 'plans', 'prefs'], 'readwrite');
            tx.objectStore('reports').put({ id: 'qa-v3', title: 'v3 のメモ', createdAt: 1, updatedAt: 1 });
            tx.objectStore('entries').put({ id: 'qa-v3-text', reportId: 'qa-v3', at: 1, kind: 'text', text: 'v3 の本文' });
            tx.objectStore('entries').put({ id: 'qa-v3-photo', reportId: 'qa-v3', at: 2, kind: 'photo', photo: new Blob([new Uint8Array([255, 216, 255, 217])], { type: 'image/jpeg' }) });
            tx.objectStore('events').put({ id: 'qa-v3-event', title: 'v3 event' });
            tx.objectStore('plans').put({ eventId: 'qa-v3-plan', status: 'attended' });
            tx.objectStore('prefs').put({ key: 'qa-v3-pref', value: { tracks: ['Serverless'] } });
            tx.oncomplete = () => { req.result.close(); resolve(); };
          };
          req.onerror = () => reject(req.error);
        };
      }),
  );
  await page.goto('/');
  await goTab(page, 'memo');
  await expect(page.getByText('v3 のメモ')).toBeVisible();
  const after = await page.evaluate(() => new Promise<Record<string, unknown>>((resolve, reject) => {
    const q = indexedDB.open('retranslate');
    q.onerror = () => reject(q.error);
    q.onsuccess = () => {
      const db = q.result;
      const names = ['reports', 'entries', 'events', 'plans', 'prefs'];
      const tx = db.transaction(names);
      const r = {
        report: tx.objectStore('reports').get('qa-v3'),
        text: tx.objectStore('entries').get('qa-v3-text'),
        photo: tx.objectStore('entries').get('qa-v3-photo'),
        event: tx.objectStore('events').get('qa-v3-event'),
        plan: tx.objectStore('plans').get('qa-v3-plan'),
        pref: tx.objectStore('prefs').get('qa-v3-pref'),
      };
      tx.oncomplete = () => {
        const photo = r.photo.result as { photo: Blob };
        const out = {
          version: db.version,
          stores: [...db.objectStoreNames].sort(),
          indexes: {
            convSessions: [...db.transaction('convSessions').objectStore('convSessions').indexNames],
            camShots: [...db.transaction('camShots').objectStore('camShots').indexNames],
            askThreads: [...db.transaction('askThreads').objectStore('askThreads').indexNames],
          },
          report: r.report.result, text: r.text.result, photoSize: photo.photo.size, event: r.event.result, plan: r.plan.result, pref: r.pref.result,
        };
        db.close();
        resolve(out);
      };
    };
  }));
  expect(after.version).toBe(4);
  expect(after.stores).toEqual(['askThreads', 'camShots', 'convSessions', 'entries', 'events', 'plans', 'prefs', 'recoAi', 'reports']);
  expect(after.indexes).toEqual({ convSessions: ['startedAt'], camShots: ['at'], askThreads: ['updatedAt'] });
  expect(after.report).toEqual({ id: 'qa-v3', title: 'v3 のメモ', createdAt: 1, updatedAt: 1 });
  expect(after.text).toEqual({ id: 'qa-v3-text', reportId: 'qa-v3', at: 1, kind: 'text', text: 'v3 の本文' });
  expect(after.photoSize).toBe(4);
  expect(after.event).toEqual({ id: 'qa-v3-event', title: 'v3 event' });
  expect(after.plan).toEqual({ eventId: 'qa-v3-plan', status: 'attended' });
  expect(after.pref).toEqual({ key: 'qa-v3-pref', value: { tracks: ['Serverless'] } });
  // The memo opens with both entries, and the new history stores accept data.
  await page.getByText('v3 のメモ').click();
  await expect(page.getByTestId('memo-entry')).toHaveCount(2);
  await goTab(page, 'data');
  await expect(page.getByTestId('data-memo')).toContainText('1 件');
  await expect(page.getByTestId('data-conv')).toContainText('0 件');
});
