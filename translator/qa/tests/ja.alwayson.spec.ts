import { expect, type Page, test } from '@playwright/test';
import { hold, liveTracks, setConv, trackMedia } from './helpers';
import { dropSocket, enableAlways, listen, listenStates, liveSockets, openConv, openedSockets, own, recordListenStates, stateText, theirs, trackSockets } from './alwaysOnKit';
import { fakeVoice, playNow } from './voiceKit';

// Issue #34: English is listened to all the time, Japanese only while 自分が話す is held.
// The microphone is fakeVoice (tests/voiceKit.ts): silent until a test plays a clip into the open mic with playNow,
// so each test decides exactly when the partner (en = "Welcome to re Invent...", voice-en = "Excuse me, where is the
// keynote hall?") or Takashi (ja = すみません、基調講演の会場はどこですか。) speaks. Real Transcribe and Bedrock, no mocks.
// fakeVoice is installed first so trackMedia (which wraps getUserMedia) also sees its tracks.
test.beforeEach(async ({ page }) => {
  await fakeVoice(page, ['en', 'voice-en', 'ja']);
  await trackMedia(page);
  await trackSockets(page);
});

const me = (page: Page) => page.getByTestId('conv-btn-me');
const KEYNOTE = /keynote|hall|venue/i;
const released = async (page: Page) => {
  await expect(me(page)).toHaveAttribute('aria-pressed', 'false', { timeout: 15_000 });
  await expect.poll(async () => (await liveSockets(page)).includes('ja-JP'), { timeout: 15_000 }).toBe(false);
};

// US222: holding 自分が話す shows the Japanese with the English, on the same single microphone, English never stops;
// after the release a following English utterance is recognised with no tap (the gap is measured and reported).
test('US222 hold: Japanese becomes English, release goes back to English with no gap and no second microphone', async ({ page }) => {
  await openConv(page);
  // 自分で読む: the app does not read Takashi's English aloud, so the TTS mute (US231) does not hide the partner's reply.
  await setConv(page, { reply: 'self' });
  await enableAlways(page);
  const opened0 = await openedSockets(page);
  expect(opened0).toBe(1);

  const release = await hold(page);
  await expect(me(page)).toContainText(/聞き取り中/, { timeout: 15_000 });
  // While held: still one microphone, the English socket is untouched, a Japanese one is added.
  expect(await liveTracks(page)).toEqual(['audio']);
  await expect.poll(() => liveSockets(page)).toEqual(['en-US', 'ja-JP']);
  expect(await listen(page)).toMatchObject({ mics: 1, streams: 2 });
  await expect(stateText(page)).toHaveText('日本語を聞いています');
  await playNow(page, 'ja');
  await expect(own(page).first().locator('.sub')).toContainText(/基調講演|会場/, { timeout: 30_000 });
  await expect(own(page).first().locator('.main')).toContainText(KEYNOTE);
  await release();
  await released(page);

  // Back to English only: the English stream was never reopened (one socket in total before the hold, one added).
  await expect.poll(() => liveSockets(page)).toEqual(['en-US']);
  expect(await openedSockets(page)).toBe(2);
  await expect(stateText(page)).toHaveText('英語を聞いています');
  expect(await liveTracks(page)).toEqual(['audio']);
  expect(await listen(page)).toMatchObject({ state: 'listening', mics: 1, streams: 1 });

  // The partner speaks right after the release; nobody taps anything.
  const t0 = Date.now();
  await playNow(page, 'voice-en');
  await expect(theirs(page).first().locator('.sub')).toContainText(KEYNOTE, { timeout: 30_000 });
  const gap = Date.now() - t0;
  test.info().annotations.push({ type: 'english-after-release-ms', description: String(gap) });
  console.log(`[always-on] English utterance after release: translated ${gap} ms after the clip started`);
  await expect(theirs(page).first().locator('.main')).toContainText(/基調講演|ホール|会場/, { timeout: 30_000 });
  // Both sides are in the same timeline: mine (Japanese) and the partner's.
  await expect(own(page)).toHaveCount(1);
});

