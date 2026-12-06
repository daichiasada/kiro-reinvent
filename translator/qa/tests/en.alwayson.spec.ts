import { expect, test } from '@playwright/test';
import { checkLayout, liveTracks, shot, trackMedia } from './helpers';
import { enableAlways, liveSockets, listen, openConv, stateText, theirs, trackSockets } from './alwaysOnKit';

// Issue #34: English is listened to all the time. Project en-voice: Chrome's fake microphone loops en.wav
// ("Welcome to re Invent. Today we are announcing three new services ..."), so the partner keeps speaking.
// Real Transcribe and Bedrock, no mocks. Run against a build that has the feature (local preview or the deployed app).
test.beforeEach(async ({ page }) => {
  await trackMedia(page);
  await trackSockets(page);
});

const footer = (page: import('@playwright/test').Page) => page.getByTestId('conv-btn-me').evaluate((el) => {
  const bar = el.parentElement!.getBoundingClientRect();
  const me = el.getBoundingClientRect();
  return { barHeight: Math.round(bar.height), barBottom: Math.round(bar.bottom), meHeight: Math.round(me.height), meWidth: Math.round(me.width) };
});

// US219: one tap, then English is recognised and translated without any further tap; it lands on the partner side.
test('US219 one tap starts English listening, the partner speech is translated with no further tap', async ({ page }) => {
  await openConv(page);
  // Before: default off, the old buttons are there, no microphone is open, no Transcribe socket.
  await expect(page.getByTestId('conv-btn-auto')).toBeVisible();
  await expect(page.getByTestId('conv-btn-listen')).toHaveCount(0);
  expect(await liveTracks(page)).toEqual([]);
  expect(await liveSockets(page)).toEqual([]);

  await enableAlways(page);
  // No tap on any talk button from here on.
  const t = theirs(page);
  await expect(t.first().locator('.main')).toContainText(/re:Invent|リインベント|リ:インベント/, { timeout: 45_000 });
  await expect(t.first().locator('.sub')).toContainText(/welcome|invent/i);
  // The bubble is the partner's (相手), not mine.
  await expect(page.getByTestId('conv-timeline').locator('.bubble.own')).toHaveCount(0);
  // Exactly one microphone track and one English Transcribe socket.
  expect(await liveTracks(page)).toEqual(['audio']);
  expect(await liveSockets(page)).toEqual(['en-US']);
  expect(await listen(page)).toMatchObject({ state: 'listening', mics: 1, streams: 1 });
  await shot(page, '219-always-on-english');
});

// US220: the indicator and the toggle always show the state; one tap turns it off and frees the microphone at once.
test('US220 buttons turn into the toggle and the indicator, one tap off releases the microphone and sockets', async ({ page }) => {
  await openConv(page);
  await enableAlways(page);

  const toggle = page.getByTestId('conv-btn-listen');
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect(toggle).toContainText('英語を常に聞く');
  await expect(page.getByTestId('conv-btn-auto')).toHaveCount(0);
  await expect(page.getByTestId('conv-btn-partner')).toHaveCount(0);
  // 相手が話す becomes a status that is not a button (nothing to tap, so it cannot be turned off by mistake).
  const partner = page.getByTestId('conv-partner-always');
  await expect(partner).toContainText('英語を常に聞いています');
  expect(await partner.evaluate((el) => el.tagName.toLowerCase())).not.toBe('button');
  // 自分が話す stays the push-to-talk button.
  await expect(page.getByTestId('conv-btn-me')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByTestId('conv-listen-wake')).toBeVisible();

  await toggle.click();
  await expect(toggle).toHaveCount(0);
  // The row above the bar is gone again (the default solo layout), and the setting is off.
  await expect(page.getByTestId('conv-listen')).toHaveCount(0);
  await page.getByTestId('conv-settings').click();
  await expect(page.getByRole('dialog', { name: '会話の設定' }).getByRole('switch', { name: '英語を常に聞く' })).not.toBeChecked();
  await page.keyboard.press('Escape');
  await expect.poll(() => liveTracks(page)).toEqual([]);
  await expect.poll(() => liveSockets(page)).toEqual([]);
  expect(await listen(page)).toMatchObject({ state: 'off', mics: 0, streams: 0 });
  // Old behaviour is back: the buttons are the same as before, and 相手が話す works as a tap switch.
  await expect(page.getByTestId('conv-btn-auto')).toBeVisible();
  const them = page.getByTestId('conv-btn-partner');
  await expect(them).toHaveAttribute('aria-pressed', 'false');
  await them.click();
  await expect(them).toHaveAttribute('aria-pressed', 'true');
  await them.click();
  await expect(them).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(() => liveTracks(page)).toEqual([]);
});

// US221: the solo footer does not grow and every tap target stays at least 40px at 360px (and 412px).
for (const [w, h] of [[412, 915], [360, 780]] as const) {
  test(`US221 footer height and tap targets are unchanged while always-on is running at ${w}px`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await openConv(page);
    const before = await footer(page);
    await checkLayout(page, `always-off-${w}`);
    await enableAlways(page);
    const after = await footer(page);
    // Same footer: same height, same bottom edge, same 自分が話す size.
    expect(after).toEqual(before);
    expect(after.meHeight).toBeGreaterThanOrEqual(40);
    await expect(page.getByTestId('conv-btn-listen')).toBeVisible();
    for (const id of ['conv-btn-listen', 'conv-btn-me']) {
      const box = (await page.getByTestId(id).boundingBox())!;
      expect(box.height, `${id} height`).toBeGreaterThanOrEqual(40);
    }
    await shot(page, `221-always-on-${w}`);
    await checkLayout(page, `always-on-${w}`);
  });
}

// US236: by default there is no extra row (the solo timeline keeps the height of Issue #19); the setting in 会話の設定
// turns always-on on, and then the row with the state appears.
test('US236 default has no extra row; the switch in 会話の設定 turns always-on on and the state row appears', async ({ page }) => {
  await openConv(page);
  await expect(page.getByTestId('conv-listen')).toHaveCount(0);
  expect(await liveTracks(page)).toEqual([]);
  const before = (await page.getByTestId('conv-timeline').boundingBox())!.height;
  await page.getByTestId('conv-settings').click();
  const sheet = page.getByRole('dialog', { name: '会話の設定' });
  const sw = sheet.getByRole('switch', { name: '英語を常に聞く' });
  await expect(sw).not.toBeChecked();
  await sw.click();
  await expect(sw).toBeChecked({ timeout: 30_000 });
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await expect(stateText(page)).toHaveText('英語を聞いています', { timeout: 30_000 });
  expect(await liveTracks(page)).toEqual(['audio']);
  // The row above the bar is what always-on costs; it has the switch and the state.
  const after = (await page.getByTestId('conv-timeline').boundingBox())!.height;
  expect(after).toBeLessThan(before);
  await expect(page.getByTestId('conv-listen-switch')).toBeVisible();
});
