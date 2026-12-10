import { expect, type Page, test } from '@playwright/test';
import { goTab, shot } from './helpers';

// Issue #39 (US316 to US319): a photo picked in the memo gallery keeps its EXIF shooting time and GPS position (read before
// the re-encode that strips them). `at` is unchanged. The timeline and the photo map prefer the EXIF values.
// The map needs WebGL (SwiftShader). Fresh context per test: no fixes exist, so a pin can only come from EXIF.
test.use({ launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] } });

const VENETIAN = { lat: 36.12117, lng: -115.16965 };
const TAKEN_ISO = '2026-12-02T10:30:15-08:00'; // a trip day before the import date (2026-12-10 in QA)

/** Real JPEG made in the page, then an APP1 Exif segment (big endian) is spliced in after SOI. */
async function makeJpeg(page: Page, exif?: { time: string; offset: string; lat: number; lng: number; broken?: boolean }): Promise<Buffer> {
  const b64 = await page.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 64; c.height = 48;
    const g = c.getContext('2d')!;
    g.fillStyle = '#c33'; g.fillRect(0, 0, 64, 48);
    const blob: Blob = await new Promise((r) => c.toBlob((b) => r(b!), 'image/jpeg', 0.8));
    const u = new Uint8Array(await blob.arrayBuffer());
    let s = ''; u.forEach((x) => (s += String.fromCharCode(x)));
    return btoa(s);
  });
  const jpg = Buffer.from(b64, 'base64');
  if (!exif) return jpg;
  const w16 = (n: number) => [n >> 8, n & 255];
  const w32 = (n: number) => [(n >>> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255];
  const asc = (s: string) => [...Buffer.from(s + '\0', 'latin1')];
  const dms = (v: number) => { const a = Math.abs(v); const d = Math.floor(a); const m = Math.floor((a - d) * 60); const s = Math.round(((a - d) * 60 - m) * 60 * 100); return [...w32(d), ...w32(1), ...w32(m), ...w32(1), ...w32(s), ...w32(100)]; };
  const ent = (tag: number, type: number, count: number, val: number[]) => [...w16(tag), ...w16(type), ...w32(count), ...val];
  const pad4 = (b: number[]) => [...b, ...Array(4 - b.length).fill(0)];
  // layout: 8 header | IFD0 (2 entries) 30 | ExifIFD (2 entries) 30 | GPS IFD (4 entries) 54 | data
  const ifd0 = 8, exifIfd = ifd0 + 2 + 24 + 4, gpsIfd = exifIfd + 2 + 24 + 4, data0 = gpsIfd + 2 + 48 + 4;
  const t = asc(exif.time), o = asc(exif.offset), lat = dms(exif.lat), lng = dms(exif.lng);
  const tOff = data0, oOff = tOff + t.length, latOff = oOff + o.length, lngOff = latOff + 24;
  const tiff = [
    0x4d, 0x4d, ...w16(42), ...w32(ifd0),
    ...w16(2), ...ent(0x8769, 4, 1, w32(exifIfd)), ...ent(0x8825, 4, 1, w32(gpsIfd)), ...w32(0),
    ...w16(2), ...ent(0x9003, 2, t.length, w32(tOff)), ...ent(0x9011, 2, o.length, w32(oOff)), ...w32(0),
    ...w16(4), ...ent(1, 2, 2, pad4(asc(exif.lat < 0 ? 'S' : 'N'))), ...ent(2, 5, 3, w32(latOff)), ...ent(3, 2, 2, pad4(asc(exif.lng < 0 ? 'W' : 'E'))), ...ent(4, 5, 3, w32(lngOff)), ...w32(0),
    ...t, ...o, ...lat, ...lng,
  ];
  let app1 = [...Buffer.from('Exif\0\0', 'latin1'), ...tiff];
  if (exif.broken) app1 = app1.slice(0, 40).map((x, i) => (i > 20 ? (x ^ 0xa5) : x)); // truncated and scrambled: the parser must give up quietly
  const seg = Buffer.from([0xff, 0xe1, ...w16(app1.length + 2), ...app1]);
  return Buffer.concat([jpg.subarray(0, 2), seg, jpg.subarray(2)]);
}

