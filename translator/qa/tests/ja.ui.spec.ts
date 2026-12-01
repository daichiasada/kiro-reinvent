import { expect, type Page, test } from '@playwright/test';
import { checkLayout, goTab, shot, type TabId } from './helpers';

// US31-US36: the UI overhaul (icons instead of emoji, bottom bar, sheets, contrast, motion, modern CSS).

const SCREENS: { id: TabId; ready: (p: Page) => Promise<void> }[] = [
  { id: 'conv', ready: (p) => expect(p.getByTestId('conv-btn-me')).toBeVisible() },
  { id: 'subs', ready: (p) => expect(p.getByTestId('cap-toggle')).toBeVisible() },
  { id: 'cam', ready: (p) => expect(p.getByTestId('cam-shutter')).toBeVisible() },
  { id: 'map', ready: (p) => expect(p.getByTestId('map-mode-map')).toBeVisible() },
  { id: 'events', ready: (p) => expect(p.getByTestId('stamp-count')).toBeVisible() },
  { id: 'ask', ready: (p) => expect(p.getByTestId('ask-input')).toBeVisible() },
  { id: 'memo', ready: (p) => expect(p.getByTestId('memo-new')).toBeVisible() },
  { id: 'data', ready: (p) => expect(p.getByTestId('data-total')).toBeVisible() },
];

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('nav-conv')).toBeVisible();
});

/**
 * Visible UI text, aria-labels, titles and placeholders, leaving out content written by users, the AI or event data.
 * Exclusions (skip): chat bubbles, subtitles, AI answers, memo entries, event/reco cards, AR labels, map pins and
 * members, history and the map attribution. These carry user, AI or public data, not app chrome.
 * Elements with offsetParent === null are skipped for text, except position: fixed ones; dialogs, sheets, toasts
 * and live regions are also read through their full textContent (portals), see portalStrings.
 */
async function chromeStrings(page: Page) {
  return page.evaluate(() => {
    const skip = '.bubble, .sub-line, .ask-text, .ask-q, .sheet-body, .entry, [data-testid=event-card], [data-testid=reco-card], [data-testid=reco-fixed], .ar-label, .ev-title, .pin-label, .member-marker, [data-testid=member-row], .history, .maplibregl-ctrl-attrib';
    const out: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>('body *')) {
      if (el.closest(skip)) continue;
      for (const a of ['aria-label', 'title', 'placeholder']) {
        const v = el.getAttribute(a);
        if (v) out.push(v);
      }
      const own = [...el.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent ?? '').join('');
      if (own.trim() && (el.offsetParent !== null || getComputedStyle(el).position === 'fixed')) out.push(own.trim());
    }
    return out;
  });
}
/** Whole textContent of overlays (sheets, dialogs, toasts, live regions, tab bar), regardless of layout. */
async function portalStrings(page: Page) {
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('[role=dialog], [role=alertdialog], [role=status], [role=alert], [aria-live], nav.tabbar')]
      .filter((el) => !el.closest('.bubble, .sub-line, .ask-text, .sheet-body, .entry'))
      .map((el) => el.textContent ?? '')
      .filter((t) => t.trim()),
  );
}
const EMOJI = /\p{Extended_Pictographic}|[\u{1F1E6}-\u{1F1FF}]|\uFE0F/u;