// US223: English that reaches the en-US stream while Japanese is held is dropped (it is the Japanese misheard), and no
// partner bubble appears from the held Japanese, not during the hold and not after it.
test('US223 the English heard while Japanese is held (misrecognition) never reaches the timeline', async ({ page }) => {
  await openConv(page);
  await enableAlways(page);
  const release = await hold(page);
  await expect(me(page)).toContainText(/聞き取り中/, { timeout: 15_000 });
  await playNow(page, 'ja');
  await expect(own(page).first().locator('.sub')).toContainText(/基調講演|会場/, { timeout: 30_000 });
  await release();
  await released(page);
  await expect(own(page).first()).not.toHaveClass(/partial/, { timeout: 30_000 });
  // Give the English stream time to deliver its junk final (about 2 s after the speech) and the app time to drop it.
  await page.waitForTimeout(8000);
  await expect(page.locator('.bubble.theirs')).toHaveCount(0);
  await expect(own(page)).toHaveCount(1);
});

// US224: after 30 minutes without speech (shortened with ?qa=1&qa_idle=8) both streams close and the pause is shown;
// one tap resumes.
test('US224 idle pause: no speech closes the microphone and sockets, 「一時停止中 (タップで再開)」, tap resumes', async ({ page }) => {
  await openConv(page, '?qa=1&qa_idle=8');
  expect((await listen(page))!.limits).toMatchObject({ idleMs: 8000, qa: true });
  await enableAlways(page);
  expect(await liveTracks(page)).toEqual(['audio']);
  await expect(stateText(page)).toHaveText('一時停止中 (タップで再開)', { timeout: 30_000 });
  await expect.poll(() => liveTracks(page)).toEqual([]);
  await expect.poll(() => liveSockets(page)).toEqual([]);
  expect(await listen(page)).toMatchObject({ state: 'paused-idle', mics: 0, streams: 0 });
  // The toggle shows it is not listening and the start button is the resume.
  await expect(page.getByTestId('conv-btn-listen')).toHaveAttribute('aria-pressed', 'false');
  await page.getByTestId('conv-listen-start').click();
  await expect(stateText(page)).toHaveText('英語を聞いています', { timeout: 30_000 });
  expect(await liveTracks(page)).toEqual(['audio']);
  await expect.poll(() => liveSockets(page)).toEqual(['en-US']);
});

// US225: speech keeps the idle timer from firing (the pause is for silence only).
test('US225 recognised speech resets the idle timer', async ({ page }) => {
  await openConv(page, '?qa=1&qa_idle=14');
  await enableAlways(page);
  for (let i = 0; i < 3; i++) {
    await page.waitForTimeout(7000);
    await playNow(page, 'voice-en'); // about 4 s of speech every 7 s
  }
  await expect(theirs(page).first()).toBeVisible({ timeout: 30_000 });
  expect((await listen(page))!.state).toBe('listening'); // 21 s in, more than the 14 s limit
});

// US226: the daily cap (shortened with ?qa_cap=6) pauses with a confirmation; stopping releases everything, continuing resumes.
test('US226 the daily listening cap asks for confirmation; stop keeps it off, continue listens again', async ({ page }) => {
  await openConv(page, '?qa=1&qa_cap=6');
  await enableAlways(page);
  const dialog = page.getByTestId('conv-listen-limit');
  await expect(dialog).toBeVisible({ timeout: 40_000 });
  await expect(stateText(page)).toContainText('一時停止中');
  await expect.poll(() => liveTracks(page)).toEqual([]);
  await expect.poll(() => liveSockets(page)).toEqual([]);
  await page.getByTestId('conv-listen-limit-stop').click();
  await expect(dialog).toBeHidden();
  expect(await liveTracks(page)).toEqual([]);

  // Tap the toggle (「聞き取りを開始」): still over the cap, so the confirmation opens again (it did not once: the
  // state stayed paused-limit and nothing re-rendered); this time continue.
  await expect(page.getByTestId('conv-btn-listen')).toHaveAttribute('aria-pressed', 'false');
  await page.getByTestId('conv-btn-listen').click();
  await expect(dialog).toBeVisible();
  await page.getByTestId('conv-listen-limit-continue').click();
  await expect(stateText(page)).toHaveText('英語を聞いています', { timeout: 30_000 });
  expect(await liveTracks(page)).toEqual(['audio']);
});

// US227: one press of 自分が話す ends by itself at the hold cap (?qa_hold=4); English listening goes on.
test('US227 a held button ends after the hold cap, English listening continues on the same microphone', async ({ page }) => {
  await openConv(page, '?qa=1&qa_hold=4');
  await enableAlways(page);
  const release = await hold(page);
  await expect(me(page)).toContainText(/聞き取り中/, { timeout: 15_000 });
  await expect.poll(() => liveSockets(page)).toEqual(['en-US', 'ja-JP']);
  await expect.poll(() => liveSockets(page), { timeout: 15_000 }).toEqual(['en-US']); // the Japanese socket closed by itself
  await expect(page.getByTestId('conv-listen-notice')).toContainText('長押しは 4 秒まで');
  expect(await liveTracks(page)).toEqual(['audio']);
  expect((await listen(page))!.state).toBe('listening');
  await release();
});

