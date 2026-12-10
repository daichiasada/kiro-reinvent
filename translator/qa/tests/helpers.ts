import { expect, type Page, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';

export const shotDir = process.env.SHOT_DIR ?? 'screenshots';

/** Records every getUserMedia track so tests can assert mic/camera are released. */
export async function trackMedia(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __tracks: MediaStreamTrack[] };
    w.__tracks = [];
    const orig = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (c) => {
      const s = await orig(c);
      w.__tracks.push(...s.getTracks());
      return s;
    };
  });
}

export const liveTracks = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { __tracks: MediaStreamTrack[] }).__tracks.filter((t) => t.readyState === 'live').map((t) => t.kind),
  );

/**
 * Common UX checks: no horizontal scroll, tab bar visible (unless opts.tabbar is false), and effective tap targets of at least 40px.
 * The 40px rule is measured by hit-testing (see hitSize), not by the painted box; the five bottom-bar items are
 * held to 44px separately in US32.
 */
export async function checkLayout(page: Page, label: string, opts: { tabbar?: boolean } = {}) {
  const r = await page.evaluate(() => {
    // Measuring scrolls elements into view; remember every scroll position and put it back afterwards.
    const saved = [...document.querySelectorAll<HTMLElement>('*')].map((e) => [e, e.scrollTop, e.scrollLeft] as const).filter(([, t, l]) => t || l);
    // Effective tap size: grow from the element's centre while hit-testing still lands on the element
    // (Astryx extends the hit area of switches and similar controls beyond their painted box).
    // Text fields are measured by their field box, which is what a tap focuses.
    const hitSize = (el: HTMLElement) => {
      el.scrollIntoView({ block: 'center', inline: 'center' }); // elementFromPoint only sees the viewport
      const b = el.getBoundingClientRect();
      const cx = b.left + b.width / 2;
      const cy = b.top + b.height / 2;
      const hits = (x: number, y: number) => {
        const t = document.elementFromPoint(x, y);
        return !!t && (t === el || el.contains(t));
      };
      const extent = (dx: number, dy: number, limit: number) => {
        let n = 0;
        while (n < limit && hits(cx + dx * (n + 1), cy + dy * (n + 1))) n++;
        return n;
      };
      const h = 1 + extent(0, -1, 30) + extent(0, 1, 30);
      const w = 1 + extent(-1, 0, 30) + extent(1, 0, 30);
      return { w: Math.max(w, b.width), h: Math.max(h, b.height) };
    };
    const textLike = (el: Element) =>
      el.getAttribute('role') === 'combobox' || (el instanceof HTMLInputElement && !['checkbox', 'radio', 'range', 'file'].includes(el.type) && el.getAttribute('role') !== 'switch');
    // AR labels are sized to the printed text they cover, so they are excluded.
    const small = [...document.querySelectorAll<HTMLElement>('button:not(.ar-label), input')]
      .filter((el) => el.offsetParent !== null || getComputedStyle(el).position === 'fixed')
      .map((el) => {
        const own = el.getBoundingClientRect();
        if (own.width === 0 && own.height === 0) return { el, w: 0, h: 0 };
        if (el.getAttribute('role') === 'switch') {
          // Astryx widens a switch's hit area into the free space around it; each switch sits in a padded .switch-row
          // (ja.ui.spec taps 16px off-centre to prove the row is live).
          const f = (el.closest('.switch-row') ?? el).getBoundingClientRect();
          return { el, w: f.width, h: f.height };
        }
        if (textLike(el) && el.parentElement) {
          const f = el.parentElement.getBoundingClientRect();
          return { el, w: f.width, h: f.height };
        }
        const { w, h } = hitSize(el);
        return { el, w, h };
      })
      .filter(({ w, h }) => w > 0 && (h < 40 || w < 40))
      .map(({ el, w, h }) => `${el.tagName.toLowerCase()}「${(el.textContent || el.getAttribute('aria-label') || el.getAttribute('placeholder') || '').trim().slice(0, 18)}」${Math.round(w)}x${Math.round(h)}`);
    const tabs = document.querySelector('nav.tabbar')?.getBoundingClientRect();
    for (const [e, t, l] of saved) { e.scrollTop = t; e.scrollLeft = l; }
    window.scrollTo(0, 0);
    return {
      overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      small,
      tabsVisible: !!tabs && tabs.bottom <= window.innerHeight + 1 && tabs.height > 0,
    };
  });
  test.info().annotations.push({ type: `layout:${label}`, description: JSON.stringify(r) });
  console.log(`[layout:${label}]`, JSON.stringify(r));
  expect.soft(r.overflowX, `${label}: horizontal overflow`).toBeLessThanOrEqual(0);
  // re:Voice (/voice/) has no tab bar: its callers pass { tabbar: false }.
  if (opts.tabbar !== false) expect.soft(r.tabsVisible, `${label}: tab bar visible`).toBe(true);
  expect.soft(r.small, `${label}: small tap targets`).toEqual([]);
}

