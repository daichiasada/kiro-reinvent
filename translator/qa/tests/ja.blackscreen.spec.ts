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
  await expect(fb.getByRole('button', { name: 'このタブを開き直す' })).toBeVisible();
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
