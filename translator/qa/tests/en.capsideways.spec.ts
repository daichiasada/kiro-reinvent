import { expect, test } from '@playwright/test';
import { goTab, liveTracks, shotDir, storeCount, trackMedia } from './helpers';

// Issue #18: 字幕の横向き表示ボタン、日本語を英語より 3 割大きく。
test('US165 captions: sideways button rotates the subtitles and ja is 30% larger than en', async ({ page }) => {
  await trackMedia(page);
  await page.goto('/');
  await goTab(page, 'subs');
  await page.getByTestId('cap-toggle').click();
  await expect(page.locator('.sub-line .ja').first()).toBeVisible({ timeout: 30_000 });

  const px = (sel: string) => page.locator(sel).first().evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  for (let i = 0; i < 4; i++) {
    expect((await px('.sub-line .ja')) / (await px('.sub-line .en'))).toBeCloseTo(1.3, 2);
    await page.getByTestId('cap-larger').click();
  }
  for (let i = 0; i < 8; i++) await page.getByTestId('cap-smaller').click();
  expect((await px('.sub-line .ja')) / (await px('.sub-line .en'))).toBeCloseTo(1.3, 2);

  const vp = page.viewportSize()!;
  const root = page.getByTestId('cap-root');
  const rotate = page.getByTestId('cap-rotate');
  await expect(root).not.toHaveClass(/sideways/);
  const before = await page.locator('.subs').boundingBox();
  expect(before!.width).toBeGreaterThan(before!.height * 0.5);
  await rotate.click();
  await expect(root).toHaveClass(/sideways/);
  const box = (await page.locator('.subs').boundingBox())!;
  // Rotated 90deg: it now fills the screen's height and sits inside the screen.
  expect(box.height).toBeGreaterThan(vp.height * 0.8);
  expect(box.x).toBeGreaterThanOrEqual(-1);
  expect(box.x + box.width).toBeLessThanOrEqual(vp.width + 1);
  await expect(page.locator('.subs .sub-line').first()).toBeVisible();
  // Toolbar and footer stay usable.
  await expect(page.getByTestId('cap-toggle')).toBeVisible();
  await rotate.click();
  await expect(root).not.toHaveClass(/sideways/);
});

// Issue #18 follow-up: 字幕の向きが端末の向きに連動し、ボタンは手動の上書きとして使える。
// Playwright は viewport の縦横で (orientation: landscape) を切り替える。実機のセンサーは再現できない。
test('US165b captions: sideways follows the device orientation, the button still overrides', async ({ page }) => {
  await trackMedia(page);
  await page.goto('/');
  await goTab(page, 'subs');
  await page.getByTestId('cap-toggle').click();
  await expect(page.locator('.sub-line .ja').first()).toBeVisible({ timeout: 30_000 });
  const root = page.getByTestId('cap-root');
  const rotate = page.getByTestId('cap-rotate');
  await expect(root).not.toHaveClass(/sideways/);

  // (a) Turn the phone landscape: sideways turns on without tapping the button.
  await page.setViewportSize({ width: 915, height: 412 });
  await expect(root).toHaveClass(/sideways/);
  await expect(rotate).toHaveAttribute('aria-pressed', 'true');
  // Back to portrait: it turns off again.
  await page.setViewportSize({ width: 412, height: 915 });
  await expect(root).not.toHaveClass(/sideways/);

  // (b) Held portrait, tapping the button turns it on and it is not reverted while the phone does not move.
  await rotate.click();
  await expect(root).toHaveClass(/sideways/);
  await page.waitForTimeout(1500);
  await expect(root).toHaveClass(/sideways/);
  // A real rotation to landscape and back resumes following the device.
  await page.setViewportSize({ width: 915, height: 412 });
  await expect(root).toHaveClass(/sideways/);
  await page.setViewportSize({ width: 412, height: 915 });
  await expect(root).not.toHaveClass(/sideways/);

  // Landscape, the user turns it off with the button: it stays off until the next rotation.
  await page.setViewportSize({ width: 915, height: 412 });
  await expect(root).toHaveClass(/sideways/);
  await rotate.click();
  await expect(root).not.toHaveClass(/sideways/);
  await page.waitForTimeout(1500);
  await expect(root).not.toHaveClass(/sideways/);
});