// US228: hiding the page (tab switch, screen lock) closes the microphone and sockets; coming back resumes without a tap.
test('US228 hidden page stops the microphone and sockets, visible again resumes', async ({ page }) => {
  await openConv(page);
  await enableAlways(page);
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect.poll(() => liveTracks(page)).toEqual([]);
  await expect.poll(() => liveSockets(page)).toEqual([]);
  expect(await listen(page)).toMatchObject({ mics: 0, streams: 0 });
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(stateText(page)).toHaveText('英語を聞いています', { timeout: 30_000 });
  expect(await liveTracks(page)).toEqual(['audio']);
  await expect.poll(() => liveSockets(page)).toEqual(['en-US']);
  await playNow(page, 'voice-en');
  await expect(theirs(page).first().locator('.sub')).toContainText(KEYNOTE, { timeout: 30_000 });
});

// US229: leaving the tab closes everything; coming back (5 times) never leaves two microphones or two sockets.
test('US229 leaving and returning to the tab five times leaves exactly one microphone track and one socket', async ({ page }) => {
  await openConv(page);
  await enableAlways(page);
  for (let i = 1; i <= 5; i++) {
    await page.getByTestId('nav-cam').click();
    await expect(page.getByTestId('nav-cam')).toHaveAttribute('aria-current', 'page');
    // Away from the conversation tab: nothing of it may still listen (the camera tab has its own video track only).
    await expect.poll(async () => (await liveTracks(page)).includes('audio'), { message: `round ${i}: audio released` }).toBe(false);
    await expect.poll(() => liveSockets(page), { message: `round ${i}: sockets closed` }).toEqual([]);
    await page.getByTestId('nav-conv').click();
    await expect(page.getByTestId('nav-conv')).toHaveAttribute('aria-current', 'page');
    // Coming back resumes by itself: the preference is on and the browser already allows the microphone.
    await expect(stateText(page)).toHaveText('英語を聞いています', { timeout: 30_000 });
    await expect.poll(async () => (await liveTracks(page)).filter((k) => k === 'audio').length, { message: `round ${i}: one audio track` }).toBe(1);
    await expect.poll(() => liveSockets(page), { message: `round ${i}: one socket` }).toEqual(['en-US']);
    expect(await listen(page)).toMatchObject({ mics: 1, streams: 1 });
  }
  // The five round trips opened five more sockets one after the other, never in parallel.
  expect(await openedSockets(page)).toBe(6);
});

// US230: a dropped connection is reconnected by itself: 再接続中 is shown, one socket again, and nothing already
// translated is shown twice; the next utterance is recognised.
test('US230 reconnects after the Transcribe socket drops, shows 再接続中 and does not duplicate a final', async ({ page }) => {
  await openConv(page);
  await enableAlways(page);
  await playNow(page, 'voice-en');
  await expect(theirs(page).first().locator('.sub')).toContainText(KEYNOTE, { timeout: 30_000 });
  await expect(theirs(page)).toHaveCount(1);
  await recordListenStates(page);
  expect(await dropSocket(page, 'en-US')).toBe(true);
  await expect.poll(() => listenStates(page), { timeout: 15_000 }).toContain('再接続中');
  await expect(stateText(page)).toHaveText('英語を聞いています', { timeout: 30_000 });
  await expect.poll(() => liveSockets(page)).toEqual(['en-US']);
  expect(await liveTracks(page)).toEqual(['audio']); // the microphone was kept, only the stream was replaced
  expect(await openedSockets(page)).toBe(2);
  await page.waitForTimeout(5000);
  await expect(theirs(page)).toHaveCount(1); // no duplicate final from the reconnect
  // And it works after the reconnect.
  await playNow(page, 'en');
  await expect(theirs(page).filter({ hasText: /re:Invent/ }).first()).toBeVisible({ timeout: 45_000 });
});

