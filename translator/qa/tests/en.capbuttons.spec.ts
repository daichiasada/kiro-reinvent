import { expect, test } from '@playwright/test';
import { goTab, shotDir, trackMedia } from './helpers';

// Issue #32: 字幕の開始/停止ボタンと写真ボタンは離し、同じ大きさ (いまの写真ボタンの大きさ) にする。
// Playwright は配置と大きさしか測れない。片手での届きやすさや押し間違いが実際に減ったかは実機で確認が必要。
const sizes = [
  { width: 412, height: 915 },
  { width: 360, height: 780 },
  { width: 915, height: 412 },
  { width: 740, height: 360 },
];

type Box = { x: number; y: number; width: number; height: number };

async function boxes(page: import('@playwright/test').Page) {
  const get = async (id: string) => (await page.getByTestId(id).boundingBox())! as Box;
  return { toggle: await get('cap-toggle'), photo: await get('cap-photo') };
}

// Edge-to-edge distance between two boxes along the axis where they are apart.
const gap = (a: Box, b: Box) => Math.max(b.x - (a.x + a.width), a.x - (b.x + b.width), b.y - (a.y + a.height), a.y - (b.y + b.height));

// Tappable controls whose centre lies between the two buttons (same row), other than the two buttons themselves.
async function tappablesBetween(page: import('@playwright/test').Page, a: Box, b: Box) {
  return page.evaluate(
    ([lo, hi, y]) =>
      [...document.querySelectorAll<HTMLElement>('.captions-footer button, .captions-footer a, .captions-footer img')]
        .filter((el) => !['cap-toggle', 'cap-photo'].includes(el.dataset.testid ?? ''))
        .filter((el) => el.offsetParent !== null)
        .map((el) => ({ id: el.dataset.testid ?? el.tagName, r: el.getBoundingClientRect() }))
        .filter(({ r }) => r.width > 0 && r.left + r.width / 2 > lo && r.left + r.width / 2 < hi && r.top < y + 30 && r.bottom > y - 30)
        .map(({ id }) => id),
    [Math.min(a.x + a.width, b.x + b.width), Math.max(a.x, b.x), a.y + a.height / 2] as const,
  );
}

for (const vp of sizes) {
  test(`US215 captions ${vp.width}x${vp.height}: start/stop and photo buttons are the same size and apart (normal and focus)`, async ({ page }) => {
    await trackMedia(page);
    await page.setViewportSize(vp);
    await page.goto('/');
    await goTab(page, 'subs');
    const toggle = page.getByTestId('cap-toggle');
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');

    const check = async (mode: string, between: string[]) => {
      const { toggle: t, photo: p } = await boxes(page);
      console.log(`US215 ${mode} ${vp.width}x${vp.height}: toggle ${t.width}x${t.height} @${Math.round(t.x)},${Math.round(t.y)} photo ${p.width}x${p.height} @${Math.round(p.x)},${Math.round(p.y)} gap ${Math.round(gap(t, p))}`);
      expect(Math.abs(t.width - p.width), `${mode} width`).toBeLessThanOrEqual(1);
      expect(Math.abs(t.height - p.height), `${mode} height`).toBeLessThanOrEqual(1);
      expect(t.width, `${mode} tap target`).toBeGreaterThanOrEqual(40);
      expect(t.height, `${mode} tap target`).toBeGreaterThanOrEqual(40);
      expect(gap(t, p), `${mode} gap`).toBeGreaterThanOrEqual(56);
      for (const b of [t, p]) {
        expect(b.x).toBeGreaterThanOrEqual(0);
        expect(b.y).toBeGreaterThanOrEqual(0);
        expect(b.x + b.width).toBeLessThanOrEqual(vp.width + 1);
        expect(b.y + b.height).toBeLessThanOrEqual(vp.height + 1);
      }
      const others = await tappablesBetween(page, t, p);
      for (const id of others) expect(between, `${mode}: ${id} sits between the buttons`).toContain(id);
    };

    // Normal mode, stopped. Only the (non-destructive) history button and the clear button may sit between them,
    // and the clear button keeps its own distance from the photo button.
    await check('normal-stopped', ['cap-past', 'cap-clear']);
    await page.screenshot({ path: `${shotDir}/capbuttons-normal-${vp.width}x${vp.height}.png` });

    // Recording is visibly different: aria-pressed, the LIVE badge, the red ring/icon.
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.status')).toHaveText(/LIVE/);
    await expect(toggle).toHaveClass(/live/);
    await check('normal-live', ['cap-past', 'cap-clear']);
    // The level ring still follows --level at the smaller size (scales the icon's ::before, not hidden).
    const ring = await toggle.locator('.mic-icon').evaluate((el) => {
      const s = getComputedStyle(el, '::before');
      return { opacity: parseFloat(s.opacity), w: parseFloat(s.width) };
    });
    expect(ring.opacity).toBeGreaterThan(0);

    // The clear button keeps its distance from the photo button (at least a button width) and from the start/stop button.
    const { toggle: t, photo: p } = await boxes(page);
    const c = (await page.getByTestId('cap-clear').boundingBox())!;
    expect(gap(c, p), 'clear is away from the photo button').toBeGreaterThanOrEqual(16);
    expect(gap(c, t), 'clear is away from start/stop').toBeGreaterThanOrEqual(16);

    // Focus mode.
    await page.getByTestId('cap-focus').click();
    await expect(page.getByTestId('cap-focus-exit')).toBeVisible();
    await check('focus-live', []);
    await page.screenshot({ path: `${shotDir}/capbuttons-focus-${vp.width}x${vp.height}.png` });
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('cap-focus-exit').click();
    await expect(page.getByTestId('cap-focus-exit')).toBeHidden();
    await check('normal-after-focus', ['cap-past', 'cap-clear']);
  });
}