export type TabId = 'timeline' | 'conv' | 'subs' | 'cam' | 'map' | 'events' | 'ask' | 'memo' | 'data' | 'handson';
const MORE_TABS: TabId[] = ['timeline', 'map', 'subs', 'ask', 'data', 'handson'];

/**
 * Opens a tab. Phone UI: through the bottom bar; 位置 / タイムライン / 字幕 / 質問 / データ管理 / ハンズオン live in the
 * その他 sheet. PC UI (Issue #35, desk-shell): every tab is a side-nav item and there is no その他 button.
 */
export async function goTab(page: Page, id: TabId) {
  await expect(page.getByTestId('nav-conv')).toBeVisible(); // either shell has rendered
  if (await page.getByTestId('desk-shell').count()) {
    await page.getByTestId(`nav-${id}`).click();
    await expect(page.getByTestId(`nav-${id}`)).toHaveAttribute('aria-current', 'page');
  } else if (MORE_TABS.includes(id)) {
    await page.getByTestId('nav-more').click();
    await page.getByTestId(`nav-${id}`).click();
    await expect(page.getByTestId('nav-more')).toHaveAttribute('aria-current', 'page');
  } else {
    await page.getByTestId(`nav-${id}`).click();
    await expect(page.getByTestId(`nav-${id}`)).toHaveAttribute('aria-current', 'page');
  }
}

const VENUE_NAME: Record<string, string> = {
  venetian: 'The Venetian / Palazzo', 'caesars-forum': 'Caesars Forum (会場のみ)', 'caesars-palace': 'Caesars Palace',
  wynn: 'Wynn', encore: 'Encore', mgm: 'MGM Grand',
};

/** Picks a venue in the add-event form (Astryx Selector: a combobox that opens a listbox). */
export async function pickVenue(page: Page, venueId: string) {
  await page.getByTestId('add-venue').click();
  await page.getByRole('option', { name: VENUE_NAME[venueId], exact: true }).click();
  await expect(page.getByTestId('add-venue')).toContainText(VENUE_NAME[venueId]);
  await expect(page.getByRole('listbox')).toHaveCount(0); // the sheet is inert while it closes
}

export async function shot(page: Page, name: string) {
  await page.screenshot({ path: `${shotDir}/${name}.png` });
}

/**
 * Records the cloud backup prefix (s3://<backup bucket>/backup/<this user's identity id>/) that the app touches in this test.
 * Pair with clearBackup in afterEach: a data.json left over from an earlier test is served from the browser's HTTP cache
 * in the next test (S3 sends no Cache-Control, so Chrome caches it heuristically by its age), and restore then reads the
 * stale copy. Only the prefix the app itself used is removed, never anything else in the bucket.
 */