// Issue #23: 集中表示。カメラと字幕に加え、字幕の開始/停止とカメラのオン/オフだけを残す。画面タップでは終了しない。
for (const vp of [{ width: 412, height: 915 }, { width: 360, height: 780 }, { width: 915, height: 412 }]) {
  test(`US166 captions: focus mode keeps start/stop and camera controls, only the exit button and Esc leave (${vp.width}x${vp.height})`, async ({ page }) => {
    await page.setViewportSize(vp);
    await trackMedia(page);
    await page.goto('/');
    await goTab(page, 'subs');
    await page.getByTestId('cap-toggle').click();
    await expect(page.locator('.sub-line .ja').first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('cap-toggle')).toHaveAttribute('aria-pressed', 'true');
    const lines = () => page.locator('.sub-line').count();
    const before = await lines();

    // Issue #27: a landscape viewport turns sideways on by itself in the normal screen, but focus mode must still give the right-hand column (no tap needed).
    const landscape = vp.width > vp.height;
    const normalJa = await page.locator('.sub-line .ja').first().evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    await page.getByTestId('cap-focus').click();
    // Hidden: mode switch, the rest of the toolbar, photo/clear, bottom tab bar.
    for (const loc of [page.getByTestId('cap-mode-subs'), page.getByTestId('cap-smaller'), page.getByTestId('cap-rotate'), page.getByTestId('cap-clear'), page.getByTestId('cap-photo-count'), page.getByTestId('nav-more')]) {
      await expect(loc).toBeHidden();
    }
    // Kept: camera, subtitles, start/stop, camera toggle, exit. Each is at least 40px and none covers the subtitles.
    await expect(page.locator('video.bg-video')).toBeVisible();
    await expect(page.locator('.sub-line .ja').first()).toBeVisible();
    // Issue #25: subtitles are a column on the right (YouTube live-chat style), smaller than in normal mode.
    const subs = (await page.locator('.subs').boundingBox())!;
    const frac = vp.height > vp.width ? [0.36, 0.46] : [0.30, 0.40];
    expect(subs.width / vp.width, 'column width').toBeGreaterThan(frac[0]);
    expect(subs.width / vp.width, 'column width').toBeLessThan(frac[1]);
    expect(Math.abs(subs.x + subs.width - vp.width), 'column hugs the right edge').toBeLessThanOrEqual(1);
    expect(subs.height, 'column is full height').toBeGreaterThan(vp.height * 0.9);
    expect(await page.locator('.subs').evaluate((el) => getComputedStyle(el).backgroundColor), 'semi-transparent').toMatch(/\/ 0\.\d+\)|rgba/);
    const colJa = await page.locator('.sub-line .ja').first().evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    const colEn = await page.locator('.sub-line .en').first().evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    expect(colJa).toBeLessThan(normalJa);
    // Issue #18: ja is 30% larger than en; Issue #27: 10% larger in the landscape column.
    expect(colJa / colEn).toBeCloseTo(landscape ? 1.1 : 1.3, 2);
    expect(colEn).toBeGreaterThanOrEqual(10);
    expect(await page.getByTestId('cap-root').getAttribute('class')).not.toContain('sideways');
    expect(await page.locator('.subs').evaluate((el) => getComputedStyle(el).transform), 'column is not rotated').toBe('none');
    // Reads top to bottom: later lines are lower on the screen.
    const ys = await page.locator('.sub-line').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().top));
    for (let i = 1; i < ys.length; i++) expect(ys[i]).toBeGreaterThan(ys[i - 1]);
    // Every subtitle line stays inside the column; the newest line is the bottom one and in view.
    for (const l of await page.locator('.sub-line').all()) {
      const b = (await l.boundingBox())!;
      expect(b.x).toBeGreaterThanOrEqual(subs.x - 1);
      expect(b.x + b.width).toBeLessThanOrEqual(subs.x + subs.width + 1);
    }
    const lastBox = (await page.locator('.sub-line').last().boundingBox())!;
    expect(lastBox.y + lastBox.height).toBeLessThanOrEqual(subs.y + subs.height + 1);
    for (const id of ['cap-toggle', 'cap-ar', 'cap-focus-exit', 'cap-photo']) {
      const loc = page.getByTestId(id);
      await expect(loc).toBeVisible();
      const b = (await loc.boundingBox())!;
      expect(b.width, id).toBeGreaterThanOrEqual(40);
      expect(b.height, id).toBeGreaterThanOrEqual(40);
      expect(b.x, id).toBeGreaterThanOrEqual(0);
      expect(b.x + b.width, id).toBeLessThanOrEqual(vp.width + 1);
      expect(b.y + b.height, id).toBeLessThanOrEqual(vp.height + 1);
      // Only the exit button lives over the column (in its top margin); everything else is left of it.
      if (id !== 'cap-focus-exit') expect(b.x + b.width, `${id} overlaps the column`).toBeLessThanOrEqual(subs.x + 1);
    }
    const exitB = (await page.getByTestId('cap-focus-exit').boundingBox())!;
    expect(lastBox.y, 'exit button is not on top of subtitle text').toBeGreaterThanOrEqual(exitB.y + exitB.height - 1);
    for (const l of await page.locator('.sub-line').all()) {
      const b = (await l.boundingBox())!;
      if (b.y + b.height > exitB.y && b.y < exitB.y + exitB.height) throw new Error('a subtitle line is under the exit button');
    }
    await page.screenshot({ path: `${shotDir}/focus-${vp.width}x${vp.height}.png` });
    expect(await liveTracks(page)).toContain('audio');
    await expect.poll(lines, { timeout: 30_000 }).toBeGreaterThanOrEqual(before);

    // Tapping the screen does not leave focus mode.
    await page.locator('.sub-line').first().click();
    await page.locator('video.bg-video').click({ position: { x: 20, y: 200 }, force: true });
    await expect(page.getByTestId('cap-focus-exit')).toBeVisible();

    // Issue #23 (follow-up) and #25: the photo button stays in focus mode. It saves the photo at once (no review screen),
    // a toast confirms it with a トリミング button (the thumbnail and count badge stay hidden), and the mic and focus mode are untouched.
    const photoCount = async () => Math.max(0, await storeCount(page, 'entries'));
    const photosBefore = await photoCount();
    const micBox = (await page.getByTestId('cap-toggle').boundingBox())!;
    const photoBox = (await page.getByTestId('cap-photo').boundingBox())!;
    expect(Math.abs(photoBox.y + photoBox.height / 2 - (micBox.y + micBox.height / 2))).toBeLessThan(20);
    expect(photoBox.x + photoBox.width <= micBox.x || micBox.x + micBox.width <= photoBox.x).toBe(true);
    await page.getByTestId('cap-photo').click();
    await expect(page.getByTestId('cap-review')).toHaveCount(0);
    await expect(page.getByTestId('cap-toast')).toContainText('写真を保存しました');
    const toastB = (await page.getByTestId('cap-toast').boundingBox())!;
    expect(toastB.x + toastB.width, 'toast stays left of the column').toBeLessThanOrEqual(subs.x + 1);
    const cropB = (await page.getByTestId('cap-toast-crop').boundingBox())!;
    expect(cropB.height).toBeGreaterThanOrEqual(40);
    await page.screenshot({ path: `${shotDir}/focus-toast-${vp.width}x${vp.height}.png` });
    // トリミング from the toast opens the crop screen on this photo; its buttons are usable and uncovered, and cancelling changes nothing.
    await page.getByTestId('cap-toast-crop').click();
    await expect(page.getByTestId('cap-review')).toBeVisible();
    for (const id of ['cap-review-save', 'cap-review-cancel']) {
      const loc = page.getByTestId(id);
      await expect(loc, id).toBeVisible();
      const b = (await loc.boundingBox())!;
      expect(b.width, id).toBeGreaterThanOrEqual(40);
      expect(b.height, id).toBeGreaterThanOrEqual(40);
      expect(b.x, id).toBeGreaterThanOrEqual(0);
      expect(b.x + b.width, id).toBeLessThanOrEqual(vp.width + 1);
      expect(b.y, id).toBeGreaterThanOrEqual(0);
      expect(b.y + b.height, id).toBeLessThanOrEqual(vp.height + 1);
      expect(await loc.evaluate((el) => { const r = el.getBoundingClientRect(); const t = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return !!t && el.contains(t); }), `${id} covered`).toBe(true);
    }
    await page.screenshot({ path: `${shotDir}/focus-review-${vp.width}x${vp.height}.png` });
    await page.getByTestId('cap-review-cancel').click();
    await expect(page.getByTestId('cap-review')).toHaveCount(0);
    await expect.poll(photoCount).toBe(photosBefore + 1);
    await expect(page.getByTestId('cap-photo-thumb')).toBeHidden();
    await expect(page.getByTestId('cap-focus-exit')).toBeVisible();
    await expect(page.getByTestId('cap-toggle')).toHaveAttribute('aria-pressed', 'true');
    expect(await liveTracks(page)).toContain('audio');
    await expect(page.getByTestId('cap-toast')).toHaveCount(0, { timeout: 6000 });

    // Stop and restart captions from focus mode; the mic track follows.
    await page.getByTestId('cap-toggle').click();
    await expect(page.getByTestId('cap-toggle')).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(() => liveTracks(page).then((k) => k.includes('audio'))).toBe(false);
    await page.getByTestId('cap-toggle').click();
    await expect(page.getByTestId('cap-toggle')).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => liveTracks(page).then((k) => k.includes('audio'))).toBe(true);

    // Camera on/off from focus mode; the video track follows.
    const ar = page.getByTestId('cap-ar');
    const camOn = (await ar.getAttribute('aria-pressed')) === 'true';
    await ar.click();
    await expect(ar).toHaveAttribute('aria-pressed', String(!camOn));
    await expect.poll(() => liveTracks(page).then((k) => k.includes('video'))).toBe(!camOn);
    await ar.click();
    await expect(ar).toHaveAttribute('aria-pressed', String(camOn));
    await expect.poll(() => liveTracks(page).then((k) => k.includes('video'))).toBe(camOn);
    await expect(page.getByTestId('cap-focus-exit')).toBeVisible();

    // The exit button and Esc leave; the mic keeps running.
    await page.getByTestId('cap-focus-exit').click();
    await expect(page.getByTestId('cap-photo')).toBeVisible();
    await expect(page.getByTestId('nav-more')).toBeVisible();
    await expect(page.getByTestId('cap-toggle')).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('cap-focus').click();
    await expect(page.getByTestId('cap-clear')).toBeHidden();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('cap-photo')).toBeVisible();

    await page.getByTestId('cap-toggle').click();
    await expect(page.getByTestId('cap-toggle')).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(() => liveTracks(page).then((k) => k.includes('audio'))).toBe(false);
  });
}

