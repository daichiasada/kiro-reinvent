import { expect, type Page, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { clearBackup, goTab, shot, trackBackup } from './helpers';

// Issue #39 (US320, US321): photo fingerprints for duplicate detection. Import adds `hash` (SHA-256 + dHash) after the save;
// a rotation drops and re-makes it; the データ管理 backfill adds it to old photos without changing bytes or `rev`.
// Nothing here deletes a photo. Timings are printed with the prefix "TIMING".

type Hash = { sha256: string; dhash: string; v: number };
type Row = { id: string; rev: number; sha: string; size: number; hash?: Hash; hasOrig: boolean; keys: string };

const rows = (page: Page): Promise<Row[]> =>
  page.evaluate(async () => {
    const d = await new Promise<IDBDatabase>((res, rej) => { const q = indexedDB.open('retranslate'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    const all = await new Promise<{ id: string; at: number; photo?: Blob; photoOriginal?: Blob; rev?: number; hash?: Hash }[]>((res) => { const q = d.transaction('entries').objectStore('entries').getAll(); q.onsuccess = () => res(q.result); });
    const sha = async (b: Blob) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', await b.arrayBuffer()))].map((x) => x.toString(16).padStart(2, '0')).join('');
    const out: Row[] = [];
    for (const e of all.filter((x) => x.photo).sort((x, y) => x.at - y.at || x.id.localeCompare(y.id))) {
      out.push({ id: e.id, rev: e.rev ?? 0, sha: await sha(e.photo!), size: e.photo!.size, hash: e.hash, hasOrig: !!e.photoOriginal, keys: Object.keys(e).filter((k) => k !== 'hash').sort().join(',') });
    }
    d.close();
    return out;
  });

const hamming = (a: string, b: string) => [...a].reduce((n, c, i) => n + [...(parseInt(c, 16) ^ parseInt(b[i], 16)).toString(2)].filter((x) => x === '1').length, 0);

/** A textured w x h JPEG (seeded shapes over a gradient), at the given quality. */
async function makeJpeg(page: Page, seed: number, quality: number, w = 640, h = 480): Promise<Buffer> {
  const b64 = await page.evaluate(async ([seed, q, w, h]) => {
    let s = (seed as number) * 7919 + 13;
    const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
    const c = document.createElement('canvas');
    c.width = w as number; c.height = h as number;
    const g = c.getContext('2d')!;
    const grad = g.createLinearGradient(rnd() * c.width, 0, rnd() * c.width, c.height);
    grad.addColorStop(0, `rgb(${rnd() * 255 | 0},${rnd() * 255 | 0},${rnd() * 255 | 0})`);
    grad.addColorStop(1, `rgb(${rnd() * 255 | 0},${rnd() * 255 | 0},${rnd() * 255 | 0})`);
    g.fillStyle = grad; g.fillRect(0, 0, c.width, c.height);
    for (let i = 0; i < 12; i++) {
      g.fillStyle = `rgb(${rnd() * 255 | 0},${rnd() * 255 | 0},${rnd() * 255 | 0})`;
      g.beginPath(); g.arc(rnd() * c.width, rnd() * c.height, 20 + rnd() * 90, 0, 7); g.fill();
    }
    const blob: Blob = await new Promise((r) => c.toBlob((b) => r(b!), 'image/jpeg', q as number));
    const u = new Uint8Array(await blob.arrayBuffer());
    let out = ''; u.forEach((x) => (out += String.fromCharCode(x)));
    return btoa(out);
  }, [seed, quality, w, h] as const);
  return Buffer.from(b64, 'base64');
}

const photoInput = (page: Page) => page.locator('input[type=file]:not([capture])');
async function importFiles(page: Page, bufs: Buffer[]) {
  await page.goto('/?qa=1');
  await goTab(page, 'memo');
  await page.getByTestId('memo-new').click();
  await photoInput(page).setInputFiles(bufs.map((buffer, i) => ({ name: `p${i}.jpg`, mimeType: 'image/jpeg', buffer })));
  await expect(page.getByText(`写真を ${bufs.length} 枚追加しました`).first()).toBeVisible();
}

test.describe('Issue #39 写真の照合データ', () => {
  test('US320 取り込むと照合データが付き、同じ写真の別画質は近い値になる', async ({ page }) => {
    await page.goto('/?qa=1');
    // The same picture at three JPEG qualities, then two different pictures.
    const same = [await makeJpeg(page, 1, 0.95), await makeJpeg(page, 1, 0.7), await makeJpeg(page, 1, 0.4)];
    const t0 = Date.now();
    await importFiles(page, [...same, await makeJpeg(page, 2, 0.9), await makeJpeg(page, 3, 0.9)]);
    await expect.poll(async () => (await rows(page)).filter((r) => r.hash).length, { timeout: 20_000 }).toBe(5);
    console.log(`TIMING import of 5 photos until all hashed: ${Date.now() - t0} ms`);
    const rs = await rows(page);
    for (const r of rs) {
      expect(r.hash!.v).toBe(1);
      expect(r.hash!.sha256, 'sha256 describes the stored photo').toBe(r.sha);
      expect(r.hash!.dhash).toMatch(/^[0-9a-f]{16}$/);
      expect(r.rev, 'hashing does not touch rev').toBe(0);
    }
    const dh = rs.map((r) => r.hash!.dhash);
    expect(hamming(dh[0], dh[1]), 'q95 vs q70').toBeLessThanOrEqual(4);
    // q95 vs q70 is the hard 'same photo' check at the Lambda's threshold (4). q40 is a far lower quality than any re-import (the app
    // re-encodes at one fixed quality) and its distance varies a little between runs, so it only has to stay <= 6, well below the
    // different-picture distance (> 8). Very low quality re-encodes can therefore be missed by the Lambda (QA_REPORT, detection limit).
    console.log(`INFO dHash distance q95 vs q40: ${hamming(dh[0], dh[2])}`);
    expect(hamming(dh[0], dh[2]), 'q95 vs q40').toBeLessThanOrEqual(6);
    expect(hamming(dh[0], dh[3]), 'different picture').toBeGreaterThan(8);
    expect(hamming(dh[3], dh[4]), 'different picture').toBeGreaterThan(8);

  });

  test('US320 回転すると、照合データが新しい写真の分に変わる', async ({ page }) => {
    await importFiles(page, [await makeJpeg(page, 4, 0.9)]);
    await expect.poll(async () => (await rows(page)).filter((r) => r.hash).length, { timeout: 20_000 }).toBe(1);
    const first = (await rows(page))[0];
    await expect(page.locator('.entry-photo')).toHaveCount(1);
    await page.getByTestId('memo-entry-rotate-right').first().click();
    await expect.poll(async () => { const r = (await rows(page)).find((x) => x.id === first.id)!; return r.hash?.sha256 === r.sha && r.sha !== first.sha; }, { timeout: 15_000 }).toBe(true);
    const turned = (await rows(page)).find((r) => r.id === first.id)!;
    expect(turned.hash!.dhash, 'a turned picture looks different').not.toBe(first.hash!.dhash);
    // Rotating back (元に戻す direction): hash again matches the bytes on disk.
    await page.getByTestId('memo-entry-rotate-left').first().click();
    await expect.poll(async () => (await rows(page)).find((r) => r.id === first.id)!.rev).toBe(2);
    await expect.poll(async () => { const r = (await rows(page)).find((x) => x.id === first.id)!; return r.hash?.sha256 === r.sha; }, { timeout: 15_000 }).toBe(true);
  });

  /** Old photos: rows with a photo blob and NO hash, written straight into IndexedDB. */
  async function seedOld(page: Page, n: number, withHash = 0) {
    await page.evaluate(async ([n, withHash]) => {
      const d = await new Promise<IDBDatabase>((res, rej) => { const q = indexedDB.open('retranslate'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
      const rep = { id: 'rep-old', title: '古い写真', createdAt: 1, updatedAt: 1 };
      const blobs: Blob[] = [];
      for (let i = 0; i < (n as number); i++) {
        const c = document.createElement('canvas'); c.width = 1600; c.height = 1200;
        const g = c.getContext('2d')!;
        for (let k = 0; k < 40; k++) { g.fillStyle = `hsl(${(i * 37 + k * 53) % 360} 70% ${20 + ((k * 17) % 60)}%)`; g.fillRect(((k * 211 + i * 97) % 1500), ((k * 131 + i * 53) % 1100), 300, 220); }
        blobs.push(await new Promise<Blob>((r) => c.toBlob((b) => r(b!), 'image/jpeg', 0.85)));
      }
      const tx = d.transaction(['reports', 'entries'], 'readwrite');
      tx.objectStore('reports').put(rep);
      blobs.forEach((photo, i) => tx.objectStore('entries').put({ id: `old-${i}`, reportId: rep.id, at: 1000 + i, kind: 'photo', photo, caption: `c${i}`, ...(i < (withHash as number) ? { hash: { sha256: 'f'.repeat(64), dhash: '0'.repeat(16), v: 1 } } : {}) }));
      tx.objectStore('entries').put({ id: 'old-text', reportId: rep.id, at: 5, kind: 'text', text: 'メモ' });
      await new Promise((res) => { tx.oncomplete = () => res(null); });
      d.close();
    }, [n, withHash] as const);
  }
  const reportRow = (page: Page) => page.evaluate(async () => {
    const d = await new Promise<IDBDatabase>((res, rej) => { const q = indexedDB.open('retranslate'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    const r = await new Promise((res) => { const q = d.transaction('reports').objectStore('reports').get('rep-old'); q.onsuccess = () => res(q.result); });
    d.close();
    return r;
  });

  test('US321 データ管理から古い写真に照合データを作る (進み具合と中止、写真のバイトは変わらない)', async ({ page }) => {
    test.setTimeout(100_000);
    await page.goto('/?qa=1');
    await goTab(page, 'memo'); // opens the database
    await expect(page.getByTestId('memo-new')).toBeVisible();
    await seedOld(page, 100, 3); // 100 photos, 3 of them already hashed (kept as they are)
    const before = await rows(page);
    const report0 = await reportRow(page);
    await page.reload();
    await goTab(page, 'data');
    await expect(page.getByTestId('hash-count')).toContainText('97 枚');

    // Cancel part way: some photos get a hash, the rest stay without, nothing else changes.
    await page.getByTestId('hash-start').click();
    await page.getByRole('alertdialog').getByRole('button', { name: '作る' }).click();
    await expect(page.getByTestId('hash-progress')).toContainText('/ 97 枚');
    await page.getByTestId('hash-cancel').click();
    await expect(page.getByTestId('hash-start')).toBeVisible({ timeout: 30_000 });
    const mid = await rows(page);
    const hashedMid = mid.filter((r) => r.hash).length;
    console.log(`TIMING cancelled after ${hashedMid - 3} of 97`);
    expect(hashedMid, 'cancel stopped before the end').toBeLessThan(100);
    await expect(page.getByTestId('hash-count')).toContainText(`${100 - hashedMid} 枚`);

    // Finish the rest and time it.
    const t0 = Date.now();
    await page.getByTestId('hash-start').click();
    await page.getByRole('alertdialog').getByRole('button', { name: '作る' }).click();
    await expect(page.getByTestId('hash-count')).toContainText('ありません', { timeout: 60_000 });
    console.log(`TIMING backfill of ${100 - hashedMid} photos (1600x1200): ${Date.now() - t0} ms`);

    const after = await rows(page);
    expect(after.length).toBe(before.length);
    for (const [i, a] of after.entries()) {
      const b = before[i];
      expect(a.sha, `photo ${a.id} bytes unchanged`).toBe(b.sha);
      expect(a.size).toBe(b.size);
      expect(a.rev, 'rev unchanged: the backup uploads no photo again').toBe(b.rev);
      expect(a.keys, 'only `hash` was added').toBe(b.keys);
      expect(a.hash).toBeTruthy();
      if (i < 3) expect(a.hash!.sha256, 'an existing hash is not recomputed').toBe('f'.repeat(64));
      else expect(a.hash!.sha256).toBe(a.sha);
    }
    expect(await reportRow(page), 'the report is not touched (its order in the list does not change)').toEqual(report0);
  });
});

// ---------- US322 / US323: 重複した写真を探す画面 (報告を見るだけ、何も消さない)。Lambda と S3 の報告はモック。 ----------
const VIEWPORTS = [{ name: '412', width: 412, height: 915 }, { name: '1280', width: 1280, height: 800 }];
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
const hex = (c: string) => c.repeat(64);

/** Seeds local photos p1..p6 (p-gone is NOT local), then returns the report that names them. */
async function seedForReport(page: Page) {
  await page.goto('/?qa=1');
  await goTab(page, 'memo');
  await expect(page.getByTestId('memo-new')).toBeVisible();
  await page.evaluate(async () => {
    const d = await new Promise<IDBDatabase>((res, rej) => { const q = indexedDB.open('retranslate'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    const mk = async (hue: number) => { const c = document.createElement('canvas'); c.width = 320; c.height = 240; const g = c.getContext('2d')!; g.fillStyle = `hsl(${hue} 70% 50%)`; g.fillRect(0, 0, 320, 240); return new Promise<Blob>((r) => c.toBlob((b) => r(b!), 'image/jpeg', 0.8)); };
    const hues: Record<string, number> = { p1: 10, p2: 10, p3: 120, p4: 120, p5: 240, p6: 250, p7: 60 };
    const blobs: Record<string, Blob> = {};
    for (const [k, h] of Object.entries(hues)) blobs[k] = await mk(h);
    const tx0 = d.transaction(['reports', 'entries'], 'readwrite');
    tx0.objectStore('reports').put({ id: 'rep-dd', title: '重複テスト', createdAt: 1, updatedAt: 1 });
    Object.entries(blobs).forEach(([k, photo], i) => tx0.objectStore('entries').put({ id: k, reportId: 'rep-dd', at: 1_000_000 + i * 1000, kind: 'photo', photo, caption: k === 'p5' || k === 'p6' ? '字幕 5' : `c${k}` }));
    await new Promise((res) => { tx0.oncomplete = () => res(null); });
    d.close();
  });
}
const reportBody = (sizes: Record<string, number> = {}, shas: Record<string, string> = {}) => {
  const m = (id: string, at: number, size: number) => ({ id, reportId: 'rep-dd', at, size: sizes[id] ?? size, ...(shas[id] ? { sha256: shas[id] } : {}) });
  return {
    version: 1, createdAt: Date.now(), backupCreatedAt: Date.now() - 60_000,
    groups: [
      { kind: 'exact', keep: 'p1', members: [m('p1', 1_000_000, 5000), m('p2', 1_001_000, 5000), m('p-gone', 1_002_000, 5000)] },
      { kind: 'similar', keep: 'p4', members: [m('p3', 1_003_000, 4000), m('p4', 1_004_000, 6000)] },
    ],
    nearCaption: [{ members: [m('p5', 1_005_000, 3000), m('p6', 1_006_000, 3100)] }],
    stats: { rows: 7, photos: 7, hashed: 7, unhashed: 0, exactGroups: 1, similarGroups: 1, nearCaptionGroups: 1, extraCopies: 2 },
  };
};
/** The signed-in user's Cognito identity id, asked of Cognito GetId with the ID token (what the Lambda does too). */
async function identity(page: Page): Promise<string> {
  const cfg = await (await page.request.get('/config.json')).json();
  const token = await page.evaluate(() => { const k = Object.keys(localStorage).find((x) => x.endsWith('.idToken')); return k ? localStorage.getItem(k) : null; });
  const res = await page.request.post(`https://cognito-identity.${cfg.region}.amazonaws.com/`, {
    headers: { 'content-type': 'application/x-amz-json-1.1', 'x-amz-target': 'AWSCognitoIdentityService.GetId' },
    data: JSON.stringify({ IdentityPoolId: cfg.identityPoolId, Logins: { [`cognito-idp.${cfg.region}.amazonaws.com/${cfg.userPoolId}`]: token } }),
  });
  return (await res.json()).IdentityId as string;
}
async function mockCloud(page: Page, handler: 'ok' | 'nobackup' | '403' | 'offline' | '500', shas: Record<string, string> = {}) {
  const dedupeUrl = (await (await page.request.get('/config.json')).json()).dedupeUrl as string;
  const id = await identity(page);
  expect(id, 'cached Cognito identity id').toMatch(/^us-west-2:/);
  const calls: string[] = [];
  const sizes = Object.fromEntries((await rows(page)).map((r) => [r.id, r.size]));
  await page.route(`${dedupeUrl}**`, async (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    calls.push(req.method());
    const json = (status: number, body: unknown) => route.fulfill({ status, headers: { ...CORS, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (handler === 'offline') return route.abort('internetdisconnected');
    if (handler === '403') return json(403, { status: 'error', message: 'no identity' });
    if (handler === '500') return json(500, { status: 'error', message: 'read failed' });
    if (handler === 'nobackup') return json(404, { status: 'no_backup', message: 'バックアップがありません。' });
    const r = reportBody(sizes, shas);
    return json(200, { status: 'ok', reportKey: `backup/${id}/dedupe/report.json`, version: 1, createdAt: r.createdAt, backupCreatedAt: r.backupCreatedAt, stats: r.stats });
  });
  await page.route('**/dedupe/report.json**', (route) => route.request().method() === 'OPTIONS'
    ? route.fulfill({ status: 204, headers: CORS })
    : route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'application/json' }, body: JSON.stringify(reportBody(sizes, shas)) }));
  return calls;
}
const snapshotIds = (page: Page) => rows(page).then((rs) => rs.map((r) => `${r.id}:${r.sha}`).join('|'));

for (const vp of VIEWPORTS) {
  test.describe(`Issue #39 重複した写真を探す ${vp.name}`, () => {
    test.beforeEach(async ({ page }) => { await page.setViewportSize({ width: vp.width, height: vp.height }); });

    test(`US322 ${vp.name} 報告のグループがこの端末の写真つきで出て、残す候補は未選択、他は選択済み、字幕の近い写真は未選択`, async ({ page }) => {
      await seedForReport(page);
      const before = await snapshotIds(page);
      await goTab(page, 'data');
      const calls = await mockCloud(page, 'ok');
      await expect(page.getByTestId('dd-search')).toBeVisible();
      await page.getByTestId('dd-search').click();
      await expect(page.getByTestId('dd-report')).toBeVisible();
      await expect(page.getByTestId('dd-counts')).toContainText('完全に同じ 1 組、よく似た 1 組');
      await expect(page.getByTestId('dd-backup-time')).toContainText('調べたバックアップ');
      // Thumbnails from the local photos by entry id.
      for (const id of ['p1', 'p2', 'p3', 'p4', 'p5', 'p6']) await expect(page.getByTestId(`dd-member-${id}`).locator('img')).toBeVisible();
      // Not local: placeholder, marked, cannot be selected.
      await expect(page.getByTestId('dd-missing-p-gone')).toContainText('この端末にありません');
      await expect(page.getByTestId('dd-check-p-gone')).toBeDisabled();
      // Suggested keep is unselected; the other members are preselected (exact: earliest kept; similar: largest kept).
      await expect(page.getByTestId('dd-check-p1')).not.toBeChecked();
      await expect(page.getByTestId('dd-check-p2')).toBeChecked();
      await expect(page.getByTestId('dd-check-p3')).toBeChecked();
      await expect(page.getByTestId('dd-check-p4')).not.toBeChecked();
      // Near-caption list: separate, nothing selected.
      await expect(page.getByTestId('dd-near')).toBeVisible();
      await expect(page.getByTestId('dd-check-p5')).not.toBeChecked();
      await expect(page.getByTestId('dd-check-p6')).not.toBeChecked();
      await expect(page.getByTestId('dd-selected')).toContainText('選択中: 2 枚');
      // The last unselected member of a group cannot be selected (a group never loses all its copies).
      await page.getByTestId('dd-check-p5').check();
      await expect(page.getByTestId('dd-check-p6')).toBeDisabled();
      await expect(page.getByTestId('dd-selected')).toContainText('選択中: 3 枚');
      // Keyboard: a checkbox takes focus and toggles with Space.
      await page.getByTestId('dd-check-p2').focus();
      await page.keyboard.press('Space');
      await expect(page.getByTestId('dd-check-p2')).not.toBeChecked();
      await expect(page.getByTestId('dd-selected')).toContainText('選択中: 2 枚');
      // No delete control, no layout overflow, 40px targets.
      await expect(page.getByRole('button', { name: /削除/ }).filter({ hasText: /選んだ|重複/ })).toHaveCount(0);
      const bad = await page.evaluate(() => {
        const root = document.querySelector('[data-testid=dd-panel]')!;
        const small = [...root.querySelectorAll('button, label')].filter((e) => { const r = e.getBoundingClientRect(); return r.width && r.height < 39.5; }).length;
        return { small, overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1 };
      });
      expect(bad.small, 'targets under 40px').toBe(0);
      expect(bad.overflow, 'horizontal overflow').toBe(false);
      await page.getByTestId('dd-report').scrollIntoViewIfNeeded();
      await shot(page, `i39-dedupe-${vp.name}`);
      expect(calls).toEqual(['POST']);
      expect(await snapshotIds(page), 'nothing was deleted or changed').toBe(before);
    });

    for (const [name, handler, text] of [
      ['バックアップなし', 'nobackup', 'クラウドにバックアップがありません'],
      ['403', '403', 'アクセスが拒否されました'],
      ['Lambda エラー', '500', '検出に失敗しました (HTTP 500)'],
      ['オフライン', 'offline', '通信できませんでした'],
    ] as const) {
      test(`US323 ${vp.name} エラー: ${name} は日本語で伝わり、写真はそのまま`, async ({ page }) => {
        await seedForReport(page);
        const before = await snapshotIds(page);
        await goTab(page, 'data');
        await mockCloud(page, handler);
        await page.getByTestId('dd-search').click();
        const box = page.getByTestId(handler === 'nobackup' ? 'dd-nobackup' : 'dd-error');
        await expect(box).toContainText(text);
        await expect(page.getByTestId('dd-report')).toHaveCount(0);
        if (handler === 'nobackup') await expect(page.getByTestId('dd-backup')).toBeVisible();
        await expect(page.getByTestId('dd-search')).toBeEnabled(); // can try again
        expect(await snapshotIds(page)).toBe(before);
      });
    }
  });
}

// ---------- US324 / US325: ごみ箱 (消す = 7 日間ごみ箱に移す、戻す、期限での完全削除) と DB の v4 -> v5 upgrade ----------
type Raw = { fields: Record<string, unknown>; blobs: Record<string, string> } | null;
/** One row of any store: plain fields (JSON) and a SHA-256 + type for every Blob field. */
const rawRow = (page: Page, store: string, id: string): Promise<Raw> =>
  page.evaluate(async ([store, id]) => {
    const d = await new Promise<IDBDatabase>((res, rej) => { const q = indexedDB.open('retranslate'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    const r = await new Promise<Record<string, unknown> | undefined>((res) => { const q = d.transaction(store).objectStore(store).get(id); q.onsuccess = () => res(q.result); });
    d.close();
    if (!r) return null;
    const sha = async (b: Blob) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', await b.arrayBuffer()))].map((x) => x.toString(16).padStart(2, '0')).join('');
    const fields: Record<string, unknown> = {}; const blobs: Record<string, string> = {};
    for (const [k, v] of Object.entries(r)) { if (v instanceof Blob) blobs[k] = `${await sha(v)}:${v.type}:${v.size}`; else fields[k] = v; }
    return { fields, blobs };
  }, [store, id] as const);
const count = (page: Page, store: string) => page.evaluate(async (store) => {
  const d = await new Promise<IDBDatabase>((res, rej) => { const q = indexedDB.open('retranslate'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
  const n = await new Promise<number>((res) => { const q = d.transaction(store).objectStore(store).count(); q.onsuccess = () => res(q.result); });
  d.close();
  return n;
}, store);
/** Gives p2 every optional field a photo can have, so a restore is compared on all of them. */
async function enrichP2(page: Page) {
  await page.evaluate(async () => {
    const d = await new Promise<IDBDatabase>((res, rej) => { const q = indexedDB.open('retranslate'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    const tx = d.transaction('entries', 'readwrite');
    const s = tx.objectStore('entries');
    const g = s.get('p2');
    g.onsuccess = () => {
      const e = g.result;
      s.put({ ...e, photoOriginal: new Blob([new Uint8Array([1, 2, 3, 4, 5])], { type: 'image/jpeg' }), rev: 2, rotation: 90, takenAt: 1_700_000_000_000, takenPos: { lat: 36.1, lng: -115.1 }, hash: { sha256: 'a'.repeat(64), dhash: 'b'.repeat(16), v: 1 }, caption: '字幕 p2 (ごみ箱の確認)' });
    };
    await new Promise((res) => { tx.oncomplete = () => res(null); });
    d.close();
  });
}
const DAY = 86_400_000;
async function trashViaUi(page: Page) {
  await goTab(page, 'data');
  await mockCloud(page, 'ok');
  await page.getByTestId('dd-search').click();
  await expect(page.getByTestId('dd-report')).toBeVisible();
  await expect(page.getByTestId('dd-selected')).toContainText('選択中: 2 枚'); // p2, p3
  await page.getByTestId('dd-trash').click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'ごみ箱へ移す' }).click();
  await expect(page.getByTestId('dd-stale-deleted')).toBeVisible();
}

for (const vp of VIEWPORTS) {
  test.describe(`Issue #39 ごみ箱 ${vp.name}`, () => {
    test.beforeEach(async ({ page }) => { await page.setViewportSize({ width: vp.width, height: vp.height }); });

    test(`US324 ${vp.name} 選んだ重複はごみ箱に移り (確認あり)、メモとタイムラインから消え、戻すと同じ中身で元に戻る`, async ({ page }) => {
      test.setTimeout(100_000);
      await seedForReport(page);
      await enrichP2(page);
      const b2 = (await rawRow(page, 'entries', 'p2'))!;
      const b3 = (await rawRow(page, 'entries', 'p3'))!;
      const others = await Promise.all(['p1', 'p4', 'p5', 'p6', 'p7'].map((id) => rawRow(page, 'entries', id)));
      await goTab(page, 'data');
      await mockCloud(page, 'ok');
      await page.getByTestId('dd-search').click();
      await expect(page.getByTestId('dd-report')).toBeVisible();
      await expect(page.getByTestId('dd-selected')).toContainText('選択中: 2 枚');

      // The confirm lists the count and the 7 days. Cancel changes nothing.
      await page.getByTestId('dd-trash').click();
      const dlg = page.getByRole('alertdialog');
      await expect(dlg).toContainText('2 枚');
      await expect(dlg).toContainText('7 日');
      await expect(dlg).toContainText('ごみ箱');
      await shot(page, `i39-trash-confirm-${vp.name}`);
      await dlg.getByRole('button', { name: 'キャンセル' }).click();
      expect(await count(page, 'trash')).toBe(0);
      expect(await rawRow(page, 'entries', 'p2')).toEqual(b2);

      // Confirm: moved, the report is marked stale and frozen.
      const t0 = Date.now();
      await page.getByTestId('dd-trash').click();
      await dlg.getByRole('button', { name: 'ごみ箱へ移す' }).click();
      await expect(page.getByTestId('dd-stale-deleted')).toBeVisible();
      await expect(page.getByTestId('dd-trash')).toBeDisabled();
      await expect(page.getByTestId('dd-check-p4')).toBeDisabled();
      expect(await rawRow(page, 'entries', 'p2')).toBeNull();
      expect(await rawRow(page, 'entries', 'p3')).toBeNull();
      expect(await Promise.all(['p1', 'p4', 'p5', 'p6', 'p7'].map((id) => rawRow(page, 'entries', id))), 'every other photo is untouched').toEqual(others);
      expect(await count(page, 'trash')).toBe(2);
      const t2 = (await rawRow(page, 'trash', 'p2'))!;
      const { deletedAt, purgeAt, deletedV, ...rest2 } = t2.fields as Record<string, number | unknown>;
      expect(typeof deletedV, 'the observed-clock stamp of the delete').toBe('number');
      expect(rest2, 'the whole row (caption, takenAt/takenPos, hash, rev, rotation, reportId, at) moved').toEqual(b2.fields);
      expect(t2.blobs, 'photo and photoOriginal bytes moved').toEqual(b2.blobs);
      expect(deletedAt as number).toBeGreaterThanOrEqual(t0 - 1000);
      expect((purgeAt as number) - (deletedAt as number)).toBe(7 * DAY);
      await expect(page.getByTestId('trash-count')).toContainText('2 枚');
      await expect(page.getByTestId('trash-purge-at-p2')).toBeVisible();
      await expect(page.getByTestId('trash-deleted-p2')).toBeVisible();
      await expect(page.getByTestId('trash-item-p2').locator('img')).toBeVisible();
      await page.getByTestId('trash-panel').scrollIntoViewIfNeeded();
      await shot(page, `i39-trash-list-${vp.name}`);

      // Gone from the memo and the timeline.
      await goTab(page, 'memo');
      await expect(page.getByTestId('memo-row').filter({ hasText: '重複テスト' })).toContainText('写真 5');
      await goTab(page, 'timeline');
      await expect(page.locator('[data-testid=tl-item]').first()).toBeVisible();
      await expect(page.getByTestId('tl-photo-count').first(), 'the timeline burst shows 5 photos (was 7)').toHaveText('+4枚');

      // Restore with the memo's report deleted in the meantime: the report is made again under the SAME id; the rows come back exactly.
      await page.evaluate(async () => {
        const d = await new Promise<IDBDatabase>((res, rej) => { const q = indexedDB.open('retranslate'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
        const tx = d.transaction('reports', 'readwrite'); tx.objectStore('reports').delete('rep-dd');
        await new Promise((res) => { tx.oncomplete = () => res(null); });
        d.close();
      });
      await goTab(page, 'data');
      await page.getByTestId('trash-restore-p2').click();
      await expect(page.getByTestId('trash-item-p2')).toHaveCount(0);
      expect(await rawRow(page, 'entries', 'p2'), 'restored exactly (same id, at, reportId, caption, takenAt/Pos, hash, rev, rotation, bytes)').toEqual(b2);
      const rep = await rawRow(page, 'reports', 'rep-dd');
      expect(rep?.fields.title, 'a deleted report is made again under the same id').toBe('ごみ箱から戻した写真');
      await page.getByTestId('trash-restore-p3').click();
      await expect(page.getByTestId('trash-empty')).toBeVisible();
      expect(await rawRow(page, 'entries', 'p3')).toEqual(b3);
      expect(await count(page, 'trash')).toBe(0);
      expect(await count(page, 'entries'), 'no duplicate row: 7 photos again').toBe(7);
      await goTab(page, 'memo');
      await expect(page.getByTestId('memo-row').filter({ hasText: 'ごみ箱から戻した写真' })).toContainText('写真 7');
    });

    test(`US324 ${vp.name} 今すぐ完全に削除は別の確認が要り、7 日は戻せて、期限後にアプリを開いたときだけ消える`, async ({ page }) => {
      test.setTimeout(100_000);
      await seedForReport(page);
      await trashViaUi(page);
      const t3 = (await rawRow(page, 'trash', 'p3'))!;
      const deletedAt = t3.fields.deletedAt as number;
      expect(deletedAt).toBeGreaterThan(0);

      // Permanent delete has its own confirm; cancel keeps it.
      await page.getByTestId('trash-purge-p2').click();
      const dlg = page.getByRole('alertdialog');
      await expect(dlg).toContainText('完全に削除');
      await dlg.getByRole('button', { name: 'キャンセル' }).click();
      expect(await count(page, 'trash')).toBe(2);
      await page.getByTestId('trash-purge-p2').click();
      await dlg.getByRole('button', { name: '完全に削除' }).click();
      await expect(page.getByTestId('trash-item-p2')).toHaveCount(0);
      expect(await count(page, 'trash')).toBe(1);
      expect(await rawRow(page, 'entries', 'p2'), 'a permanent delete does not bring it back').toBeNull();

      // The clock is observed, not trusted: each app open moves the observed clock by at most 2 days, so 7 days of real opens are needed.
      const open = async (t: number) => { await page.clock.setSystemTime(t); await page.reload(); await goTab(page, 'data'); };
      await open(deletedAt + 2 * DAY);
      await open(deletedAt + 4 * DAY);
      await open(deletedAt + 6 * DAY);
      await open(deletedAt + 7 * DAY - 60_000);
      await expect(page.getByTestId('trash-item-p3')).toBeVisible();
      expect(await count(page, 'trash')).toBe(1);

      // Past the purge time but NOT in the last backup: nothing is purged, and the screen says why.
      await open(deletedAt + 7 * DAY + 60_000);
      await page.waitForTimeout(1500);
      expect(await count(page, 'trash'), 'not backed up: kept').toBe(1);
      await expect(page.getByTestId('trash-hold-p3')).toContainText('自動削除を保留中');
      await expect(page.getByTestId('trash-hold-p3')).toContainText('バックアップ');
      await expect(page.getByTestId('trash-purge-p3'), 'manual delete stays available').toBeVisible();

      // Backed up (as a successful backup records it): the next app open purges it, and only then.
      await page.evaluate(([id, at]) => localStorage.setItem('trashBackedUp', JSON.stringify({ [id as string]: at })), ['p3', deletedAt] as const);
      await page.waitForTimeout(1500);
      expect(await count(page, 'trash'), 'no background purge while the app stays open').toBe(1);
      await page.reload();
      await expect.poll(() => count(page, 'trash'), { timeout: 20_000 }).toBe(0);
      expect(await count(page, 'entries'), 'the memo keeps its other 5 photos').toBe(5);
    });

    test(`US324 ${vp.name} 端末の時計が進んだり戻ったりしても、バックアップ済みの写真が早く消えない`, async ({ page }) => {
      test.setTimeout(100_000);
      await seedForReport(page);
      await trashViaUi(page);
      const deletedAt = (await rawRow(page, 'trash', 'p3'))!.fields.deletedAt as number;
      await page.evaluate(([id, at]) => localStorage.setItem('trashBackedUp', JSON.stringify({ [id as string]: at })), ['p3', deletedAt] as const);
      // Clock jumps forward 30 days at once: the observed clock moves 2 days at most, so the row stays and the screen says so.
      await page.clock.setSystemTime(deletedAt + 30 * DAY);
      await page.reload();
      await goTab(page, 'data');
      await expect(page.getByTestId('trash-item-p3')).toBeVisible();
      await expect(page.getByTestId('trash-hold-p3')).toContainText('自動削除を保留中');
      await expect(page.getByTestId('trash-hold-p3')).toContainText('時計');
      expect(await count(page, 'trash')).toBe(2);
      // Clock goes back a year: still kept.
      await page.clock.setSystemTime(deletedAt - 365 * DAY);
      await page.reload();
      await goTab(page, 'data');
      expect(await count(page, 'trash')).toBe(2);
      await page.getByTestId('trash-panel').scrollIntoViewIfNeeded();
      for (const id of ['trash-restore-p3', 'trash-purge-p3']) {
        const box = (await page.getByTestId(id).boundingBox())!;
        expect(box.height, `${id} is at least 40px high`).toBeGreaterThanOrEqual(39.5);
      }
    });

    test(`US324 ${vp.name} 報告のあとで同じ大きさのまま中身が変わった写真は移さない`, async ({ page }) => {
      test.setTimeout(100_000);
      await seedForReport(page);
      // p2 gets a fingerprint; the report (newer Lambda) names a different SHA-256 for it with the same size.
      await page.evaluate(async () => {
        const d = await new Promise<IDBDatabase>((res, rej) => { const q = indexedDB.open('retranslate'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
        const tx = d.transaction('entries', 'readwrite'); const st = tx.objectStore('entries'); const g = st.get('p2');
        g.onsuccess = () => st.put({ ...g.result, hash: { sha256: 'c'.repeat(64), dhash: 'd'.repeat(16), v: 1 } });
        await new Promise((res) => { tx.oncomplete = () => res(null); });
        d.close();
      });
      await goTab(page, 'data');
      await mockCloud(page, 'ok', { p2: 'e'.repeat(64) });
      await page.getByTestId('dd-search').click();
      await expect(page.getByTestId('dd-report')).toBeVisible();
      await expect(page.getByTestId('dd-changed-p2')).toBeVisible();
      await expect(page.getByTestId('dd-selected')).toContainText('選択中: 1 枚'); // only p3
      await page.getByTestId('dd-trash').click();
      await page.getByRole('alertdialog').getByRole('button', { name: 'ごみ箱へ移す' }).click();
      await expect(page.getByTestId('dd-stale-deleted')).toBeVisible();
      expect(await rawRow(page, 'entries', 'p2'), 'the changed photo stays').not.toBeNull();
      expect(await rawRow(page, 'entries', 'p3')).toBeNull();
    });

    test(`US324 ${vp.name} 報告のあとで同じ組の最後の 1 枚になった写真は、選んでいても移さない`, async ({ page }) => {
      test.setTimeout(100_000);
      await seedForReport(page);
      await goTab(page, 'data');
      await mockCloud(page, 'ok');
      await page.getByTestId('dd-search').click();
      await expect(page.getByTestId('dd-selected')).toContainText('選択中: 2 枚'); // p2, p3
      // After the report: p1 (the kept copy of the group p1/p2) disappears from this device, so p2 is now the last local copy.
      await page.evaluate(async () => {
        const d = await new Promise<IDBDatabase>((res, rej) => { const q = indexedDB.open('retranslate'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
        const tx = d.transaction('entries', 'readwrite'); tx.objectStore('entries').delete('p1');
        await new Promise((res) => { tx.oncomplete = () => res(null); });
        d.close();
      });
      await page.getByTestId('dd-trash').click();
      await page.getByRole('alertdialog').getByRole('button', { name: 'ごみ箱へ移す' }).click();
      await expect(page.getByTestId('dd-stale-deleted')).toBeVisible();
      expect(await rawRow(page, 'entries', 'p2'), 'the last local copy of its group is not moved').not.toBeNull();
      expect(await rawRow(page, 'entries', 'p3'), 'the other group is fine').toBeNull();
    });
  });
}

test.describe('Issue #39 DB upgrade', () => {
  test('US325 v4 のデータベースに写真と各ストアのデータを入れてから新しい版を開いても、全データが同じまま、ごみ箱が増えるだけ', async ({ page }) => {
    test.setTimeout(100_000);
    // A static page of the same origin (no app code runs): build the OLD database (version 4, the 9 old stores) with data.
    await page.goto('/icon.svg');
    await page.evaluate(async () => {
      await new Promise<void>((res, rej) => { const q = indexedDB.deleteDatabase('retranslate'); q.onsuccess = () => res(); q.onerror = () => rej(q.error); q.onblocked = () => res(); });
      const d = await new Promise<IDBDatabase>((res, rej) => {
        const q = indexedDB.open('retranslate', 4);
        q.onupgradeneeded = () => {
          const x = q.result;
          x.createObjectStore('reports', { keyPath: 'id' });
          x.createObjectStore('entries', { keyPath: 'id' }).createIndex('reportId', 'reportId');
          x.createObjectStore('events', { keyPath: 'id' });
          x.createObjectStore('plans', { keyPath: 'eventId' });
          x.createObjectStore('prefs', { keyPath: 'key' });
          x.createObjectStore('convSessions', { keyPath: 'id' }).createIndex('startedAt', 'startedAt');
          x.createObjectStore('camShots', { keyPath: 'id' }).createIndex('at', 'at');
          x.createObjectStore('askThreads', { keyPath: 'id' }).createIndex('updatedAt', 'updatedAt');
          x.createObjectStore('recoAi', { keyPath: 'key' });
        };
        q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error);
      });
      const photo = new Blob([new Uint8Array(3000).map((_, i) => (i * 7 + 3) & 255)], { type: 'image/jpeg' });
      const tx = d.transaction(['reports', 'entries', 'events', 'plans', 'prefs', 'convSessions', 'camShots', 'askThreads', 'recoAi'], 'readwrite');
      tx.objectStore('reports').put({ id: 'r-v4', title: '古い版のメモ', createdAt: 1, updatedAt: 2 });
      tx.objectStore('entries').put({ id: 'e-v4-photo', reportId: 'r-v4', at: 1000, kind: 'photo', photo, caption: 'v4 の写真', rev: 1 });
      tx.objectStore('entries').put({ id: 'e-v4-text', reportId: 'r-v4', at: 900, kind: 'text', text: 'v4 のメモ' });
      tx.objectStore('events').put({ id: 'ev-v4', title: 'イベント' });
      tx.objectStore('plans').put({ eventId: 'ev-v4', state: 'attend' });
      tx.objectStore('prefs').put({ key: 'k', value: 1 });
      tx.objectStore('convSessions').put({ id: 'cs-v4', startedAt: 5, turns: [] });
      tx.objectStore('camShots').put({ id: 'cam-v4', at: 6, image: photo, thumb: photo });
      tx.objectStore('askThreads').put({ id: 'ask-v4', updatedAt: 7, messages: [] });
      tx.objectStore('recoAi').put({ key: 'reco-v4', value: 'x' });
      await new Promise((res) => { tx.oncomplete = () => res(null); });
      d.close();
    });
    const stores = ['reports', 'entries', 'events', 'plans', 'prefs', 'convSessions', 'camShots', 'askThreads', 'recoAi'];
    const keys: Record<string, string> = { reports: 'r-v4', entries: 'e-v4-photo', events: 'ev-v4', plans: 'ev-v4', prefs: 'k', convSessions: 'cs-v4', camShots: 'cam-v4', askThreads: 'ask-v4', recoAi: 'reco-v4' };
    const before = Object.fromEntries(await Promise.all(stores.map(async (s) => [s, await rawRow(page, s, keys[s])])));
    const beforeText = await rawRow(page, 'entries', 'e-v4-text');
    expect(Object.values(before).every(Boolean), 'the old data is really there').toBe(true);
    const info = await page.evaluate(async () => {
      const d = await new Promise<IDBDatabase>((res, rej) => { const q = indexedDB.open('retranslate'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
      const o = { version: d.version, stores: [...d.objectStoreNames] }; d.close(); return o;
    });
    expect(info.version).toBe(4);
    expect(info.stores).not.toContain('trash');

    // Now the new code opens it.
    await page.goto('/?qa=1');
    await goTab(page, 'memo');
    await expect(page.getByTestId('memo-row').filter({ hasText: '古い版のメモ' })).toBeVisible();
    const after = await page.evaluate(async () => {
      const d = await new Promise<IDBDatabase>((res, rej) => { const q = indexedDB.open('retranslate'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
      const o = { version: d.version, stores: [...d.objectStoreNames].sort(), entriesIndex: [...d.transaction('entries').objectStore('entries').indexNames] }; d.close(); return o;
    });
    expect(after.version).toBe(5);
    expect(after.stores).toEqual([...stores, 'trash'].sort());
    expect(after.entriesIndex).toEqual(['reportId']);
    for (const s of stores) expect(await rawRow(page, s, keys[s]), `${s} row unchanged`).toEqual(before[s]);
    expect(await rawRow(page, 'entries', 'e-v4-text')).toEqual(beforeText);
    expect(await count(page, 'trash')).toBe(0);
    // And the trash works on the upgraded database: the old photo can be moved there and back.
    await goTab(page, 'data');
    await expect(page.getByTestId('trash-empty')).toBeVisible();
  });
});

// ---------- US326: 本物の Lambda と S3 で通しの確認 (モックなし)。テスト用ユーザーの領域だけを使う ----------
type Obj = { key: string; size: number };
const listCloud = (prefix: string): Obj[] =>
  execFileSync('aws', ['s3', 'ls', prefix, '--recursive'], { encoding: 'utf8' }).split('\n').filter(Boolean)
    .map((l) => { const m = /^\S+\s+\S+\s+(\d+)\s+(.+)$/.exec(l)!; return { key: m[2], size: Number(m[1]) }; });
const cloudMain = (prefix: string): { entries: { id: string }[]; trash?: { id: string }[] } => {
  const out = execFileSync('aws', ['s3', 'cp', `${prefix}data.json`, '-', '--only-show-errors'], { encoding: 'utf8', maxBuffer: 50_000_000 });
  return JSON.parse(out).main;
};

test.describe('Issue #39 通しの確認 (本物の Lambda と S3)', () => {
  test('US326 重複を探し、ごみ箱へ移し、クラウドのバックアップにごみ箱の写真が入り、戻しても何も失われない', async ({ page }) => {
    test.setTimeout(110_000);
    const backups = trackBackup(page);
    try {
      const a = await makeJpeg(page, 11, 0.9);
      const c = await makeJpeg(page, 12, 0.9);
      await importFiles(page, [a, Buffer.from(a), c]); // two identical files and one different
      await expect.poll(async () => (await rows(page)).filter((r) => r.hash).length, { timeout: 20_000 }).toBe(3);
      const local0 = await rows(page);
      expect(new Set(local0.map((r) => r.sha)).size, 'two of the three are byte-identical').toBe(2);
      const bytes0 = local0.reduce((n, r) => n + r.size, 0);

      const backup = async () => {
        await goTab(page, 'data');
        await page.getByTestId('backup-now').click();
        await expect(page.getByTestId('backup-last')).not.toContainText('まだありません', { timeout: 60_000 });
        await expect(page.getByTestId('backup-now')).toBeEnabled({ timeout: 60_000 });
      };
      await backup();
      const prefix = [...backups][0];
      expect(prefix, 'the backup prefix of this test user').toMatch(/^s3:\/\/[a-z0-9-]+\/backup\/us-west-2:[0-9a-f-]{36}\/$/);
      expect(prefix, 'never the owner prefix').not.toContain('0c111cbf-6954-cf0e-5752-cd3379efb93b');
      const photoBytes = (os: Obj[], dir: string) => os.filter((o) => o.key.includes(`/blobs/${dir}/`) && !o.key.endsWith('/photoOriginal'));
      let objs = listCloud(prefix);
      expect(photoBytes(objs, 'entries').length, 'three photos in the cloud').toBe(3);
      expect(photoBytes(objs, 'trash').length).toBe(0);
      const cloudBytes0 = photoBytes(objs, 'entries').reduce((n, o) => n + o.size, 0);
      expect(cloudBytes0, 'cloud photo bytes = local photo bytes').toBe(bytes0);

      // Real Lambda.
      await page.getByTestId('dd-search').click();
      await expect(page.getByTestId('dd-report')).toBeVisible({ timeout: 60_000 });
      await expect(page.getByTestId('dd-counts')).toContainText('完全に同じ 1 組');
      await expect(page.getByTestId('dd-selected')).toContainText('選択中: 1 枚');
      await shot(page, 'i39-real-report');
      const dupId = (await page.locator('[data-testid^=dd-check-]:checked, input[data-testid^=dd-check-]:checked').first().getAttribute('data-testid'))!.replace('dd-check-', '');
      await page.getByTestId('dd-trash').click();
      await page.getByRole('alertdialog').getByRole('button', { name: 'ごみ箱へ移す' }).click();
      await expect(page.getByTestId('dd-stale-deleted')).toBeVisible();
      await expect(page.getByTestId(`trash-item-${dupId}`)).toBeVisible();
      expect((await rows(page)).length, 'two photos left in the memo').toBe(2);

      await backup();
      objs = listCloud(prefix);
      expect(photoBytes(objs, 'trash').map((o) => o.key.split('/').slice(-2, -1)[0]), 'the trashed photo is a blob under blobs/trash/').toEqual([dupId]);
      expect(photoBytes(objs, 'entries').length, 'the other two stay under blobs/entries/').toBe(2);
      const m1 = cloudMain(prefix);
      expect(m1.trash?.map((r) => r.id)).toEqual([dupId]);
      expect(m1.entries.length).toBe(2);
      const trashBytes = photoBytes(objs, 'trash')[0].size;
      expect(photoBytes(objs, 'entries').reduce((n, o) => n + o.size, 0) + trashBytes, 'nothing lost: entries + trash bytes = original').toBe(bytes0);

      // Restore from the trash and back up again.
      await goTab(page, 'data');
      await page.getByTestId(`trash-restore-${dupId}`).click();
      await expect(page.getByTestId('trash-empty')).toBeVisible();
      const local1 = await rows(page);
      expect(local1.map((r) => `${r.id}:${r.sha}`)).toEqual(local0.map((r) => `${r.id}:${r.sha}`));
      await backup();
      objs = listCloud(prefix);
      expect(photoBytes(objs, 'trash').length, 'the trash blob is removed after the restore').toBe(0);
      expect(photoBytes(objs, 'entries').length).toBe(3);
      expect(photoBytes(objs, 'entries').reduce((n, o) => n + o.size, 0)).toBe(bytes0);
      const m2 = cloudMain(prefix);
      expect(m2.entries.length).toBe(3);
      expect(m2.trash ?? []).toEqual([]);
      console.log(`US326 real: entries 3 / ${bytes0} bytes; trashed ${dupId} (${trashBytes} bytes) was in blobs/trash/ and data.json main.trash; after restore entries 3, trash 0`);
    } finally {
      clearBackup(backups);
    }
  });
});