test('US31 no emoji in the UI chrome of any screen', async ({ page }) => {
  for (const s of SCREENS) {
    await goTab(page, s.id);
    await s.ready(page);
    const hits = (await chromeStrings(page)).filter((t) => EMOJI.test(t));
    expect.soft(hits.map((h) => h.slice(0, 60)), `${s.id}: emoji in chrome text`).toEqual([]);
  }
  // Second-level views: map floor mode, events おすすめ, memo detail, more sheet.
  await goTab(page, 'map');
  await page.getByTestId('map-mode-floor').click();
  await expect(page.getByTestId('venue-card').first()).toBeVisible();
  expect.soft((await chromeStrings(page)).filter((t) => EMOJI.test(t)), 'floor list').toEqual([]);
  await goTab(page, 'events');
  await page.getByTestId('ev-mode-reco').click();
  await expect(page.getByTestId('reco')).toBeVisible();
  expect.soft((await chromeStrings(page)).filter((t) => EMOJI.test(t)), 'reco').toEqual([]);
  await page.getByTestId('nav-more').click();
  await expect(page.getByTestId('nav-signout')).toBeVisible();
  expect.soft((await chromeStrings(page)).filter((t) => EMOJI.test(t)), 'more sheet').toEqual([]);
  expect.soft((await portalStrings(page)).filter((t) => EMOJI.test(t)), 'more sheet (portal text)').toEqual([]);
  // Sign-out confirmation dialog.
  await page.getByTestId('nav-signout').click();
  await expect(page.getByRole('alertdialog')).toBeVisible();
  expect.soft((await chromeStrings(page)).filter((t) => EMOJI.test(t)), 'sign-out dialog').toEqual([]);
  expect.soft((await portalStrings(page)).filter((t) => EMOJI.test(t)), 'sign-out dialog (portal text)').toEqual([]);
  await page.getByRole('alertdialog').getByRole('button', { name: 'キャンセル' }).click();
  // Add-event panel and the toast raised by a save.
  await goTab(page, 'events');
  await page.getByTestId('ev-mode-list').click();
  await page.getByTestId('ev-add').click();
  await expect(page.getByTestId('add-save')).toBeVisible();
  expect.soft((await chromeStrings(page)).filter((t) => EMOJI.test(t)), 'add-event panel').toEqual([]);
  expect.soft((await portalStrings(page)).filter((t) => EMOJI.test(t)), 'add-event panel (portal text)').toEqual([]);
  // Memo toast: starting a memo shows none, so check the live regions on the memo screen instead.
  await goTab(page, 'memo');
  await expect(page.getByTestId('memo-new')).toBeVisible();
  expect.soft((await portalStrings(page)).filter((t) => EMOJI.test(t)), 'memo (portal text)').toEqual([]);
});

test('US32 bottom bar: five items, each at least 44px, none overlapping, none clipped at 412px', async ({ page }) => {
  const vp = page.viewportSize()!;
  expect(vp.width).toBeLessThanOrEqual(412);
  const g = await page.evaluate(() => {
    const nav = document.querySelector('nav.tabbar')!;
    return {
      navW: nav.clientWidth, scrollW: nav.scrollWidth, bottom: nav.getBoundingClientRect().bottom, vh: window.innerHeight,
      items: [...nav.querySelectorAll<HTMLElement>('[data-testid^=nav-]')].map((x) => {
        const r = x.getBoundingClientRect();
        const label = x.querySelector('span:not([aria-hidden])') ?? x;
        const lr = label.getBoundingClientRect();
        return { id: x.dataset.testid, l: r.left, r: r.right, w: r.width, h: r.height, labelOverflow: (label as HTMLElement).scrollWidth > (label as HTMLElement).clientWidth + 1, labelInside: lr.left >= r.left - 0.5 && lr.right <= r.right + 0.5 };
      }),
    };
  });
  expect(g.items.map((i) => i.id)).toEqual(['nav-events', 'nav-conv', 'nav-cam', 'nav-memo', 'nav-more']);
  expect(g.scrollW).toBeLessThanOrEqual(g.navW);
  expect(g.bottom).toBeLessThanOrEqual(g.vh + 1);
  for (const [i, it] of g.items.entries()) {
    expect(it.w, `${it.id} width`).toBeGreaterThanOrEqual(44);
    expect(it.h, `${it.id} height`).toBeGreaterThanOrEqual(44);
    expect(it.l, `${it.id} inside viewport`).toBeGreaterThanOrEqual(0);
    expect(it.r, `${it.id} inside viewport`).toBeLessThanOrEqual(vp.width + 0.5);
    expect(it.labelOverflow, `${it.id} label clipped`).toBe(false);
    expect(it.labelInside, `${it.id} label inside its item`).toBe(true);
    if (i > 0) expect(it.l, `${it.id} overlaps previous`).toBeGreaterThanOrEqual(g.items[i - 1].r - 0.5);
  }
  await shot(page, '30-bottom-bar');
});

test('US33 sign-out is reachable from その他 and asks for confirmation', async ({ page }) => {
  await page.getByTestId('nav-more').click();
  for (const id of ['nav-map', 'nav-timeline', 'nav-subs', 'nav-ask', 'nav-data', 'nav-signout']) await expect(page.getByTestId(id)).toBeVisible();
  // Let the sheet finish sliding in, then every item must be fully on screen (not just rendered).
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))));
  for (const id of ['nav-map', 'nav-timeline', 'nav-subs', 'nav-ask', 'nav-data', 'nav-signout']) await expect(page.getByTestId(id)).toBeInViewport({ ratio: 1 });
  await shot(page, '31-more-sheet');
  await page.getByTestId('nav-signout').click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('サインアウトしますか');
  await shot(page, '32-signout-confirm');
  await dialog.getByRole('button', { name: 'キャンセル' }).click();
  await expect(dialog).toHaveCount(0);
  // Still signed in.
  await expect(page.getByTestId('nav-conv')).toBeVisible();
  await expect(page.getByRole('button', { name: 'サインイン' })).toHaveCount(0);
  // 字幕 opened from the sheet keeps その他 highlighted.
  await goTab(page, 'subs');
  await expect(page.getByTestId('nav-more')).toHaveAttribute('aria-current', 'page');
});