// US231: the app's own reading aloud is not heard again. Polly is held back for 7 s (page.route), so the app is
// "speaking" for a known window. An English clip played into the microphone in that window is muted and dropped
// (no bubble); once the reading is over the same clip is recognised normally.
test('US231 the app reading aloud does not feed back: English heard while it speaks is not translated', async ({ page }) => {
  await page.route(/polly\.us-west-2\.amazonaws\.com/, async (route) => {
    await new Promise((r) => setTimeout(r, 7000));
    await route.continue();
  });
  await openConv(page);
  await setConv(page, { readJa: true });
  await enableAlways(page);
  const polly = page.waitForRequest((r) => r.url().includes('polly.us-west-2') && r.method() === 'POST', { timeout: 60_000 });
  await playNow(page, 'voice-en');
  await expect(theirs(page).first().locator('.sub')).toContainText(KEYNOTE, { timeout: 30_000 });
  await polly;
  const spokeAt = Date.now();
  await expect(theirs(page)).toHaveCount(1);
  // The app is busy reading: the partner's next sentences are inside the muted window.
  await playNow(page, 'en');
  await page.waitForTimeout(7000);
  expect(await theirs(page).count(), 'speech heard while the app was reading is not translated').toBe(1);
  // Wait for the reading to end (7 s Polly delay, about 3 s audio, tail), then the same clip is heard.
  await page.waitForTimeout(Math.max(0, spokeAt + 14_000 - Date.now()));
  await playNow(page, 'en');
  await expect(theirs(page).filter({ hasText: /Welcome to re/i }).first()).toBeVisible({ timeout: 45_000 });
});

// US232: the microphone permission is refused: a Japanese explanation, the switch stays off, nothing is left open.
test('US232 microphone permission denied: explained in Japanese, switch off, nothing running', async ({ page }) => {
  await page.addInitScript(() => {
    const orig = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (c) => {
      if (c?.audio && !c.video) throw new DOMException('Permission denied', 'NotAllowedError');
      return orig(c);
    };
  });
  await openConv(page);
  await page.getByTestId('conv-listen-first').click();
  const err = page.getByTestId('conv-listen-error');
  await expect(err).toContainText('マイクが許可されていません', { timeout: 15_000 });
  await expect(err).toContainText('ブラウザの設定');
  await expect(stateText(page)).toHaveText('マイクが許可されていません');
  expect(await listen(page)).toMatchObject({ state: 'denied', mics: 0, streams: 0 });
  expect(await liveSockets(page)).toEqual([]);
  // Not saved as on: after a reload it does not try to start by itself.
  await page.reload();
  await expect(me(page)).toContainText('自分が話す');
  await expect(page.getByTestId('conv-btn-auto')).toBeVisible();
  await expect(page.getByTestId('conv-listen')).toHaveCount(0);
  await expect(page.getByTestId('conv-btn-listen')).toHaveCount(0);
});

// US233: the QA flags are honoured only with ?qa=1 and only to shorten: a production URL cannot change a limit.
test('US233 without ?qa=1 the limit flags do nothing and no test hook exists', async ({ page }) => {
  await openConv(page, '?qa_idle=1&qa_cap=1&qa_hold=1');
  expect(await listen(page)).toBeNull();
  await enableAlways(page);
  await page.waitForTimeout(12_000); // two guard ticks; idle 1 s / cap 1 s would have paused it
  await expect(stateText(page)).toHaveText('英語を聞いています');
  expect(await liveTracks(page)).toEqual(['audio']);
  await expect(page.getByTestId('conv-listen-limit')).toBeHidden(); // the dialog content is mounted but closed
  // The hold is not shortened either: still listening Japanese after 3 s.
  const release = await hold(page);
  await expect(me(page)).toContainText(/聞き取り中/, { timeout: 15_000 });
  await page.waitForTimeout(3000);
  await expect.poll(() => liveSockets(page)).toEqual(['en-US', 'ja-JP']);
  await release();
});

// US234: the preference is remembered: after a reload the browser already allows the microphone, so English listening
// starts by itself with no tap; turning the switch off is remembered too.
test('US234 the switch is remembered: reload resumes without a tap, off stays off', async ({ page }) => {
  await openConv(page);
  await enableAlways(page);
  await page.reload();
  await expect(stateText(page)).toHaveText('英語を聞いています', { timeout: 30_000 });
  expect(await liveTracks(page)).toEqual(['audio']);
  await page.getByTestId('conv-btn-listen').click();
  await expect.poll(() => liveTracks(page)).toEqual([]);
  await page.reload();
  await expect(me(page)).toContainText('自分が話す');
  await expect(page.getByTestId('conv-btn-auto')).toBeVisible();
  await page.waitForTimeout(1500);
  expect(await liveTracks(page)).toEqual([]);
});

