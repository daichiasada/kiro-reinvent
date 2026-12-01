import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { checkLayout, goTab, shot, storeCount } from './helpers';
import { captureHandlers, clipsUsed, command, fakeVoice, handlers, idle, nextTurn, openVoice, press, recordMetrics, say, stateSeq, turns, watchAws, type Net } from './voiceKit';

// US54, US55, US60-US65, US67: re:Voice (/voice/) against production. Each spoken command goes through
// Transcribe Streaming (ja-JP) -> Claude Haiku 4.5 (Converse tool use) -> the operation -> Polly (Kazuha).
// The mic is fed by fakeVoice() (one Polly clip per getUserMedia call, see voiceKit.ts).

const state = (p: Page) => p.getByTestId('voice-state');
const memoCount = (p: Page) => storeCount(p, 'entries');

type Ev = { id: string; title: string; start: string; end: string; type: string; venueId?: string; room?: string };
const bundled: Ev[] = JSON.parse(readFileSync(path.join(import.meta.dirname, '../../web/src/data/events.json'), 'utf8')).events;
const VENUE_SHORT: Record<string, string> = { venetian: 'Venetian', 'caesars-forum': 'Forum', 'caesars-palace': 'Caesars', wynn: 'Wynn', encore: 'Encore', mgm: 'MGM' };

