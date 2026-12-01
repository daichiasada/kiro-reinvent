import { expect, type Page, test } from '@playwright/test';
import { checkLayout, goTab, shot, trackMedia } from './helpers';

// US142-US144 (Issue #5): カメラのズームと横向き撮影。ピンチそのもの・実機の回転は Playwright では再現できないので、
// ピンチは同じポインターイベントを合成して、横向きは横長の画面サイズにして確かめる。

test.beforeEach(async ({ page }) => {
  await trackMedia(page);
  await page.goto('/');
});

const zoomOf = (page: Page) => page.getByTestId('cam-zoom').getAttribute('data-zoom').then(Number);
const isNative = (page: Page) => page.getByTestId('cam-zoom').getAttribute('data-native');
const videoScale = (page: Page) =>
  page.locator('video.bg-video').evaluate((v) => (v as HTMLVideoElement).style.transform);

/** Two touch pointers moving apart (or together) on `selector`, the same events a real pinch produces. */
async function pinch(page: Page, selector: string, from: number, to: number) {
  await page.locator(selector).evaluate(
    (el, [a, b]) => {
      const r = el.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const fire = (type: string, id: number, x: number) =>
        el.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: 'touch', clientX: x, clientY: cy, bubbles: true, isPrimary: id === 1 }));
      fire('pointerdown', 1, cx - a / 2);
      fire('pointerdown', 2, cx + a / 2);
      for (let i = 1; i <= 5; i++) {
        const d = a + ((b - a) * i) / 5;
        fire('pointermove', 1, cx - d / 2);
        fire('pointermove', 2, cx + d / 2);
      }
      fire('pointerup', 1, cx - b / 2);
      fire('pointerup', 2, cx + b / 2);
    },
    [from, to],
  );
}

test('US142 カメラ画面で、ボタン・スライダー・ピンチでズームでき、撮った写真もズームした範囲になる', async ({ page }) => {
  await goTab(page, 'cam');
  await expect(page.getByTestId('cam-zoom')).toBeVisible();
  await expect.poll(() => page.evaluate(() => (document.querySelector('video.bg-video') as HTMLVideoElement)?.videoWidth)).toBeGreaterThan(0);
  expect(await zoomOf(page)).toBe(1);
  await expect(page.getByTestId('cam-zoom-out')).toBeDisabled();
  const native = (await isNative(page)) === '1';
  console.log('hardware zoom available in this browser:', native);

  await page.getByTestId('cam-zoom-in').click();
  await page.getByTestId('cam-zoom-in').click();
  expect(await zoomOf(page)).toBeGreaterThan(1.5);
  if (!native) expect(await videoScale(page)).toMatch(/^scale\(/);

  // Slider (keyboard): the thumb is a real slider.
  const slider = page.getByRole('slider', { name: 'ズーム' });
  await slider.focus();
  const before = await zoomOf(page);
  await page.keyboard.press('ArrowRight');
  expect(await zoomOf(page)).toBeGreaterThan(before);
  await shot(page, '12-camera-zoom');

  // Pinch out, then in.
  const z0 = await zoomOf(page);
  await pinch(page, '.stage', 100, 250);
  const z1 = await zoomOf(page);
  expect(z1).toBeGreaterThan(z0);
  await pinch(page, '.stage', 250, 100);
  expect(await zoomOf(page)).toBeLessThan(z1);

  // Back to 1x: no transform left on the video.
  await page.getByTestId('cam-zoom-out').click();
  for (let i = 0; i < 12 && (await zoomOf(page)) > 1; i++) await page.getByTestId('cam-zoom-out').click({ trial: false }).catch(() => undefined);
  expect(await zoomOf(page)).toBe(1);
  if (!native) expect(await videoScale(page)).toBe('');
  await checkLayout(page, 'camera-zoom');

  // The shutter keeps the visible (zoomed) area: with digital zoom the saved frame is the center crop, same aspect ratio.
  const dims = async () => {
    await page.getByRole('button', { name: 'シャッター' }).click();
    const img = page.locator('img.bg-video');
    await expect(img).toBeVisible();
    const d = await img.evaluate(async (i: HTMLImageElement) => { await i.decode(); return [i.naturalWidth, i.naturalHeight]; });
    await page.getByTestId('cam-resume').click();
    return d;
  };
  const full = await dims();
  await pinch(page, '.stage', 100, 300); // about 3x
  const zoomed = await dims();
  const ratio = (d: number[]) => d[0] / d[1];
  expect(Math.abs(ratio(zoomed) - ratio(full))).toBeLessThan(0.02);
  if (!native) expect(zoomed[0]).toBeLessThan(full[0] * 0.8); // fewer pixels = a crop of the center
  console.log('frame at 1x', full, 'frame zoomed', zoomed, 'zoom', await zoomOf(page));
});

test('US142b ズーム中も、ライブの翻訳ラベルは見えている範囲に合う', async ({ page }) => {
  await goTab(page, 'cam');
  await expect(page.locator('.ar-label').first()).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('cam-zoom-in').click();
  await page.getByTestId('cam-zoom-in').click();
  await page.getByRole('button', { name: 'シャッター' }).click();
  await expect(page.locator('img.bg-video')).toBeVisible();
  const stage = await page.locator('.stage').boundingBox();
  await expect(page.locator('.ar-label').first()).toBeVisible({ timeout: 25_000 });
  for (const b of await page.locator('.ar-label').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().toJSON()))) {
    expect.soft(b.left >= stage!.x - 1 && b.top >= stage!.y - 1 && b.bottom <= stage!.y + stage!.height + 1, 'label inside stage').toBe(true);
  }
  await shot(page, '13-camera-zoom-frozen');
});