export function trackBackup(page: Page): Set<string> {
  const seen = new Set<string>();
  page.context().on('request', (r) => {
    const u = new URL(r.url());
    const bucket = /^([a-z0-9-]*backupbucket[a-z0-9-]*)\.s3[.-]/.exec(u.hostname)?.[1];
    const prefix = /^\/(backup\/[a-z0-9-]+:[0-9a-f-]{36}\/)/.exec(decodeURIComponent(u.pathname))?.[1];
    if (bucket && prefix) seen.add(`s3://${bucket}/${prefix}`);
  });
  return seen;
}

/** Deletes the backup prefixes recorded by trackBackup (uses the AWS CLI credentials of the test runner). */
export function clearBackup(seen: Set<string>) {
  for (const p of seen) execFileSync('aws', ['s3', 'rm', p, '--recursive', '--only-show-errors'], { stdio: 'inherit' });
  seen.clear();
}

/** Number of records in one IndexedDB store of the app (opened without a version, so it never upgrades). */
export const storeCount = (page: Page, store: string) =>
  page.evaluate(
    (s) =>
      new Promise<number>(async (resolve, reject) => {
        // Opening a missing database would create an empty v1 one and break the app's upgrade path.
        if (!(await indexedDB.databases()).some((d) => d.name === 'retranslate')) return resolve(0);
        const q = indexedDB.open('retranslate');
        q.onerror = () => reject(q.error);
        q.onsuccess = () => {
          const db = q.result;
          if (!db.objectStoreNames.contains(s)) { db.close(); return resolve(-1); }
          const c = db.transaction(s).objectStore(s).count();
          c.onsuccess = () => { resolve(c.result); db.close(); };
          c.onerror = () => reject(c.error);
        };
      }),
    store,
  );

/**
 * Changes 会話の設定 through the sheet (gear button conv-settings) and closes it with Escape.
 * layout: 'solo' = ひとりで操作 (default), 'facing' = 向かい合わせ. reply: 'speak' = アプリに話させる, 'self' = 自分で読む.
 */
export async function setConv(page: Page, opts: { layout?: 'solo' | 'facing'; reply?: 'speak' | 'self'; readJa?: boolean }) {
  await page.getByTestId('conv-settings').click();
  const sheet = page.getByRole('dialog', { name: '会話の設定' });
  await expect(sheet).toBeVisible();
  if (opts.layout) {
    const r = sheet.getByRole('radio', { name: opts.layout === 'solo' ? 'ひとりで操作' : '向かい合わせ' });
    await r.click();
    await expect(r).toBeChecked();
  }
  if (opts.reply) {
    const r = sheet.getByRole('radio', { name: opts.reply === 'speak' ? 'アプリに話させる' : '自分で読む' });
    await r.click();
    await expect(r).toBeChecked();
  }
  if (opts.readJa !== undefined) {
    const sw = sheet.getByRole('switch', { name: /相手の言葉を日本語で読み上げ/ });
    if ((await sw.isChecked()) !== opts.readJa) await sw.click();
    await expect(sw).toBeChecked({ checked: opts.readJa });
  }
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
}

/**
 * 「自分が話す」 is push-to-talk (Issue #21): listening lasts only while the pointer is down on the button, so click()
 * (down and up at once) would stop before any audio arrives. Hold with the real mouse and call the returned function to release.
 * With the fake microphone the wav keeps playing while the button is held.
 */
export async function hold(page: Page, id = 'conv-btn-me') {
  const box = (await page.getByTestId(id).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  let up = false;
  return async () => {
    if (up) return;
    up = true;
    await page.mouse.up();
  };
}

/** Issue #31: elements that show `text` on screen, not counting the sr-only status region (cap-photo-status) that screen readers use. */
export const shownTextCount = (page: Page, text: string) =>
  page.evaluate(
    (t) =>
      [...document.querySelectorAll('body *')].filter(
        (el) => ![...el.children].length && (el.textContent ?? '').includes(t) && !el.closest('[data-testid=cap-photo-status]') && !el.closest('script,style') && el.getClientRects().length > 0,
      ).length,
    text,
  );
