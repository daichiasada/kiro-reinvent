import { expect, test, type Page } from '@playwright/test';
import { checkLayout, goTab, shot } from './helpers';
import { clipsUsed, fakeVoice, say } from './voiceKit';

// US126-US133: アナウンス待ち受け (字幕タブの 待ち受け)。 Fake mic = tests/voiceKit.ts fakeVoice() playing a Polly clip
// 0.6 s after the mic opens (qa/media/announce-clip.wav: quiet, chatter, "Attention please. The keynote ...", chatter).
// Synthetic babble only, no real venue noise and no human voice (ANNOUNCE_DESIGN.md).

const TRANSCRIBE = /transcribestreaming\.us-west-2\.amazonaws\.com/;

/** Counts the Transcribe WebSocket connections (opened / closed) and the frames sent, and the vibrate calls. */
async function watch(page: Page) {
  const st = { opened: 0, closed: 0, frames: 0, openAt: 0, closeAt: 0 };
  page.on('pageerror', (e) => console.log(`pageerror: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && console.log(`console.error: ${m.text()}`));
  page.on('websocket', (ws) => {
    if (!TRANSCRIBE.test(ws.url())) return;
    st.opened++;
    st.openAt = Date.now();
    ws.on('framesent', () => st.frames++);
    ws.on('close', () => { st.closed++; st.closeAt = Date.now(); });
  });
  await page.addInitScript(() => {
    const w = window as unknown as { __vib: number[][] };
    w.__vib = [];
    navigator.vibrate = (p: VibratePattern) => { w.__vib.push([p].flat() as number[]); return true; };
  });
  return st;
}
const vibrations = (page: Page) => page.evaluate(() => (window as unknown as { __vib: number[][] }).__vib.length);
const micsOpen = (page: Page) => page.evaluate(() => (window as unknown as { __voice: { live: unknown[] } }).__voice.live.length);
const state = (page: Page) => page.getByTestId('standby-state');
const announceOps = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<{ id: string; done: boolean; data: Record<string, unknown> }[]>((resolve) => {
        const r = indexedDB.open('retranslate-oplog');
        r.onsuccess = () => {
          if (!r.result.objectStoreNames.contains('ops')) return resolve([]);
          const q = r.result.transaction('ops', 'readonly').objectStore('ops').getAll();
          q.onsuccess = () => resolve((q.result as { id: string; kind: string; done: boolean; data: Record<string, unknown> }[]).filter((o) => o.kind === 'announce'));
        };
        r.onerror = () => resolve([]);
      }),
  );

async function enterStandby(page: Page, clip?: string) {
  await page.goto('/');
  if (clip) await say(page, clip);
  await goTab(page, 'subs');
  await page.getByTestId('cap-mode-standby').click();
  await expect(page.getByTestId('standby-panel')).toBeVisible();
}

test('US126-US130 アナウンスが流れると、ボタンを押さなくても聞き取りが始まり、最初の言葉も入り、終わると待ち受けに戻る', async ({ page, context }) => {
  test.setTimeout(180_000);
  await fakeVoice(page, ['announce-clip']);
  const ws = await watch(page);
  await enterStandby(page, 'announce-clip');

  // US126: the standby screen states its limits and shows its settings before anything is started.
  await expect(page.getByTestId('standby-limit')).toContainText('画面を消したり');
  await expect(page.getByTestId('standby-limit')).toContainText('確実ではありません');
  await expect(state(page)).toHaveAttribute('data-state', 'idle');
  await expect(page.getByTestId('standby-count')).toHaveText('検出 0 回');
  await checkLayout(page, 'standby-idle');
  await shot(page, 'an01-standby-idle-412');

  await page.getByTestId('standby-toggle').click();
  await expect(state(page)).toHaveAttribute('data-state', 'waiting');
  expect(await micsOpen(page), 'the mic is open and stays open').toBe(1);
  expect(await clipsUsed(page)).toEqual(['announce-clip']);
  await shot(page, 'an02-standby-waiting-412');

  // US127: while only quiet and chatter play (the announcement starts 8 s into the clip) nothing is sent to Transcribe.
  await page.waitForTimeout(6_000);
  expect(ws.opened, 'no Transcribe connection during chatter').toBe(0);
  console.log(`level during chatter: ${await page.getByTestId('standby-level').innerText()}`);

  // US128: the announcement opens Transcribe by itself; nothing was pressed after 開始.
  await expect.poll(() => ws.opened, { timeout: 30_000 }).toBe(1);
  await expect(state(page)).toHaveAttribute('data-state', 'listening');
  await shot(page, 'an03-standby-listening-412');
  await expect.poll(() => vibrations(page), { timeout: 10_000 }).toBeGreaterThan(0);

  // US129: the first words are there (pre-roll), English and Japanese.
  const lines = page.getByTestId('standby-lines');
  await expect(lines).toContainText(/attention/i, { timeout: 40_000 });
  await expect(lines).toContainText(/keynote/i, { timeout: 40_000 });
  await expect(lines.locator('.sub-line:not(.partial) .ja').first()).toContainText(/[ぁ-んァ-ン一-龥]/, { timeout: 40_000 });
  await expect(lines.locator('.sub-line .ja').last()).not.toContainText('re:Invent再発明');
  await shot(page, 'an04-standby-lines-412');

  // US130: after the announcement and some silence the socket closes and the state is back to 待ち受け中.
  await expect.poll(() => ws.closed, { timeout: 60_000 }).toBe(1);
  await expect(state(page)).toHaveAttribute('data-state', 'waiting', { timeout: 20_000 });
  await expect(page.getByTestId('standby-count')).toHaveText('検出 1 回');
  expect(ws.opened).toBe(1);
  console.log(`transcribe: open to close ${((ws.closeAt - ws.openAt) / 1000).toFixed(1)} s, ${ws.frames} frames sent`);
  const used = await page.getByTestId('standby-used').innerText();
  console.log(`used text: ${used}`);
  expect(used).toMatch(/この 1 時間の文字起こし 0分(0[5-9]|[1-3]\d)秒/);

  // 360 px layout in the same state (lines on screen).
  await page.setViewportSize({ width: 360, height: 740 });
  await checkLayout(page, 'standby-lines-360');
  await shot(page, 'an05-standby-lines-360');
  await page.setViewportSize({ width: 412, height: 915 });

  // US131: one 'announce' record, with text, shown in the timeline (label アナウンス).
  await expect.poll(async () => (await announceOps(page)).filter((o) => o.done).length, { timeout: 40_000 }).toBe(1);
  const [op] = await announceOps(page);
  console.log(`oplog announce data: ${JSON.stringify(op.data)}`);
  expect(op.data.reason).toBe('silence');
  expect(Number(op.data.lines)).toBeGreaterThan(0);
  expect(op.data.spoken).toBe(true);
  await page.getByTestId('standby-toggle').click();
  await expect(state(page)).toHaveAttribute('data-state', 'idle');
  await expect.poll(() => micsOpen(page), { message: 'stopping releases the mic' }).toBe(0);

  await goTab(page, 'timeline');
  await page.getByTestId('tl-filter-usage').click();
  const item = page.getByTestId('tl-item').filter({ hasText: 'アナウンスを聞き取り' });
  await expect(item).toHaveCount(1);
  await item.getByRole('button').first().click();
  await expect(page.getByTestId('tl-op-announce')).toContainText('日本語の読み上げ');
  await expect(page.getByTestId('tl-op-announce')).toContainText(/attention/i);
  await shot(page, 'an06-timeline-announce-412');
  await checkLayout(page, 'timeline-announce');
  await page.setViewportSize({ width: 360, height: 740 });
  await checkLayout(page, 'timeline-announce-360');
  await shot(page, 'an07-timeline-announce-360');
  void context;
});

test('US132 チャットだけのノイズでは Transcribe を開かない', async ({ page }) => {
  test.setTimeout(120_000);
  await fakeVoice(page, ['announce-noise']);
  const ws = await watch(page);
  await enterStandby(page, 'announce-noise');
  await page.getByTestId('standby-toggle').click();
  await expect(state(page)).toHaveAttribute('data-state', 'waiting');
  await page.waitForTimeout(29_000); // the clip is 26 s long (plus 0.6 s lead)
  expect(await clipsUsed(page)).toEqual(['announce-noise']);
  expect(ws.opened, 'chatter only: Transcribe never opened').toBe(0);
  expect(ws.frames).toBe(0);
  await expect(page.getByTestId('standby-count')).toHaveText('検出 0 回');
  await expect(state(page)).toHaveAttribute('data-state', 'waiting');
  expect(await announceOps(page)).toHaveLength(0);
  await shot(page, 'an08-standby-noise-only');
});

test('US133 1 時間の上限に達していると開かず、設定は再読み込み後も残り、字幕に戻るとマイクが止まる', async ({ page }) => {
  test.setTimeout(120_000);
  await fakeVoice(page, ['announce-clip']);
  const ws = await watch(page);
  // 5 minutes already used 10 minutes ago: with the 5 minute cap the hour is spent.
  await page.addInitScript(() => {
    if (!localStorage.getItem('announceUsage')) localStorage.setItem('announceUsage', JSON.stringify([{ at: Date.now() - 600_000, sec: 300 }]));
    if (!localStorage.getItem('announceStandby')) localStorage.setItem('announceStandby', JSON.stringify({ sensitivity: 'medium', capMin: 5, speakJa: false, earphone: true }));
  });
  await enterStandby(page, 'announce-clip');
  await expect(page.getByTestId('standby-used')).toContainText('5分00秒 / 上限 5分00秒');
  await page.getByTestId('standby-toggle').click();
  await expect(state(page)).toHaveAttribute('data-state', 'capped');
  await expect(page.getByTestId('standby-capped')).toContainText('上限に達しました');
  await shot(page, 'an09-standby-capped-412');
  await checkLayout(page, 'standby-capped');
  await page.waitForTimeout(16_000); // past the announcement of the clip
  expect(ws.opened, 'over the cap Transcribe is never opened').toBe(0);
  await expect(state(page)).toHaveAttribute('data-state', 'capped');
  await page.setViewportSize({ width: 360, height: 740 });
  await checkLayout(page, 'standby-capped-360');
  await page.setViewportSize({ width: 412, height: 915 });

  // Settings: change sensitivity, reload, they are still there.
  await page.getByTestId('standby-sens-high').click();
  await page.getByTestId('standby-cap-20').click();
  await expect(page.getByTestId('standby-used')).toContainText('上限 20分00秒');
  await expect(page.getByTestId('standby-capped')).toHaveCount(0);
  await page.reload();
  await goTab(page, 'subs');
  await page.getByTestId('cap-mode-standby').click();
  await expect(page.getByTestId('standby-sens-high')).toBeChecked();
  await expect(page.getByTestId('standby-cap-20')).toBeChecked();
  await expect(page.getByLabel('日本語を声で読み上げる')).not.toBeChecked();

  // Back to 字幕 while standing by: the mic is released.
  await page.getByTestId('standby-sens-medium').click();
  await page.getByTestId('standby-toggle').click();
  await expect(state(page)).toHaveAttribute('data-state', 'waiting');
  expect(await micsOpen(page)).toBe(1);
  await page.getByTestId('cap-mode-subs').click();
  await expect.poll(() => micsOpen(page)).toBe(0);
  await expect(page.getByTestId('cap-toggle')).toBeVisible();
});