test('US143 横向きにしても、カメラ画面が使え、撮影できる', async ({ page }) => {
  await page.setViewportSize({ width: 915, height: 412 }); // Pixel 7 held sideways
  await goTab(page, 'cam');
  await expect.poll(() => page.evaluate(() => (document.querySelector('video.bg-video') as HTMLVideoElement)?.videoWidth)).toBeGreaterThan(0);
  const stage = (await page.locator('.stage').boundingBox())!;
  const footer = (await page.locator('.camera-footer').boundingBox())!;
  // Controls sit beside the picture, so the picture keeps most of the height.
  expect(footer.x).toBeGreaterThanOrEqual(stage.x + stage.width - 1);
  expect(stage.height).toBeGreaterThan(300);
  expect(footer.x + footer.width).toBeLessThanOrEqual(915 + 1);
  for (const id of ['cam-shutter', 'cam-explain']) {
    const b = (await page.getByTestId(id).boundingBox())!;
    expect(b.x).toBeGreaterThanOrEqual(0);
    expect(b.x + b.width).toBeLessThanOrEqual(915 + 1);
    expect(b.y + b.height).toBeLessThanOrEqual(412 + 1);
  }
  const zb = (await page.getByTestId('cam-zoom').boundingBox())!;
  expect(zb.x).toBeGreaterThanOrEqual(stage.x);
  expect(zb.x + zb.width).toBeLessThanOrEqual(stage.x + stage.width + 1);
  await expect(page.getByTestId('nav-cam')).toBeVisible();
  await shot(page, '14-camera-landscape');
  await checkLayout(page, 'camera-landscape');

  await page.getByRole('button', { name: 'シャッター' }).click();
  await expect(page.locator('img.bg-video')).toBeVisible();
  const [w, h] = await page.locator('img.bg-video').evaluate(async (i: HTMLImageElement) => { await i.decode(); return [i.naturalWidth, i.naturalHeight]; });
  expect(w).toBeGreaterThan(h); // a landscape frame stays landscape (not squeezed to a portrait crop)
  await expect(page.locator('.ar-label').first()).toBeVisible({ timeout: 25_000 });
  await shot(page, '15-camera-landscape-frozen');

  // Back to portrait: the footer is under the picture again.
  await page.setViewportSize({ width: 412, height: 915 });
  const f2 = (await page.locator('.camera-footer').boundingBox())!;
  const s2 = (await page.locator('.stage').boundingBox())!;
  expect(f2.y).toBeGreaterThanOrEqual(s2.y + s2.height - 1);
});

test('US144 字幕タブの AR カメラでもズームでき、AR をオフにするとズームは消える', async ({ page }) => {
  await goTab(page, 'subs');
  await expect(page.getByTestId('cap-ar')).toBeVisible();
  await expect(page.getByTestId('cam-zoom')).toBeVisible();
  await expect.poll(() => page.evaluate(() => (document.querySelector('video.bg-video') as HTMLVideoElement)?.videoWidth)).toBeGreaterThan(0);
  await page.getByTestId('cam-zoom-in').click();
  await page.getByTestId('cam-zoom-in').click();
  expect(await zoomOf(page)).toBeGreaterThan(1.5);
  await pinch(page, '.captions', 100, 220);
  await shot(page, '16-captions-zoom');
  await checkLayout(page, 'captions-zoom');
  await page.getByTestId('cap-ar').click();
  await expect(page.getByTestId('cam-zoom')).toHaveCount(0);

  // Landscape: the zoom control stays on screen, beside the toolbar buttons.
  await page.setViewportSize({ width: 915, height: 412 });
  await page.getByTestId('cap-ar').click();
  await expect(page.getByTestId('cam-zoom')).toBeVisible();
  const z = (await page.getByTestId('cam-zoom').boundingBox())!;
  const copy = (await page.getByTestId('cap-copy').boundingBox())!;
  expect(z.x).toBeGreaterThanOrEqual(copy.x + copy.width - 1); // beside the toolbar buttons, not over them
  expect(z.x + z.width).toBeLessThanOrEqual(915 + 1);
  await shot(page, '17-captions-landscape');
});
