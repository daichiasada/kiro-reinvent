import { expect, type Page, test } from '@playwright/test';
import { hold, liveTracks, trackMedia } from './helpers';

// Issue #21: 「自分が話す」 is push-to-talk. Japanese is listened to (and translated to English) only while the button is held.
// Pointer input here is emulated with the real mouse (Pixel 7 profile); real touch and the Android/iOS long-press menu are not covered.
test.beforeEach(async ({ page }) => {
  await trackMedia(page);
  await page.goto('/');
  await expect(page.getByTestId('conv-btn-me')).toContainText('自分が話す');
});

const me = (page: Page) => page.getByTestId('conv-btn-me');
const own = (page: Page) => page.getByTestId('conv-timeline').locator('.bubble.own');
const pressed = (page: Page) => me(page).getAttribute('aria-pressed');
const stopped = async (page: Page) => {
  await expect(me(page)).toHaveAttribute('aria-pressed', 'false', { timeout: 10_000 });
  await expect.poll(() => liveTracks(page), { timeout: 10_000 }).toEqual([]);
};

test('US21a the label says hold, the hint is shown and the tap target is at least 40px', async ({ page }) => {
  await expect(me(page)).toContainText('長押し');
  await expect(page.getByTestId('conv-timeline')).toContainText('押している間だけ');
  const box = (await me(page).boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(40);
  expect(box.width).toBeGreaterThanOrEqual(40);
});

test('US21b holding listens, shows Japanese with English while held, and release stops and frees the mic', async ({ page }) => {
  const release = await hold(page);
  await expect(me(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(me(page)).toContainText(/聞き取り中/, { timeout: 15_000 });
  await expect(own(page).first().locator('.sub')).toContainText(/基調講演|会場/, { timeout: 30_000 });
  await expect(own(page).first().locator('.main')).toContainText(/keynote|venue|where/i);
  // Still on while the finger is down, no matter how long.
  await page.waitForTimeout(2000);
  expect(await pressed(page)).toBe('true');
  await release();
  await stopped(page);
});

test('US21c the last words are not cut off: a final transcript and translation arrive after release', async ({ page }) => {
  const release = await hold(page);
  // Release as soon as the first partial text is on screen, i.e. in the middle of the sentence.
  await expect(own(page).first()).toBeVisible({ timeout: 30_000 });
  await release();
  const line = own(page).first();
  await expect(line).not.toHaveClass(/partial/, { timeout: 30_000 });
  await expect(line.locator('.sub')).toContainText(/[ぁ-んァ-ン一-龥]/);
  await expect(line.locator('.main')).toContainText(/[A-Za-z]{3}/);
  await stopped(page);
});

test('US21d a quick tap leaves no session or microphone running, also when released while connecting', async ({ page }) => {
  await (await hold(page))(); // down + up immediately: released while 'connecting'
  await stopped(page);
  expect(await own(page).count()).toBe(0);
  const release = await hold(page);
  await page.waitForTimeout(150);
  await release();
  await stopped(page);
  // Pressing again afterwards still works.
  const again = await hold(page);
  await expect(me(page)).toContainText(/聞き取り中/, { timeout: 15_000 });
  await again();
  await stopped(page);
});

test('US21e sliding the pointer off the button while held keeps listening; releasing elsewhere stops', async ({ page }) => {
  const release = await hold(page);
  await expect(me(page)).toContainText(/聞き取り中/, { timeout: 15_000 });
  const box = (await me(page).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y - 150, { steps: 8 });
  await page.waitForTimeout(1500);
  expect(await pressed(page)).toBe('true');
  await release();
  await stopped(page);
});

test('US21f keyboard: holding Space listens (key repeat does not toggle), releasing stops; Enter works too', async ({ page }) => {
  await me(page).focus();
  for (const key of ['Space', 'Enter']) {
    await page.keyboard.down(key);
    await expect(me(page)).toHaveAttribute('aria-pressed', 'true');
    await expect(me(page)).toContainText(/聞き取り中/, { timeout: 15_000 });
    await page.keyboard.down(key); // auto-repeat
    await page.keyboard.down(key);
    await page.waitForTimeout(500);
    expect(await pressed(page)).toBe('true');
    await page.keyboard.up(key);
    await stopped(page);
  }
});

test('US21g long-press menu is suppressed, and hiding the page while held stops listening at once', async ({ page }) => {
  const prevented = await me(page).evaluate((el) => {
    const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    el.dispatchEvent(e);
    return e.defaultPrevented;
  });
  expect(prevented).toBe(true);
  const style = await me(page).evaluate((el) => ({ ua: getComputedStyle(el).userSelect, ta: getComputedStyle(el).touchAction }));
  expect(style).toEqual({ ua: 'none', ta: 'none' });

  const release = await hold(page);
  await expect(me(page)).toContainText(/聞き取り中/, { timeout: 15_000 });
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await stopped(page);
  await release();
});

test('US21h pressing 自分が話す while 会話する is on switches to Japanese, and release leaves nothing running', async ({ page }) => {
  await page.getByTestId('conv-btn-auto').click();
  await expect(page.getByTestId('conv-btn-auto')).toHaveAttribute('aria-pressed', 'true');
  const release = await hold(page);
  await expect(me(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('conv-btn-auto')).toHaveAttribute('aria-pressed', 'false');
  await release();
  await stopped(page);
  await expect(page.getByTestId('conv-btn-auto')).toHaveAttribute('aria-pressed', 'false');
});