test('US54 次のセッション: 参加予定の次のセッションの日時と会場を読み上げる', async ({ page }) => {
  // The first session (with venue and room) that starts at least 2 h from now, planned through the main app's storage.
  const ev = bundled
    .filter((e) => e.type === 'session' && e.venueId && e.room && +new Date(e.start) > Date.now() + 2 * 3600_000)
    .sort((a, b) => +new Date(a.start) - +new Date(b.start))[0];
  expect(ev, 'a future session exists in the catalog').toBeTruthy();
  await page.goto('/');
  await goTab(page, 'events');
  await expect(page.getByText(/^スタンプ \d+\/\d+$/)).toBeVisible();
  await page.evaluate(async (id) => {
    const db = await new Promise<IDBDatabase>((res, rej) => { const r = indexedDB.open('retranslate'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    await new Promise<void>((res, rej) => {
      const tx = db.transaction('plans', 'readwrite');
      tx.objectStore('plans').put({ eventId: id, status: 'planned', via: 'manual' });
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
    db.close();
  }, ev.id);

  await fakeVoice(page, ['voice-next']);
  const net = watchAws(page);
  await openVoice(page);
  await checkLayout(page, 'voice-idle', { tabbar: false });
  await shot(page, 'v01-idle');
  const turn = await command(page, net, ['voice-next'], 'nextSession');
  // "2026-11-30T09:00:00-08:00" is Las Vegas time, which the app speaks.
  const [, m, d, h, mi] = ev.start.match(/^\d{4}-(\d\d)-(\d\d)T(\d\d):(\d\d)/)!.map(Number);
  expect(turn).toContain('次のセッション');
  expect(turn).toContain(`次は ${m}月${d}日の ${h}時${mi ? `${mi}分` : ''}から`);
  expect(turn).toContain(VENUE_SHORT[ev.venueId!]);
  expect(turn, 'the venue is not said twice').not.toContain(`${VENUE_SHORT[ev.venueId!]} の ${VENUE_SHORT[ev.venueId!]}`);
  expect(net.polly.at(-1)!.text).toContain(`${m}月${d}日`);
  console.log('[US54]', turn);
});

test('US55 フロアマップ: Venetian 2階を画面に出し、位置タブの 2F に深いリンクで移れる', async ({ page }) => {
  await fakeVoice(page, ['voice-floor']);
  const net = watchAws(page);
  await openVoice(page);
  // Listening and thinking screenshots on the way.
  await say(page, 'voice-floor');
  const n = await turns(page).count();
  const since = Date.now();
  await page.getByTestId('voice-mic').click();
  await expect(state(page)).toHaveAttribute('data-state', 'listening');
  await expect(page.getByTestId('voice-mic')).toHaveAttribute('aria-label', '聞き取り中 (タップで止める)');
  await expect(page.getByTestId('voice-partial')).not.toHaveText('ボタンを押して日本語で話してください');
  await shot(page, 'v02-listening');
  await expect(state(page)).toHaveAttribute('data-state', 'thinking', { timeout: 30_000 });
  await expect(state(page)).toHaveText('考え中');
  await shot(page, 'v03-thinking');
  await expect(state(page)).toHaveAttribute('data-state', 'speaking', { timeout: 30_000 });
  await expect(state(page)).toHaveText('話し中');
  await shot(page, 'v04-speaking');
  const turn = await nextTurn(page, n);
  await idle(page);
  expect(turn).toMatch(/フロアマップ/);
  expect(turn).toContain('Venetian 2階 のフロア図を表示しました');
  expect(net.transcribe.length).toBeGreaterThan(0);
  expect(net.haiku.length).toBeGreaterThan(0);
  expect(net.polly.at(-1)!.text).toContain('2階');
  await recordMetrics(page, net, 'openFloor', since);

  const floor = page.getByTestId('voice-floor');
  await expect(floor.getByRole('heading', { name: 'Venetian 2F' })).toBeVisible();
  const img = floor.getByRole('img');
  await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth)).toBeGreaterThan(0);
  await expect(page.getByTestId('voice-floor-open')).toHaveAttribute('href', '/?tab=map&venue=venetian&floor=2');
  await checkLayout(page, 'voice-floor', { tabbar: false });
  await shot(page, 'v07-floor');

  // Deep link into the main app: 位置 tab, Venetian, 2F selected; the query is dropped from the URL.
  await page.getByTestId('voice-floor-open').click();
  await expect(page.getByTestId('nav-more')).toHaveAttribute('aria-current', 'page', { timeout: 30_000 });
  await expect(page.locator('.venue-floors .floor-head')).toContainText('The Venetian');
  await expect(page.locator('.lv-badge')).toHaveText('2F', { timeout: 20_000 });
  await expect(page.getByRole('button', { name: /^2F / })).toHaveAttribute('aria-pressed', 'true');
  expect(new URL(page.url()).search).toBe('');
});

test('US61 聞き返し: 会場が足りないと聞き返し、答えを合わせて実行する', async ({ page }) => {
  await fakeVoice(page, ['voice-unclear', 'voice-unclear-answer']);
  const net = watchAws(page);
  await openVoice(page);
  const since = Date.now();
  await say(page, 'voice-unclear', 'voice-unclear-answer');
  await page.getByTestId('voice-mic').click();
  // Turn 1: the clarify question (spoken), then the mic opens again for the answer.
  await expect(turns(page)).toHaveCount(1, { timeout: 60_000 });
  await expect(turns(page).first()).toContainText('聞き返し');
  const question = (await turns(page).first().innerText()).replace(/\n+/g, ' | ');
  // Turn 2: the answer completes the command.
  await expect(turns(page)).toHaveCount(2, { timeout: 60_000 });
  await idle(page);
  const done = (await turns(page).first().innerText()).replace(/\n+/g, ' | ');
  console.log('[US61]', question, '=>', done);
  expect(done).toContain('フロアマップ');
  expect(done).toContain('Venetian 2階');
  await expect(page.getByTestId('voice-floor')).toBeVisible();
  expect(await clipsUsed(page)).toEqual(['voice-unclear', 'voice-unclear-answer']);
  expect(net.haiku.length, 'interpreted twice (question, then question + answer)').toBe(2);
  expect(net.polly.map((p) => p.text)).toContainEqual(expect.stringMatching(/[?？]/)); // the question was spoken
  expect((await stateSeq(page)).join('>')).toMatch(/listening>thinking>speaking>listening>thinking/);
  await recordMetrics(page, net, 'clarify+openFloor', since);
});

test('US62 アプリへの指示でない発話では何もしない', async ({ page }) => {
  await fakeVoice(page, ['voice-unrelated']);
  const net = watchAws(page);
  await openVoice(page);
  const before = await memoCount(page);
  const turn = await command(page, net, ['voice-unrelated'], 'none');
  expect(turn).toContain('操作なし');
  expect(turn).toContain('アプリへの指示ではないようです');
  expect(await memoCount(page)).toBe(before);
  await expect(page.getByTestId('voice-floor')).toHaveCount(0);
  await expect(page.getByTestId('voice-camera')).toHaveCount(0);
  await expect(page.getByTestId('voice-translate')).toHaveCount(0);
  expect(new URL(page.url()).pathname).toBe('/voice/');
});

test('US63 削除は声の「はい」でだけ実行される (いいえ・無言では消えない)', async ({ page }) => {
  test.setTimeout(240_000);
  await fakeVoice(page, ['voice-memo', 'voice-delete', 'voice-no', 'voice-yes']);
  const net = watchAws(page);
  await openVoice(page);
  const memoTurn = await command(page, net, ['voice-memo'], 'saveMemo');
  expect(memoTurn).toContain('メモを保存');
  await expect.poll(() => memoCount(page)).toBe(1);

  // いいえ: cancelled, kept.
  let since = Date.now();
  let n = await turns(page).count();
  await say(page, 'voice-delete', 'voice-no');
  await page.getByTestId('voice-mic').click();
  await expect(state(page)).toHaveAttribute('data-state', 'confirm', { timeout: 60_000 });
  await expect(state(page)).toHaveText('確認待ち');
  await expect(page.getByTestId('voice-partial')).toHaveText(/はい|いいえ/); // the hint, or the answer being heard
  await shot(page, 'v05-confirm');
  let turn = await nextTurn(page, n);
  await idle(page);
  expect(turn).toContain('最後のメモを削除 (取り消し)');
  expect(turn).toMatch(/いいえ/);
  expect(net.polly.map((p) => p.text)).toContainEqual(expect.stringContaining('よろしいですか'));
  expect(await memoCount(page)).toBe(1);
  await recordMetrics(page, net, 'deleteLastMemo (いいえ)', since);

  // Silence: the confirm listen times out (8 s), cancelled, kept.
  n = await turns(page).count();
  await say(page, 'voice-delete', '');
  await page.getByTestId('voice-mic').click();
  turn = await nextTurn(page, n, 90_000);
  await idle(page);
  expect(turn).toContain('(取り消し)');
  expect(turn).toContain('(返事なし)');
  expect(await memoCount(page)).toBe(1);

  // はい: deleted.
  since = Date.now();
  n = await turns(page).count();
  await say(page, 'voice-delete', 'voice-yes');
  await page.getByTestId('voice-mic').click();
  turn = await nextTurn(page, n);
  await idle(page);
  console.log('[US63]', turn);
  expect(turn).toMatch(/最後のメモを削除 \|/);
  expect(turn).toContain('を削除しました');
  await expect.poll(() => memoCount(page)).toBe(0);
  expect(await clipsUsed(page)).toEqual(['voice-memo', 'voice-delete', 'voice-no', 'voice-delete', '(無音)', 'voice-delete', 'voice-yes']);
  await recordMetrics(page, net, 'deleteLastMemo (はい)', since);
  await shot(page, 'v10-history');
});

test('US60 カメラで説明: 背面カメラの写真を Nova で説明して読み上げ、カメラの履歴に残る', async ({ page }) => {
  await fakeVoice(page, ['voice-explain']);
  const net = watchAws(page);
  await openVoice(page);
  const turn = await command(page, net, ['voice-explain'], 'explainCamera');
  console.log('[US60]', turn);
  expect(turn).toContain('カメラで説明');
  expect(net.nova.length, 'Nova 2 Lite ConverseStream was called').toBeGreaterThan(0);
  const cam = page.getByTestId('voice-camera');
  await expect(page.getByTestId('voice-camera-shot')).toBeVisible();
  await expect(cam).toContainText(/朝食|メニュー|エッグ|ベネディクト|Eggs|Breakfast|アボカド|コーヒー/i);
  expect(net.polly.at(-1)!.text).toMatch(/朝食|メニュー|エッグ|ベネディクト|Eggs|Breakfast|アボカド|コーヒー/i);
  await checkLayout(page, 'voice-camera', { tabbar: false });
  await shot(page, 'v09-camera');

  await page.goto('/');
  await goTab(page, 'cam');
  await page.getByTestId('cam-history-open').click();
  await expect(page.getByRole('dialog', { name: 'カメラの履歴' }).getByTestId('cam-shot').first()).toContainText('AI 解説あり');
});

test('US64 通信エラー: 状態がエラーになり、声と画面で伝え、次の操作はできる', async ({ page }) => {
  await fakeVoice(page, ['voice-next', 'voice-next']);
  const net = watchAws(page);
  await openVoice(page);
  // The intent call fails like a dropped network.
  const converse = /bedrock-runtime\.us-west-2\.amazonaws\.com\/model\/[^/]+\/converse$/;
  await page.route(converse, (r) => r.abort('internetdisconnected'));
  await say(page, 'voice-next');
  await page.getByTestId('voice-mic').click();
  await expect(state(page)).toHaveAttribute('data-state', 'error', { timeout: 60_000 });
  await expect(state(page)).toContainText('エラー: ');
  await expect(page.getByText('うまくいきませんでした')).toBeVisible();
  await expect.poll(() => net.polly.map((p) => p.text).join('|'), { timeout: 30_000 }).toContain('エラーが起きました');
  await expect(page.getByTestId('voice-mic')).toHaveAttribute('aria-label', 'タップして話す');
  console.log('[US64]', await state(page).innerText());
  await shot(page, 'v06-error');
  await page.unroute(converse);

  // Tapping while the error is still being spoken starts a new command right away (the button says タップして話す).
  const turn = await command(page, net, ['voice-next'], 'nextSession (after error)');
  expect(turn).toContain('次のセッション');
  await expect(page.getByText('うまくいきませんでした')).toHaveCount(0);
});

test('US65 イヤホンのボタン: Media Session のハンドラで聞き取りを始め、止められる (実機のボタンではない)', async ({ page }) => {
  await captureHandlers(page);
  await fakeVoice(page, ['voice-next']);
  const net = watchAws(page);
  await openVoice(page);
  await page.getByTestId('voice-headset').click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('voiceHeadset'))).toBe('on');
  await expect.poll(() => handlers(page)).toEqual(['nexttrack', 'pause', 'play', 'previoustrack', 'stop']);
  await expect.poll(() => page.evaluate(() => navigator.mediaSession.playbackState)).toBe('paused');
  await expect.poll(() => page.evaluate(() => navigator.mediaSession.metadata?.artist)).toBe('待機中');

  // Single press while idle arrives as 'play' -> listening; the next press arrives as 'pause' -> stop.
  await say(page, '');
  await press(page, 'play');
  await expect(state(page)).toHaveAttribute('data-state', 'listening');
  await expect.poll(() => page.evaluate(() => navigator.mediaSession.playbackState)).toBe('playing');
  await press(page, 'pause');
  await idle(page, 10_000);
  await expect(turns(page)).toHaveCount(0);

  // A full command from the headset handler.
  const since = Date.now();
  await say(page, 'voice-next');
  await press(page, 'play');
  const turn = await nextTurn(page, 0);
  await idle(page);
  expect(turn).toContain('次のセッション');
  expect(net.polly.length).toBeGreaterThan(0);
  await recordMetrics(page, net, 'nextSession (headset handler)', since);

  // Switch off: handlers removed.
  await page.getByTestId('voice-headset').click();
  await expect.poll(() => handlers(page)).toEqual([]);
});

// Review v1 item 8: with no report open in the メモ tab (back on the report list), 「最後のメモを消して」 uses
// the newest entry of the most recently updated report, like 「メモ、…」 saves into a report.
test('US72 削除: メモの一覧に戻っていても、いちばん新しいメモを確認してから消す', async ({ page }) => {
  test.setTimeout(180_000);
  await fakeVoice(page, ['voice-memo', 'voice-delete', 'voice-yes']);
  const net = watchAws(page);
  await openVoice(page);
  expect(await command(page, net, ['voice-memo'], 'saveMemo')).toContain('メモを保存');
  const before = await memoCount(page);

  // The main app's メモ tab: back to the report list (this clears currentReportId).
  await page.goto('/');
  await goTab(page, 'memo');
  await page.getByTestId('memo-back').click();
  await expect(page.getByRole('list', { name: 'メモ一覧' })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('currentReportId'))).toBeNull();

  await openVoice(page);
  const n = await turns(page).count();
  await say(page, 'voice-delete', 'voice-yes');
  await page.getByTestId('voice-mic').click();
  const turn = await nextTurn(page, n);
  await idle(page);
  console.log('[US72]', turn);
  // Transcribe writes the product name either way (AgentCore / エージェントコア).
  expect(turn).toMatch(/最後のメモ「(AgentCore|エージェントコア).*」を削除しました/);
  expect(net.polly.map((p) => p.text)).toContainEqual(expect.stringMatching(/(AgentCore|エージェントコア).*よろしいですか/));
  await expect.poll(() => memoCount(page)).toBe(before - 1);
});