test('US34 no horizontal scroll and no off-screen content on any screen', async ({ page }) => {
  for (const s of SCREENS) {
    await goTab(page, s.id);
    await s.ready(page);
    const o = await page.evaluate(() => ({
      doc: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      wide: [...document.querySelectorAll<HTMLElement>('main *')]
        .filter((e) => e.offsetParent !== null && !e.closest('.scroll-row, .map, .maplibregl-map, .stage, .floor-scroll, video') && e.getBoundingClientRect().right > window.innerWidth + 1)
        .slice(0, 5).map((e) => `${e.tagName.toLowerCase()}.${String(e.className).slice(0, 30)}`),
    }));
    expect.soft(o.doc, `${s.id}: document scrolls horizontally`).toBeLessThanOrEqual(0);
    expect.soft(o.wide, `${s.id}: elements past the right edge`).toEqual([]);
  }
});

test('US35 key text meets WCAG AA contrast (computed styles)', async ({ page }) => {
  const ratio = (page: Page, sel: string) =>
    page.locator(sel).first().evaluate((el) => {
      const parse = (c: string) => (c.match(/[\d.]+/g) ?? []).map(Number);
      const lum = ([r, g, b]: number[]) => { const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
      // Composite translucent backgrounds from the element up to the page.
      const layers: number[][] = [];
      for (let e: Element | null = el; e; e = e.parentElement) {
        const c = parse(getComputedStyle(e).backgroundColor);
        if (c.length >= 3 && (c[3] ?? 1) > 0) layers.push(c);
        if (c.length >= 3 && (c[3] ?? 1) >= 1) break;
      }
      let bg = [8, 8, 12];
      for (const c of layers.reverse()) { const a = c[3] ?? 1; bg = [0, 1, 2].map((i) => c[i] * a + bg[i] * (1 - a)); }
      const fgc = parse(getComputedStyle(el).color);
      const a = fgc[3] ?? 1;
      const fg = [0, 1, 2].map((i) => fgc[i] * a + bg[i] * (1 - a));
      const [l1, l2] = [lum(fg), lum(bg)];
      return +((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)).toFixed(2);
    });
  const checks: [string, string][] = [];
  await goTab(page, 'conv');
  checks.push(['conv talk label', '[data-testid=conv-btn-me] .talk-main']);
  checks.push(['conv talk hint (secondary)', '[data-testid=conv-btn-partner] .talk-sub']);
  checks.push(['tab label (inactive)', '[data-testid=nav-events] span:not([aria-hidden])']);
  checks.push(['tab label (active)', '[data-testid=nav-conv] span:not([aria-hidden])']);
  for (const [name, sel] of checks) expect.soft(await ratio(page, sel), name).toBeGreaterThanOrEqual(4.5);
  await goTab(page, 'events');
  await expect(page.getByTestId('stamp-count')).toBeVisible();
  for (const [name, sel] of [['stamp count', '[data-testid=stamp-count]'], ['here status (secondary)', '[data-testid=here-status]'], ['event title', '.ev-title'], ['event time', '.ev-time strong']] as const) {
    expect.soft(await ratio(page, sel), name).toBeGreaterThanOrEqual(4.5);
  }
  await goTab(page, 'ask');
  expect.soft(await ratio(page, '.ask-note'), 'ask note').toBeGreaterThanOrEqual(4.5);
});

test('US36 prefers-reduced-motion switches transitions and animations off', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.reload();
  await expect(page.getByTestId('nav-conv')).toBeVisible();
  const ms = (s: string) => Math.max(...s.split(',').map((x) => (x.trim().endsWith('ms') ? parseFloat(x) : parseFloat(x) * 1000)));
  for (const sel of ['[data-testid=nav-conv]', '[data-testid=conv-btn-me]', '[data-testid=conv-btn-me] .talk-icon']) {
    const d = await page.locator(sel).first().evaluate((el) => { const c = getComputedStyle(el); return { t: c.transitionDuration, a: c.animationDuration }; });
    expect.soft(ms(d.t), `${sel} transition`).toBeLessThanOrEqual(1);
    expect.soft(ms(d.a), `${sel} animation`).toBeLessThanOrEqual(1);
  }
  // The tab switch itself must not start a view transition.
  await page.evaluate(() => {
    const w = window as unknown as { __vt: number };
    w.__vt = 0;
    const orig = document.startViewTransition?.bind(document);
    if (orig) document.startViewTransition = ((cb: never) => { w.__vt++; return orig(cb); }) as typeof document.startViewTransition;
  });
  await page.getByTestId('nav-cam').click();
  await expect(page.getByTestId('cam-shutter')).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { __vt: number }).__vt)).toBe(0);
});

