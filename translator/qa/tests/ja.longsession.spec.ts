import { expect, type Page, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { goTab, shot } from './helpers';

// US137: a long all-day catalog listing (SWAG pickup, Expo, booths) must not swallow every photo and caption
// taken at that venue all day. Since Issue #38 such resident listings are not shown at all (unless stamped, as a point). Reproduces the user's report with the real
// catalog entry (re:Invent SWAG, ACT068-R0, 7:30-19:30 at the Venetian on 11/30).

const photoFile = path.join(import.meta.dirname, '../media/menu.png');
const png64 = readFileSync(photoFile).toString('base64');
const catalog = JSON.parse(readFileSync(path.join(import.meta.dirname, '../../web/src/data/events.json'), 'utf8')) as { events: { id: string; code?: string; start: string; end: string }[] };
const swag = catalog.events.find((e) => e.code === 'ACT068-R0')!;
const at = (iso: string) => +new Date(iso);

async function seed(page: Page) {
  await page.goto('/');
  await goTab(page, 'timeline');
  await expect(page.getByTestId('timeline')).toBeVisible();
  await page.evaluate(async ({ b64, swagId, swagStart }) => {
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
    await put(main, 'reports', [{ id: 'qa-ls-r1', title: 'qa-ls 出張メモ', createdAt: t(swagStart), updatedAt: t(swagStart) }]);
    const e = (id: string, iso: string, extra: object) => ({ id, reportId: 'qa-ls-r1', at: t(iso), ...extra });
    await put(main, 'entries', [
      // 5 min after the SWAG window opens: near the real edge, should attach.
      e('qa-ls-edge', '2026-11-30T07:35:00-08:00', { kind: 'photo', photo, caption: 'qa-ls-edge' }),
      // midday, hours into the 12-hour window: must NOT attach to the all-day SWAG listing.
      e('qa-ls-mid', '2026-11-30T13:00:00-08:00', { kind: 'text', text: 'qa-ls-mid 昼のメモ' }),
    ]);
    await put(main, 'plans', [{ eventId: swagId, status: 'planned' }]);
    main.close();
  }, { b64: png64, swagId: swag.id, swagStart: swag.start });
  await page.reload();
  await goTab(page, 'timeline');
}

test('US137 終日の展示枠 (re:Invent SWAG) は行に出ず、日中のメモや写真を取り込まない (Issue #38: 常駐枠は除外)', async ({ page }) => {
  await seed(page);
  await page.getByRole('tab', { name: /^11\/30/ }).click();

  // A planned-only resident listing is not a timeline row any more, so nothing can attach to it.
  await expect(page.getByTestId('tl-item').filter({ hasText: 'ACT068-R0' })).toHaveCount(0);

  // Both the edge photo and the midday memo stay as their own rows.
  await expect(page.getByTestId('tl-item').filter({ hasText: 'qa-ls-edge' })).toBeVisible();
  await expect(page.getByTestId('tl-item').filter({ hasText: 'qa-ls-mid' })).toBeVisible();
  await shot(page, '137-day-rows');
});