// Issue #25: 横向き表示 (.sideways) と集中表示の組み合わせは、従来どおり字幕を 90 度回した全画面表示のままにする (右側の欄にはしない)。
for (const vp of [{ width: 412, height: 915 }, { width: 915, height: 412 }]) {
  test(`US178 captions: focus + sideways keeps the rotated full-screen subtitles, controls stay usable (${vp.width}x${vp.height})`, async ({ page }) => {
    await page.setViewportSize(vp);
    await trackMedia(page);
    await page.goto('/');
    await goTab(page, 'subs');
    await page.getByTestId('cap-toggle').click();
    await expect(page.locator('.sub-line .ja').first()).toBeVisible({ timeout: 30_000 });
    const root = page.getByTestId('cap-root');
    // Issue #27: in landscape the automatic sideways must not rotate focus mode; only a manual tap does (off, then on again).
    if (vp.width > vp.height) {
      await expect(root).toHaveClass(/sideways/);
      await page.getByTestId('cap-rotate').click();
      await expect(root).not.toHaveClass(/sideways/);
    }
    if (!(((await root.getAttribute('class')) ?? '').includes('sideways'))) await page.getByTestId('cap-rotate').click();
    await expect(root).toHaveClass(/sideways/);
    await page.getByTestId('cap-focus').click();
    await expect(root).toHaveClass(/focus/);
    const box = (await page.locator('.subs').boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(-1);
    expect(box.x + box.width).toBeLessThanOrEqual(vp.width + 1);
    expect(box.height).toBeGreaterThan(vp.height * 0.8);
    // The rotated layout spans the screen; the portrait focus column (US166) is 36-46% wide, so a column here would fail.
    expect(box.width, 'sideways subtitles are nearly full width, not the right-hand column').toBeGreaterThan(vp.width * 0.8);
    await expect(page.locator('.subs .sub-line').first()).toBeVisible();
    for (const id of ['cap-toggle', 'cap-ar', 'cap-focus-exit', 'cap-photo']) {
      const loc = page.getByTestId(id);
      await expect(loc).toBeVisible();
      const b = (await loc.boundingBox())!;
      expect(b.width, id).toBeGreaterThanOrEqual(40);
      expect(b.height, id).toBeGreaterThanOrEqual(40);
      expect(b.x + b.width, id).toBeLessThanOrEqual(vp.width + 1);
      expect(b.y + b.height, id).toBeLessThanOrEqual(vp.height + 1);
    }
    await page.screenshot({ path: `${shotDir}/focus-sideways-${vp.width}x${vp.height}.png` });
    await page.getByTestId('cap-focus-exit').click();
    await expect(root).not.toHaveClass(/focus/);
  });
}

// Issue #27: 横向き (OS) の集中表示は、自動では字幕を回さず右端の欄 (上から下) に出す。手動の「画面の向き」だけが回した表示にする。
for (const vp of [{ width: 915, height: 412 }, { width: 740, height: 360 }]) {
  test(`US185 captions: landscape focus mode shows an unrotated right-edge column, manual rotate overrides (${vp.width}x${vp.height})`, async ({ page }) => {
    await page.setViewportSize(vp);
    await trackMedia(page);
    await page.goto('/');
    await goTab(page, 'subs');
    await page.getByTestId('cap-toggle').click();
    await expect(page.locator('.sub-line .ja').first()).toBeVisible({ timeout: 30_000 });
    const root = page.getByTestId('cap-root');
    // Normal screen (Issue #18, unchanged): landscape rotates the subtitles by itself.
    await expect(root).toHaveClass(/sideways/);
    await page.getByTestId('cap-focus').click();
    await expect(root).toHaveClass(/focus/);
    await expect(root).not.toHaveClass(/sideways/);
    const subs = (await page.locator('.subs').boundingBox())!;
    expect(subs.width / vp.width).toBeGreaterThan(0.3);
    expect(subs.width / vp.width).toBeLessThan(0.4);
    expect(Math.abs(subs.x + subs.width - vp.width)).toBeLessThanOrEqual(1);
    expect(subs.height).toBeGreaterThan(vp.height * 0.9);
    expect(await page.locator('.subs').evaluate((el) => getComputedStyle(el).transform)).toBe('none');
    const ja = await page.locator('.sub-line .ja').first().evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    const en = await page.locator('.sub-line .en').first().evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    expect(ja / en).toBeCloseTo(1.1, 2);
    expect(en).toBeGreaterThanOrEqual(10);
    for (const id of ['cap-toggle', 'cap-ar', 'cap-photo']) {
      const loc = page.getByTestId(id);
      await expect(loc, id).toBeVisible();
      const b = (await loc.boundingBox())!;
      expect(b.width, id).toBeGreaterThanOrEqual(40);
      expect(b.height, id).toBeGreaterThanOrEqual(40);
      expect(b.y + b.height, id).toBeLessThanOrEqual(vp.height + 1);
      expect(b.x + b.width, `${id} overlaps the column`).toBeLessThanOrEqual(subs.x + 1);
    }
    await page.getByTestId('cap-photo').click();
    await expect(page.getByTestId('cap-toast')).toContainText('写真を保存しました');
    const t = (await page.getByTestId('cap-toast').boundingBox())!;
    expect(t.x + t.width).toBeLessThanOrEqual(subs.x + 1);
    expect(t.y).toBeGreaterThanOrEqual(0);
    for (const id of ['cap-toast-crop', 'cap-toast-restore']) {
      const l = page.getByTestId(id);
      if (await l.count()) { const b = (await l.boundingBox())!; expect(b.x + b.width).toBeLessThanOrEqual(subs.x + 1); expect(b.y + b.height).toBeLessThanOrEqual(vp.height + 1); }
    }
    await page.screenshot({ path: `${shotDir}/focus-landscape-column-${vp.width}x${vp.height}.png` });
    await page.getByTestId('cap-focus-exit').click();
    await expect(root).toHaveClass(/sideways/);
    // A manual tap (off, on) before focus mode keeps the rotated layout in focus mode.
    await page.getByTestId('cap-rotate').click();
    await page.getByTestId('cap-rotate').click();
    await page.getByTestId('cap-focus').click();
    await expect(root).toHaveClass(/sideways/);
    expect((await page.locator('.subs').boundingBox())!.width).toBeGreaterThan(vp.width * 0.8);
    await page.getByTestId('cap-focus-exit').click();
    // Turning the phone back to portrait and landscape again drops the manual override.
    await page.setViewportSize({ width: vp.height, height: vp.width });
    await page.setViewportSize(vp);
    await page.getByTestId('cap-focus').click();
    await expect(root).not.toHaveClass(/sideways/);
    await page.getByTestId('cap-focus-exit').click();
    await page.getByTestId('cap-toggle').click();
  });
}
