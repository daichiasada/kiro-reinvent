import { expect, test } from '@playwright/test';
import { goTab, liveTracks, trackMedia } from './helpers';

const html = { status: 200, contentType: 'text/html', body: '<!doctype html><html><body>index</body></html>' };
const askChunk = '**/assets/AskView-*.js';

// Issue #14: a stale lazy chunk (CloudFront answers a removed file with index.html, HTTP 200) used to
// unmount the whole app and leave an empty dark page.

// US153: the first failed chunk load reloads the page once, and the tab then opens.
test('US153 stale chunk reloads once and the tab renders afterwards', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('nav-conv')).toBeVisible();
  await page.evaluate(() => sessionStorage.removeItem('chunk-reload-at'));
  let failed = 0;
  await page.route(askChunk, (route) => (failed++ === 0 ? route.fulfill(html) : route.continue()));
  const reloaded = page.waitForEvent('load');
  await page.getByTestId('nav-more').click();
  await page.getByTestId('nav-ask').click();
  await reloaded;
  expect(failed).toBe(1);
  await expect(page.getByTestId('nav-conv')).toBeVisible();
  await goTab(page, 'ask');
  await expect(page.getByTestId('error-fallback')).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1, name: '質問' })).toBeVisible();
});

// US153b: a chunk that keeps failing shows a visible fallback; the tab bar still works.
test('US153b persistent chunk failure shows a fallback, tabs keep working', async ({ page }) => {
  // Pretend a reload just happened so the one-shot auto reload is spent.
  await page.addInitScript(() => sessionStorage.setItem('chunk-reload-at', String(Date.now())));
  await page.route(askChunk, (route) => route.fulfill(html));
  await page.goto('/');
  await page.getByTestId('nav-more').click();
  await page.getByTestId('nav-ask').click();
  const fb = page.getByTestId('error-fallback');
  await expect(fb).toBeVisible();
  await expect(fb.getByRole('button', { name: '再読み込み' })).toBeVisible();
  // A cached lazy rejection cannot recover in place, so only the reload button is offered.
  await expect(fb.getByRole('button', { name: 'このタブを開き直す' })).toHaveCount(0);
  // Not an empty page: the tab bar is still there and another tab opens.
  await goTab(page, 'conv');
  await expect(page.getByTestId('error-fallback')).toHaveCount(0);
  await expect(page.getByTestId('nav-conv')).toHaveAttribute('aria-current', 'page');
  // The reload button really reloads.
  await goTab(page, 'ask');
  await expect(fb).toBeVisible();
  const reloaded = page.waitForEvent('load');
  await fb.getByRole('button', { name: '再読み込み' }).click();
  await reloaded;
  await expect(page.getByTestId('nav-conv')).toBeVisible();
});

// US153c: the camera stream ending (OS reclaimed it) is re-acquired when the page is visible.
test('US153c camera re-acquires after the stream ends', async ({ page }) => {
  await trackMedia(page);
  await page.goto('/');
  await goTab(page, 'cam');
  await expect.poll(() => liveTracks(page)).toEqual(['video']);
  await page.evaluate(() => {
    const v = document.querySelector('video')!;
    (v.srcObject as MediaStream).getTracks().forEach((t) => { t.stop(); t.dispatchEvent(new Event('ended')); });
  });
  await expect.poll(() => liveTracks(page), { timeout: 15_000 }).toEqual(['video']);
  const state = await page.evaluate(() => {
    const t = (document.querySelector('video')!.srcObject as MediaStream).getVideoTracks()[0];
    return t.readyState;
  });
  expect(state).toBe('live');
  // Leaving the tab still releases the camera.
  await goTab(page, 'conv');
  await expect.poll(() => liveTracks(page)).toEqual([]);
});

// US153d: the reload guard re-opens after the 60s window, and stays shut inside it.
test('US153d a stale chunk reloads again once the window has passed', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('nav-conv')).toBeVisible();
  await page.evaluate(() => sessionStorage.setItem('chunk-reload-at', String(Date.now() - 61_000)));
  let failed = 0;
  await page.route(askChunk, (route) => (failed++ === 0 ? route.fulfill(html) : route.continue()));
  const reloaded = page.waitForEvent('load');
  await page.getByTestId('nav-more').click();
  await page.getByTestId('nav-ask').click();
  await reloaded;
  expect(failed).toBe(1);
});

// A fake getUserMedia that counts calls and can fail or hand out a track that ends at once.
async function fakeCamera(page: import('@playwright/test').Page, mode: 'ends' | 'denied') {
  await page.addInitScript((m) => {
    const w = window as unknown as { __gum: number };
    w.__gum = 0;
    const orig = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (c) => {
      w.__gum++;
      if (m === 'denied') throw new DOMException('denied', 'NotAllowedError');
      const s = await orig(c);
      setTimeout(() => s.getTracks().forEach((t) => { t.stop(); t.dispatchEvent(new Event('ended')); }), 50);
      return s;
    };
  }, mode);
}
const gumCalls = (page: import('@playwright/test').Page) => page.evaluate(() => (window as unknown as { __gum: number }).__gum);

// US153e: a track that ends right after it is acquired is retried a few times with backoff, then stops.
test('US153e camera does not loop when the new track ends at once', async ({ page }) => {
  await fakeCamera(page, 'ends');
  await page.goto('/');
  await goTab(page, 'cam');
  await expect.poll(() => gumCalls(page), { timeout: 20_000 }).toBe(5);
  await page.waitForTimeout(6_000);
  expect(await gumCalls(page)).toBe(5);
  await expect(page.getByText('カメラが繰り返し切断されました')).toBeVisible();
});

// US153f: after a permission denial, returning to the page does not ask again.
test('US153f camera does not re-prompt on visibility change after a denial', async ({ page }) => {
  await fakeCamera(page, 'denied');
  await page.goto('/');
  await goTab(page, 'cam');
  await expect.poll(() => gumCalls(page)).toBe(1);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.waitForTimeout(1_000);
  expect(await gumCalls(page)).toBe(1);
});

// US153g: a stream that died while the page was hidden is re-acquired when the page shows again.
test('US153g camera re-acquires on visibilitychange when the stream is dead', async ({ page }) => {
  await trackMedia(page);
  await page.goto('/');
  await goTab(page, 'cam');
  await expect.poll(() => liveTracks(page)).toEqual(['video']);
  // Stop without firing "ended", as a backgrounded page may see it, then signal visibility.
  await page.evaluate(() => {
    const v = document.querySelector('video')!;
    (v.srcObject as MediaStream).getTracks().forEach((t) => t.stop());
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect.poll(() => liveTracks(page), { timeout: 15_000 }).toEqual(['video']);
});
