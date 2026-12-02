import { expect, test } from '@playwright/test';
import { checkLayout, shot } from './helpers';

// Issue #19: the translation area (timeline) gets more vertical space; buttons carry short labels only.
// BEFORE (empty timeline): 471px at 412x915, 336px at 360x780. AFTER: 600 and 465. Thresholds sit between.
const MIN = { 412: Number(process.env.MIN_H_412 ?? 560), 360: Number(process.env.MIN_H_360 ?? 430) } as const;

for (const [w, h] of [[412, 915], [360, 780]] as const) {
  test(`US167 solo: timeline is large and buttons are short at ${w}px`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await page.goto('/');
    const tl = page.getByTestId('conv-timeline');
    await expect(page.getByTestId('conv-btn-partner')).toBeVisible();
    const box = await tl.boundingBox();
    console.log(`TIMELINE_HEIGHT ${w}x${h} = ${box!.height}`);
    expect(box!.height).toBeGreaterThanOrEqual(MIN[w]);
    // No explanatory sub-labels while idle.
    for (const id of ['auto', 'partner', 'me']) {
      await expect(page.getByTestId(`conv-btn-${id}`).locator('.talk-sub')).toHaveCount(0);
    }
    await expect(page.getByTestId('conv-saved')).toContainText('このスマホに保存');
    // The saved notice moved into conv-bar; its text must not be cut off at 360px.
    const clipped = await page.getByTestId('conv-saved').evaluate((el) => el.scrollWidth > el.clientWidth + 1);
    expect(clipped, 'conv-saved text is clipped').toBe(false);
    await expect(page.getByTestId('conv-btn-auto')).toContainText('自動判定');
    await shot(page, `03d-conversation-solo-${w}`);
    await checkLayout(page, `conversation-solo-compact-${w}`);
  });
}