test('US37 modern CSS in use: dark color-scheme, dvh shell, safe-area padding, scroll snap, container queries, text-wrap', async ({ page }) => {
  const r = await page.evaluate(() => {
    const cs = (sel: string) => { const e = document.querySelector(sel); return e ? getComputedStyle(e) : null; };
    return {
      scheme: getComputedStyle(document.documentElement).colorScheme,
      meta: document.querySelector('meta[name=color-scheme]')?.getAttribute('content'),
      viewport: document.querySelector('meta[name=viewport]')?.getAttribute('content'),
      appH: Math.round(document.querySelector('.app')!.getBoundingClientRect().height),
      innerH: window.innerHeight,
      tabbarName: cs('nav.tabbar')?.getPropertyValue('view-transition-name'),
      navLabel: document.querySelector('nav.tabbar')?.getAttribute('aria-label'),
      cqOk: CSS.supports('container-type', 'inline-size'),
      colorMix: CSS.supports('color', 'color-mix(in oklab, red, blue)'),
    };
  });
  expect(r.scheme).toContain('dark');
  expect(r.meta).toContain('dark');
  expect(r.viewport).toContain('viewport-fit=cover');
  expect(Math.abs(r.appH - r.innerH)).toBeLessThanOrEqual(2); // 100dvh shell
  expect(r.tabbarName).toBeTruthy();
  expect(r.navLabel).toBeTruthy();
  expect(r.cqOk && r.colorMix).toBe(true);

  await goTab(page, 'events');
  await expect(page.getByTestId('stamp-count')).toBeVisible();
  const e = await page.evaluate(() => {
    const row = document.querySelector('.scroll-row');
    const sec = document.querySelector('.ev-section');
    return {
      snap: row ? getComputedStyle(row).scrollSnapType : '',
      container: sec ? getComputedStyle(sec).containerType : '',
    };
  });
  expect(e.snap).toContain('x');
  await page.getByTestId('ev-group-venue').click();
  await expect.poll(() => page.evaluate(() => { const s = document.querySelector('.ev-section'); return s ? getComputedStyle(s).containerType : 'none'; })).toContain('inline-size');
  await goTab(page, 'ask');
  const wrap = await page.locator('.ask-note').evaluate((el) => getComputedStyle(el).textWrap || getComputedStyle(el).getPropertyValue('text-wrap-style'));
  expect(wrap).toMatch(/pretty|balance/);
});

test('US38 a switch can be toggled by tapping beside its painted track', async ({ page }) => {
  await goTab(page, 'events');
  await page.getByTestId('ev-mode-reco').click();
  if (await page.getByTestId('reco-edit').count()) await page.getByTestId('reco-edit').click(); // first run already shows the form
  await expect(page.getByTestId('reco-onboarding')).toBeVisible();
  const sw = page.getByRole('switch', { name: 'スポンサーセッションを下げる' });
  await sw.scrollIntoViewIfNeeded();
  const before = await sw.isChecked();
  const b = (await sw.boundingBox())!;
  // 14px below the centre of a 24px-tall switch is a 52px-tall target.
  await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2 + 14);
  await expect.poll(() => sw.isChecked()).toBe(!before);
});

// US150: メモ is in the bottom bar; 位置 moved to the その他 sheet and still works.
test('US150 メモ is one tap from the bottom bar, 位置 is in その他 and fully reachable', async ({ page }) => {
  await expect(page.locator('nav.tabbar').getByTestId('nav-memo')).toBeVisible();
  await expect(page.locator('nav.tabbar').getByTestId('nav-map')).toHaveCount(0);
  await page.getByTestId('nav-memo').click();
  await expect(page.getByTestId('nav-memo')).toHaveAttribute('aria-current', 'page');
  await expect(page.getByTestId('memo-new')).toBeVisible();
  await expect(page.getByTestId('nav-more')).not.toHaveAttribute('aria-current', 'page');
  await page.getByTestId('nav-more').click();
  await expect(page.getByTestId('nav-map')).toBeVisible();
  await page.getByTestId('nav-map').click();
  await expect(page.getByTestId('map-mode-map')).toBeVisible();
  await expect(page.getByTestId('nav-more')).toHaveAttribute('aria-current', 'page');
  await page.getByTestId('map-mode-floor').click();
  await expect(page.getByTestId('venue-card').first()).toBeVisible();
  await checkLayout(page, 'map-from-more');
});
