import { expect, type Page, test } from '@playwright/test';
import { goTab } from './helpers';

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
    expect(hamming(dh[0], dh[2]), 'q95 vs q40').toBeLessThanOrEqual(4);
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
