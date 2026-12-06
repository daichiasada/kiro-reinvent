import { expect, type Page } from '@playwright/test';

// Shared helpers of the always-on English listening specs (Issue #34): en.alwayson.spec.ts and ja.alwayson.spec.ts.

export interface ConvListen { state: string; mics: number; streams: number; limits: { idleMs: number; dailyMs: number; holdMs: number; qa: boolean } }

/** window.__convListen exists only with ?qa=1 in the URL. */
export const listen = (page: Page) => page.evaluate(() => (window as unknown as { __convListen?: ConvListen }).__convListen ?? null);

/**
 * Remembers every Transcribe WebSocket the page opens (language and live state), so a test can count the sockets
 * that are open right now and close one the way a dropped network would. Install before page.goto.
 */
export async function trackSockets(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __ws: WebSocket[] };
    w.__ws = [];
    const Orig = window.WebSocket;
    window.WebSocket = class extends Orig {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        if (String(url).includes('transcribestreaming')) w.__ws.push(this);
      }
    } as typeof WebSocket;
  });
}

/** Languages of the Transcribe sockets that are connecting or open now, e.g. ['en-US'] or ['en-US', 'ja-JP']. */
export const liveSockets = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { __ws: WebSocket[] }).__ws
      .filter((s) => s.readyState <= 1)
      .map((s) => new URL(s.url).searchParams.get('language-code') ?? '')
      .sort(),
  );

/** How many Transcribe sockets were opened in total (live or closed). */
export const openedSockets = (page: Page) => page.evaluate(() => (window as unknown as { __ws: WebSocket[] }).__ws.length);

/** Closes the live socket of one language without a goodbye, like a network drop. */
export const dropSocket = (page: Page, lang: string) =>
  page.evaluate((l) => {
    const s = (window as unknown as { __ws: WebSocket[] }).__ws.find((x) => x.readyState <= 1 && new URL(x.url).searchParams.get('language-code') === l);
    s?.close(4000, 'qa network drop');
    return !!s;
  }, lang);

/** Records every text the listening state shows (conv-listen-state), so a short 再接続中 is not missed by polling. */
export async function recordListenStates(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __lstates: string[] };
    w.__lstates = [];
    const read = () => {
      const t = document.querySelector('[data-testid=conv-listen-state]')?.textContent ?? '';
      if (t && w.__lstates.at(-1) !== t) w.__lstates.push(t);
    };
    read();
    new MutationObserver(read).observe(document.body, { childList: true, subtree: true, characterData: true });
  });
}
export const listenStates = (page: Page) => page.evaluate(() => (window as unknown as { __lstates: string[] }).__lstates);

export const stateText = (page: Page) => page.getByTestId('conv-listen-state');
export const theirs = (page: Page) => page.getByTestId('conv-timeline').locator('.bubble.theirs:not(.partial)');
export const own = (page: Page) => page.getByTestId('conv-timeline').locator('.bubble.own');

/**
 * One tap on 「英語を常に聞く」 in the empty timeline (the first tap asks for the microphone); waits until English is being
 * listened to. The switch row above the bar only exists once always-on is in use, so that the default solo timeline keeps its height.
 */
export async function enableAlways(page: Page) {
  await page.getByTestId('conv-listen-first').click();
  await expect(stateText(page)).toHaveText('英語を聞いています', { timeout: 30_000 });
}

/** Opens the conversation tab with the QA flags (only with qa=1 are they read). */
export async function openConv(page: Page, query = '?qa=1') {
  await page.goto(`/${query}`);
  await expect(page.getByTestId('conv-btn-me')).toContainText('自分が話す');
}