type Row = { id: string; at: number; takenAt?: number; takenPos?: { lat: number; lng: number }; photo?: Blob };
const rows = (page: Page) => page.evaluate(() => new Promise<Row[]>((res, rej) => {
  const q = indexedDB.open('retranslate');
  q.onsuccess = () => {
    const r = q.result.transaction('entries').objectStore('entries').getAll();
    r.onsuccess = () => res((r.result as Row[]).filter((e) => (e as { kind?: string }).kind === 'photo').map((e) => ({ id: e.id, at: e.at, takenAt: e.takenAt, takenPos: e.takenPos })));
    r.onerror = () => rej(r.error);
  };
}));

async function importFile(page: Page, buffer: Buffer) {
  await page.goto('/?qa=1');
  await goTab(page, 'memo');
  await page.getByTestId('memo-new').click();
  await page.locator('input[type=file]:not([capture])').setInputFiles({ name: 'p.jpg', mimeType: 'image/jpeg', buffer });
  await expect(page.getByText('写真を 1 枚追加しました').first()).toBeVisible();
  await expect.poll(async () => (await rows(page)).length).toBe(1);
  return (await rows(page))[0];
}

const timelineItem = async (page: Page, id: string, dayLabel?: string) => {
  await goTab(page, 'timeline');
  await expect(page.getByTestId('timeline')).toBeVisible();
  return page.locator(`[data-item-id="entry:${id}"]`);
};

const openMapAll = async (page: Page) => {
  await goTab(page, 'map');
  await expect(page.getByTestId('map')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('photo-toggle').click();
  await page.getByTestId('photo-day-all').click();
  await page.waitForFunction(() => !!(window as unknown as { __photoMapView?: unknown }).__photoMapView, undefined, { timeout: 30_000 });
};

test('US316 EXIF の撮影時刻と位置を持つ写真は、タイムラインでその時刻に出て、地図でその位置に出る。at は変わらない', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('nav-conv')).toBeVisible();
  const before = Date.now();
  const e = await importFile(page, await makeJpeg(page, { time: '2026:12:02 10:30:15', offset: '-08:00', ...VENETIAN }));
  const after = Date.now();
  expect(e.takenAt).toBe(+new Date(TAKEN_ISO));
  expect(e.takenPos!.lat).toBeCloseTo(VENETIAN.lat, 3);
  expect(e.takenPos!.lng).toBeCloseTo(VENETIAN.lng, 3);
  // `at` stays the file time (about now), never the EXIF time.
  expect(e.at).toBeGreaterThan(before - 60_000);
  expect(e.at).toBeLessThan(after + 60_000);

  const item = await timelineItem(page, e.id);
  await expect(item).toBeVisible();
  await expect(page.getByRole('tab', { selected: true })).toContainText('12/2'); // the day tab the timeline opened on
  await expect(item).toContainText('10:30');
  await shot(page, '316-timeline-exif');

  await openMapAll(page);
  const at = (z: number, lng: number, lat: number) => page.evaluate(([zz, ln, lt]) => {
    const v = (window as unknown as { __photoMapView: { zoomTo: (z: number, lng: number, lat: number) => void } }).__photoMapView;
    v.zoomTo(zz as number, ln as number, lt as number);
  }, [z, lng, lat]);
  const points = () => page.evaluate(() => (window as unknown as { __photoMapView: { rendered: () => { points: number; clusters: number; count: number } } }).__photoMapView.rendered());
  await at(16, VENETIAN.lng, VENETIAN.lat);
  await expect.poll(async () => { const r = await points(); return r.points + r.clusters; }, { timeout: 20_000 }).toBe(1);
  await at(16, VENETIAN.lng + 0.5, VENETIAN.lat + 0.5); // far from the EXIF position: no pin in view
  await expect.poll(async () => { const r = await points(); return r.points + r.clusters; }, { timeout: 20_000 }).toBe(0);
  await shot(page, '316-map-exif');
});