// US235: the facing layout is unchanged: no always-on strip, the half buttons as before.
test('US235 facing layout has no always-on controls and the microphone stays closed', async ({ page }) => {
  await openConv(page);
  await setConv(page, { layout: 'facing' });
  await expect(page.getByTestId('half-en-US')).toBeVisible();
  await expect(page.getByTestId('conv-listen')).toHaveCount(0);
  await expect(page.getByTestId('conv-btn-listen')).toHaveCount(0);
  expect(await liveTracks(page)).toEqual([]);
});

// ---- review follow-up (2026-12-08): mic lease, hidden reconnect, mic track ended ----

/** A second page of the same origin that talks on the lease channel like the re:Voice page does (claim without the app). */
async function leasePeer(page: Page) {
  const peer = await page.context().newPage();
  await peer.goto('/config.json');
  await peer.evaluate(() => {
    const w = window as unknown as { __lease: BroadcastChannel };
    w.__lease = new BroadcastChannel('reinvent-mic-lease');
  });
  const post = (type: 'claim' | 'release') => peer.evaluate((t) => (window as unknown as { __lease: BroadcastChannel }).__lease.postMessage({ type: t, owner: 'voice', id: 'qa-peer' }), type);
  return { claim: () => post('claim'), release: () => post('release'), close: () => peer.close() };
}
const setHidden = (page: Page, hidden: boolean) =>
  page.evaluate((h) => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
const endMicTrack = (page: Page) =>
  page.evaluate(() => {
    const t = (window as unknown as { __tracks: MediaStreamTrack[] }).__tracks.filter((x) => x.readyState === 'live').at(-1);
    t?.stop(); // the OS took it: a stopped track fires no event by itself, so deliver the event the browser would
    t?.dispatchEvent(new Event('ended'));
    return !!t;
  });
const totalTracks = (page: Page) => page.evaluate(() => (window as unknown as { __tracks: MediaStreamTrack[] }).__tracks.length);

// US237: another page (re:Voice) holds the mic: a tap does not open a second capture; when it lets go, listening starts by itself.
test('US237 the mic lease: a tap while another page listens opens nothing, release starts English listening', async ({ page }) => {
  await openConv(page);
  const peer = await leasePeer(page);
  await peer.claim();
  await page.getByTestId('conv-listen-first').click();
  await expect(stateText(page)).toHaveText('ほかの機能がマイクを使用中', { timeout: 10_000 });
  await page.waitForTimeout(1500);
  expect(await totalTracks(page)).toBe(0);
  expect(await listen(page)).toMatchObject({ state: 'busy', mics: 0, streams: 0 });
  await peer.release();
  await expect(stateText(page)).toHaveText('英語を聞いています', { timeout: 30_000 });
  expect(await liveTracks(page)).toEqual(['audio']);
  expect(await listen(page)).toMatchObject({ mics: 1, streams: 1 });
  // and the other way: a claim while listening closes the mic, the release brings it back
  await peer.claim();
  await expect(stateText(page)).toHaveText('ほかの機能がマイクを使用中', { timeout: 10_000 });
  await expect.poll(() => liveTracks(page)).toEqual([]);
  await peer.release();
  await expect(stateText(page)).toHaveText('英語を聞いています', { timeout: 30_000 });
  await peer.close();
});

// US238: a re:Voice page that died without saying goodbye does not block the conversation tab for ever (claims expire).
test('US238 a stale mic claim without release or heartbeat expires and listening resumes', async ({ page }) => {
  await openConv(page);
  await enableAlways(page);
  const peer = await leasePeer(page);
  await peer.claim(); // never released, never renewed
  await expect(stateText(page)).toHaveText('ほかの機能がマイクを使用中', { timeout: 10_000 });
  await expect.poll(() => liveTracks(page)).toEqual([]);
  await expect(stateText(page)).toHaveText('英語を聞いています', { timeout: 45_000 });
  expect(await liveTracks(page)).toEqual(['audio']);
  await peer.close();
});

// US239: the OS takes the microphone (track ended): the listener reopens it by itself, still one track and one socket.
test('US239 the microphone track ends by itself: 再接続中, then one new capture and English again', async ({ page }) => {
  await openConv(page);
  await enableAlways(page);
  await recordListenStates(page);
  expect(await endMicTrack(page)).toBe(true);
  await expect(stateText(page)).toHaveText('英語を聞いています', { timeout: 30_000 });
  expect(await listenStates(page)).toContain('再接続中');
  expect(await liveTracks(page)).toEqual(['audio']);
  await expect.poll(() => liveSockets(page)).toEqual(['en-US']);
  expect(await listen(page)).toMatchObject({ mics: 1, streams: 1 });
  await playNow(page, 'voice-en');
  await expect(theirs(page).first().locator('.sub')).toContainText(KEYNOTE, { timeout: 30_000 });
});

// US240: the page goes hidden while the mic reconnect is waiting: no microphone is opened behind the user's back;
// visible again resumes.
test('US240 hidden while reconnecting after a mic loss: the microphone stays closed until the page is visible', async ({ page }) => {
  await openConv(page);
  await enableAlways(page);
  const before = await totalTracks(page);
  expect(await endMicTrack(page)).toBe(true);
  await expect(stateText(page)).toHaveText('再接続中');
  await setHidden(page, true);
  await page.waitForTimeout(4000); // longer than the longest first backoff (1.2 s)
  expect(await totalTracks(page)).toBe(before);
  expect(await liveTracks(page)).toEqual([]);
  expect(await listen(page)).toMatchObject({ mics: 0, streams: 0 });
  await setHidden(page, false);
  await expect(stateText(page)).toHaveText('英語を聞いています', { timeout: 30_000 });
  expect(await liveTracks(page)).toEqual(['audio']);
  expect(await listen(page)).toMatchObject({ mics: 1, streams: 1 });
});

// US241: pressing 自分が話す while the listener reconnects the mic uses the shared capture, never a second one of the old path.
test('US241 holding 自分が話す during the reconnect after a mic loss opens no second microphone', async ({ page }) => {
  await openConv(page);
  await enableAlways(page);
  expect(await endMicTrack(page)).toBe(true);
  await expect(stateText(page)).toHaveText('再接続中');
  const release = await hold(page);
  await expect(me(page)).toContainText(/聞き取り中/, { timeout: 30_000 });
  expect(await liveTracks(page)).toEqual(['audio']);
  expect(await listen(page)).toMatchObject({ mics: 1 });
  await release();
  await released(page);
  expect(await liveTracks(page)).toEqual(['audio']);
  expect(await listen(page)).toMatchObject({ state: 'listening', mics: 1, streams: 1 });
});

// US242: off then on, and hide then show, while the first start is still connecting: the stale start must not swallow the new one.
test('US242 off, on and hide/show during the connect window still ends up listening with one mic', async ({ page }) => {
  await openConv(page);
  await enableAlways(page);
  await page.getByTestId('conv-btn-listen').click(); // off
  await expect.poll(() => listen(page)).toMatchObject({ mics: 0, streams: 0 });
  await page.getByTestId('conv-listen-first').click(); // on again: a start is now in flight
  await page.evaluate(() => {
    const set = (h: boolean) => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });
      document.dispatchEvent(new Event('visibilitychange'));
    };
    set(true);
    set(false);
  });
  await expect(stateText(page)).toHaveText('英語を聞いています', { timeout: 30_000 });
  expect(await liveTracks(page)).toEqual(['audio']);
  expect(await listen(page)).toMatchObject({ state: 'listening', mics: 1, streams: 1 });
});

// US243: re:Voice lets go while the page is hidden: nothing opens behind the user's back, and showing the page resumes.
test('US243 the other feature releases the mic while the page is hidden: listening resumes when it is shown', async ({ page }) => {
  await openConv(page);
  await enableAlways(page);
  const peer = await leasePeer(page);
  await peer.claim();
  await expect(stateText(page)).toHaveText('ほかの機能がマイクを使用中', { timeout: 10_000 });
  await setHidden(page, true);
  await peer.release();
  await page.waitForTimeout(3500); // longer than the free debounce (1.5 s)
  expect(await liveTracks(page)).toEqual([]);
  expect(await listen(page)).toMatchObject({ mics: 0, streams: 0 });
  await setHidden(page, false);
  await expect(stateText(page)).toHaveText('英語を聞いています', { timeout: 30_000 });
  expect(await liveTracks(page)).toEqual(['audio']);
  expect(await listen(page)).toMatchObject({ state: 'listening', mics: 1, streams: 1 });
  await peer.close();
});