test('US317 EXIF のない写真は今までどおり、at の時刻で出て、時刻や位置の項目は付かない', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('nav-conv')).toBeVisible();
  const e = await importFile(page, await makeJpeg(page));
  expect(e.takenAt).toBeUndefined();
  expect(e.takenPos).toBeUndefined();
  expect(e.takenAt).toBeUndefined();
  expect(Math.abs(e.at - Date.now())).toBeLessThan(5 * 60_000);
  const item = await timelineItem(page, e.id);
  await expect(item).toBeVisible();
  await expect(page.getByRole('tab', { selected: true })).not.toContainText('12/2');
  await openMapAll(page);
  await expect(page.getByText('位置情報つきの写真がありません')).toBeVisible(); // no EXIF position and no fix: no pin, as before
});

test('US318 壊れた EXIF の写真でも取り込みは失敗せず、写真は今までどおり at で入る', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('nav-conv')).toBeVisible();
  const e = await importFile(page, await makeJpeg(page, { time: '2026:12:02 10:30:15', offset: '-08:00', ...VENETIAN, broken: true }));
  expect(e.takenPos).toBeUndefined();
  expect(e.takenAt).toBeUndefined();
  expect(Math.abs(e.at - Date.now())).toBeLessThan(5 * 60_000);
  await expect(page.locator('.entry-photo')).toBeVisible();
});

test('US319 EXIF の位置は、発行した共有 (JSON) と AI 用 Markdown に入らない', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('nav-conv')).toBeVisible();
  const e = await importFile(page, await makeJpeg(page, { time: '2026:12:02 10:30:15', offset: '-08:00', ...VENETIAN }));
  expect(e.takenPos).toBeTruthy(); // the position is stored on the device ...
  await timelineItem(page, e.id);
  await page.getByTestId('tl-share-open').click();
  const sheet = page.getByTestId('tl-share-sheet');
  await expect(sheet).toBeVisible();
  await sheet.getByTestId('tl-share-md').click();
  await sheet.getByTestId('tl-share-publish').click();
  await expect(page.getByTestId('tl-share-new-url')).toBeVisible({ timeout: 30_000 });
  const urlText = (await page.getByTestId('tl-share-new-url').textContent())!;
  const id = urlText.match(/\/share\/#([\w-]+)/)![1];
  const origin = new URL(page.url()).origin;
  // ... and is absent from what was uploaded: the snapshot JSON and the Markdown object.
  // /share-api answers with a short-lived signed S3 URL; the uploaded object is behind it.
  const metaRes = await page.request.get(`${origin}/share-api/${id}`);
  expect(metaRes.ok()).toBeTruthy();
  const signed = await page.request.get((await metaRes.json()).url);
  expect(signed.ok()).toBeTruthy();
  const json = await signed.text();
  const mdRes = await page.request.get(`${origin}/share-api/${id}/md`); // the Markdown is returned as text
  expect(mdRes.ok()).toBeTruthy();
  const md = await mdRes.text();
  expect(md.length).toBeGreaterThan(50);
  expect(json).toContain('data:image/'); // the photo is in the snapshot
  expect(json).toContain(`"start":${+new Date(TAKEN_ISO)}`); // ... at its taken time, with no position
  for (const body of [json, md]) {
    expect(body).not.toContain('takenPos');
    expect(body).not.toContain('takenAt');
    expect(body).not.toMatch(/36\.12/);
    expect(body).not.toMatch(/115\.16/);
    expect(body).not.toMatch(/36\.1\d*,\s*-?115/);
  }
  // clean up the share
  await sheet.getByTestId('tl-share-revoke').first().click();
  await page.getByRole('alertdialog').getByRole('button', { name: '取り消す' }).click();
});
