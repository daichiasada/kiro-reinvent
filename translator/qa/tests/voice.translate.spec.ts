import { expect, test, type Page, type WebSocketRoute } from '@playwright/test';
import { checkLayout, liveTracks, shot, trackMedia } from './helpers';
import { captureHandlers, clipsUsed, fakeVoice, idle, metadataBuilt, nextTurn, openVoice, playNow, press, recordMetrics, say, turns, watchAws } from './voiceKit';

const NOVA_MICRO = /bedrock-runtime\.us-west-2\.amazonaws\.com\/model\/us\.amazon\.nova-micro[^/]*\/converse-stream/;
const TRANSCRIBE_WS = /transcribestreaming\.us-west-2\.amazonaws\.com/;

/** Opens re:Voice and starts translation mode with 「翻訳スタート」; the English stream hears voice-en first. */
async function startTranslate(page: Page, after: string[] = []) {
  await openVoice(page);
  await say(page, 'voice-translate', 'voice-en', ...after);
  await page.getByTestId('voice-mic').click();
  expect(await nextTurn(page, 0)).toContain('翻訳を開始');
  await expect(page.getByTestId('voice-translate')).toBeVisible({ timeout: 60_000 });
  const lines = page.getByTestId('voice-translate-lines');
  await expect(lines).toContainText(/基調講演|キーノート/, { timeout: 60_000 });
  return lines;
}

/** English lines (lang en-US) of the newest 会話 history session in IndexedDB. */
const historyEnglish = (page: Page) =>
  page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((res, rej) => { const r = indexedDB.open('retranslate'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const all = await new Promise<{ startedAt: number; items: { lang: string; original: string }[] }[]>((res, rej) => {
      const q = db.transaction('convSessions').objectStore('convSessions').getAll();
      q.onsuccess = () => res(q.result);
      q.onerror = () => rej(q.error);
    });
    db.close();
    const s = all.sort((a, b) => b.startedAt - a.startedAt)[0];
    return (s?.items ?? []).filter((i) => i.lang === 'en-US').map((i) => i.original);
  });

// US56, US57, US65b: translation mode and the user's own reply.
// Mic order: (1) the command 翻訳スタート, (2) the English stream of the mode, which hears the other person,
// (3) and (4) the user's Japanese replies (screen button, then the headset handler).
test('US56/US57 翻訳モード: 相手の英語を日本語で読み上げ、自分の返事は英文とカタカナで画面に出す (読み上げない)', async ({ page }) => {
  test.setTimeout(240_000);
  await captureHandlers(page);
  await fakeVoice(page, ['voice-translate', 'voice-en', 'voice-reply']);
  await trackMedia(page);
  const net = watchAws(page);
  await openVoice(page);
  await page.getByTestId('voice-headset').click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('voiceHeadset'))).toBe('on');

  const since = Date.now();
  await say(page, 'voice-translate', 'voice-en', 'voice-reply', 'voice-reply');
  await page.getByTestId('voice-mic').click();
  const turn = await nextTurn(page, 0);
  expect(turn).toContain('翻訳を開始');
  const panel = page.getByTestId('voice-translate');
  await expect(panel).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('voice-state')).toHaveText('聞き取り中 (翻訳モード)');
  await expect(page.getByTestId('voice-mic')).toHaveAttribute('aria-label', '聞き取り中 (タップで止める)');

  // The other person's English -> Japanese on screen and in the earphones (Polly, Kazuha).
  const lines = page.getByTestId('voice-translate-lines');
  await expect(lines).toContainText(/keynote/i, { timeout: 60_000 });
  await expect(lines).toContainText(/基調講演|キーノート/, { timeout: 30_000 });
  const ja = (await lines.getByRole('listitem').first().innerText()).split('\n')[0];
  await expect.poll(() => net.polly.some((p) => p.voice === 'Kazuha' && p.text.length > 1 && ja.includes(p.text)), { timeout: 30_000 }).toBe(true);
  expect(net.transcribe).toEqual(['ja-JP', 'en-US']);
  await checkLayout(page, 'voice-translate', { tabbar: false });

  // Reply with the screen button: Japanese -> English (large) + katakana. Nothing is spoken.
  await page.waitForTimeout(3000); // let the translation finish playing
  const pollyBefore = net.polly.length;
  const haikuBefore = net.haiku.length;
  await page.getByTestId('voice-reply-start').click();
  await expect(page.getByTestId('voice-state')).toHaveText('聞き取り中 (返事を日本語で)');
  const en = page.getByTestId('voice-reply-en');
  await expect(en).toHaveText(/keynote|venue|where/i, { timeout: 60_000 });
  await expect(page.getByTestId('voice-reply-kana')).toHaveText(/[ァ-ヶー]{2,}/, { timeout: 30_000 });
  await expect(page.getByTestId('voice-reply')).toContainText(/基調講演/);
  expect(net.haiku.length, 'the katakana reading comes from Haiku 4.5').toBeGreaterThan(haikuBefore);
  await page.waitForTimeout(1500);
  expect(net.polly.length, 'the reply is not spoken by the app').toBe(pollyBefore);
  const english = await en.innerText();
  // The reading follows the English word order, one katakana word per English word (no answer, no reordering).
  const kana = await page.getByTestId('voice-reply-kana').innerText();
  expect(kana).not.toMatch(/[一-龯]/);
  expect(Math.abs(kana.split(/\s+/).length - english.split(/\s+/).length)).toBeLessThanOrEqual(2);
  console.log('[US57]', english, '/', await page.getByTestId('voice-reply-kana').innerText());
  await checkLayout(page, 'voice-reply', { tabbar: false });
  await shot(page, 'v08-translate');

  // 発音を聞く: the English is played to the user only (Polly, Joanna).
  await page.getByTestId('voice-reply-play').click();
  await expect.poll(() => net.polly.at(-1)?.voice).toBe('Joanna');
  expect(net.polly.at(-1)!.text).toBe(english);

  // Headset single press in translation mode = reply (captured handler, not a real button).
  await page.waitForTimeout(3000);
  await press(page, 'play');
  await expect(page.getByTestId('voice-state')).toHaveText('聞き取り中 (返事を日本語で)');
  await expect(page.getByTestId('voice-state')).toHaveText('聞き取り中 (翻訳モード)', { timeout: 60_000 });
  await expect(en).toHaveText(/keynote|venue|where/i, { timeout: 30_000 });
  expect(await clipsUsed(page)).toEqual(['voice-translate', 'voice-en', 'voice-reply', 'voice-reply']);
  // Review v1 item 6: the media notification is rebuilt only when its label changes, not on every partial.
  const built = await metadataBuilt(page);
  console.log('[US57] MediaMetadata built:', built.join(' > '));
  expect(built.filter((a, i) => i > 0 && a === built[i - 1]), 'no notification rebuild with the same label').toEqual([]);

  // Double press (nexttrack) ends translation mode and releases the mic.
  await press(page, 'nexttrack');
  await idle(page, 15_000);
  await expect(panel).toHaveCount(0);
  await expect.poll(() => liveTracks(page)).toEqual([]);
  await recordMetrics(page, net, 'translate mode (1 line, 2 replies)', since);

  // Both directions are in the main app's 会話 history.
  await page.goto('/');
  await page.getByTestId('conv-history-open').click();
  const sheet = page.getByRole('dialog', { name: '会話の履歴' });
  const session = sheet.getByTestId('conv-session').first();
  // 1 English line (Transcribe may split it into 2) + 2 replies.
  await expect(session).toContainText(/[34] 件/);
  await session.click();
  const detail = sheet.getByTestId('conv-detail');
  await expect(detail).toContainText(/keynote/i);
  await expect(detail).toContainText('基調講演の会場はどこですか');
  expect(await detail.getByTestId('conv-line').count()).toBeGreaterThanOrEqual(3);
});

// Review v1 item 1: after the reply card appears, the English stream is open again (the other person may
// answer). When the user reads the card aloud, Transcribe hears that English; it must not be translated,
// spoken back or saved as the other person's line. voice-reply-en.wav is the card's English (Joanna) and is
// played into the open English stream, like the user's voice reaching the same mic.
test('US69 翻訳モード: 自分の返事の英文を声に出して読んでも、相手の発話として訳さない・読み上げない・履歴に入れない', async ({ page }) => {
  test.setTimeout(240_000);
  await fakeVoice(page, ['voice-translate', 'voice-en', 'voice-reply', 'voice-reply-en']);
  const net = watchAws(page);
  // What Transcribe sends back on the English stream (event-stream frames; the transcript JSON is readable text).
  const heardEn: string[] = [];
  page.on('websocket', (ws) => {
    if (TRANSCRIBE_WS.test(ws.url()) && ws.url().includes('language-code=en-US')) {
      ws.on('framereceived', (f) => heardEn.push(typeof f.payload === 'string' ? f.payload : f.payload.toString('latin1')));
    }
  });
  const lines = await startTranslate(page, ['voice-reply']);
  const items = lines.getByRole('listitem');
  const kazuha = () => net.polly.filter((p) => p.voice === 'Kazuha').length;

  await page.waitForTimeout(3000); // the translation finishes playing (the English capture is muted meanwhile)
  await page.getByTestId('voice-reply-start').click();
  const card = page.getByTestId('voice-reply-en');
  await expect(card).toHaveText(/keynote/i, { timeout: 60_000 });
  const english = await card.innerText();
  console.log('[US69] reply card:', english);
  await expect(page.getByTestId('voice-state')).toHaveText('聞き取り中 (翻訳モード)');
  const n0 = await items.count();
  const k0 = kazuha();

  // The user reads the card aloud: heard by Transcribe, dropped by the app.
  expect(await playNow(page, 'voice-reply-en'), 'one open mic: the English stream').toBe(1);
  // Transcribe did hear it (so the app, not the mic, dropped it).
  await expect.poll(() => heardEn.some((f) => /"IsPartial":false[^]*address be held|address be held[^]*"IsPartial":false/i.test(f)), { timeout: 30_000 }).toBe(true);
  // Review v2: the dropped line stays visible, dimmed and marked, so a wrong guess is not silent.
  const echoLine = page.getByTestId('voice-echo-line');
  await expect(echoLine.last()).toContainText(/address be held/i, { timeout: 30_000 });
  await expect(echoLine.last()).toContainText('返事の読み上げと判断');
  await page.waitForTimeout(8000);
  expect(await items.count(), 'only the dimmed echo line was added').toBe(n0 + 1);
  expect(await echoLine.count()).toBe(1);
  expect(kazuha(), 'nothing spoken back in Japanese').toBe(k0);

  // Control: the other person speaking again in the same stream is still translated and spoken.
  expect(await playNow(page, 'voice-en')).toBe(1);
  await expect.poll(() => items.count(), { timeout: 60_000 }).toBeGreaterThan(n0);
  await expect.poll(kazuha, { timeout: 30_000 }).toBeGreaterThan(k0);

  await page.getByTestId('voice-mic').click();
  await idle(page, 15_000);
  const en = await historyEnglish(page);
  console.log('[US69] history en-US:', en);
  expect(en.length, 'the other person twice').toBeGreaterThanOrEqual(2);
  expect(en.filter((t) => /address be held/i.test(t)), 'the user reading the card is not saved as partner speech').toEqual([]);
});

// Review v2: the user reads the card aloud and the other person answers right away ("At the Venetian,
// level two."). Whether Transcribe makes one segment or two, the partner's answer is translated, spoken
// and saved; at most the read-aloud part alone is dimmed.
test('US73 翻訳モード: 返事の読み上げの直後に相手が答えても、相手の答えは訳して読み上げ履歴に残す', async ({ page }) => {
  test.setTimeout(240_000);
  await fakeVoice(page, ['voice-translate', 'voice-en', 'voice-reply', 'voice-reply-en-answer']);
  const net = watchAws(page);
  const lines = await startTranslate(page, ['voice-reply']);
  const items = lines.getByRole('listitem');
  const kazuha = () => net.polly.filter((p) => p.voice === 'Kazuha').length;

  await page.waitForTimeout(3000);
  await page.getByTestId('voice-reply-start').click();
  await expect(page.getByTestId('voice-reply-en')).toHaveText(/keynote/i, { timeout: 60_000 });
  console.log('[US73] reply card:', await page.getByTestId('voice-reply-en').innerText());
  await expect(page.getByTestId('voice-state')).toHaveText('聞き取り中 (翻訳モード)');
  const k0 = kazuha();

  expect(await playNow(page, 'voice-reply-en-answer'), 'one open mic: the English stream').toBe(1);
  const answer = lines.getByRole('listitem').filter({ hasText: /Venetian/i }).filter({ hasNot: page.getByTestId('voice-echo-line') });
  await expect(answer.last()).toContainText(/ベネチアン|ヴェネチアン|Venetian/, { timeout: 60_000 });
  await expect(page.getByTestId('voice-echo-line').filter({ hasText: /Venetian/i })).toHaveCount(0);
  await expect.poll(kazuha, { timeout: 30_000 }).toBeGreaterThan(k0);
  console.log('[US73] lines:', (await items.allInnerTexts()).join(' / '));

  await page.getByTestId('voice-mic').click();
  await idle(page, 15_000);
  const en = await historyEnglish(page);
  console.log('[US73] history en-US:', en);
  expect(en.some((t) => /Venetian/i.test(t)), 'the partner answer is saved').toBe(true);
});

// Review v1 item 2: the English stream drops (closed from the route, like a network loss) and every
// reconnect fails because the mic is gone ('!fail' = getUserMedia NotFoundError, e.g. the headset was
// unplugged). The mode retries 3 times (1 s, 2 s, 4 s), then stops and says so by voice and on screen.
test('US70 翻訳モード: 音声認識につながらなくなったら、再接続のあと声と画面で翻訳が止まったと伝える', async ({ page }) => {
  test.setTimeout(180_000);
  const sockets: WebSocketRoute[] = [];
  await page.routeWebSocket(TRANSCRIBE_WS, (ws) => {
    ws.connectToServer();
    sockets.push(ws);
  });
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await fakeVoice(page, ['voice-translate', 'voice-en']);
  await trackMedia(page);
  const net = watchAws(page);
  await startTranslate(page, ['!fail', '!fail', '!fail']);
  expect(sockets.length, 'ja-JP command + en-US stream').toBe(2);

  await sockets[1].close({ code: 1011, reason: 'qa: network lost' });
  const state = page.getByTestId('voice-state');
  await expect(state).toHaveAttribute('data-state', 'error', { timeout: 30_000 });
  await expect(state).toContainText('翻訳が止まりました');
  await expect(page.getByText('うまくいきませんでした')).toBeVisible();
  await expect(page.getByTestId('voice-translate')).toHaveCount(0);
  await expect.poll(() => net.polly.map((p) => p.text).join('|'), { timeout: 30_000 }).toContain('翻訳が止まりました');
  await expect(turns(page).first()).toContainText('翻訳を停止');
  expect(await clipsUsed(page)).toEqual(['voice-translate', 'voice-en', '!fail', '!fail', '!fail']);
  await expect.poll(() => liveTracks(page)).toEqual([]);
  expect(pageErrors, 'no unhandled error or rejection').toEqual([]);
  await expect(page.getByTestId('voice-mic')).toHaveAttribute('aria-label', 'タップして話す');
  console.log('[US70]', await state.innerText());
});

// Review v1 item 4: a forgotten translation mode stops by itself after 10 minutes without English or a reply.
// page.clock fakes the timers; fastForward jumps 10.5 minutes (the Transcribe stream itself is real).
test('US71 翻訳モード: 10 分間英語も返事もないと自動で止まり、声で知らせてマイクを閉じる', async ({ page }) => {
  test.setTimeout(180_000);
  await page.clock.install();
  await fakeVoice(page, ['voice-translate', 'voice-en']);
  await trackMedia(page);
  const net = watchAws(page);
  await startTranslate(page);
  await page.waitForTimeout(3000);
  await page.clock.fastForward('09:00');
  await page.waitForTimeout(1000);
  await expect(page.getByTestId('voice-translate'), 'still on before 10 minutes').toBeVisible();
  await page.clock.fastForward('01:30');
  await idle(page, 30_000);
  await expect(page.getByTestId('voice-translate')).toHaveCount(0);
  await expect(turns(page).first()).toContainText('英語が 10 分間聞こえなかったので、翻訳を止めました。');
  await expect.poll(() => liveTracks(page)).toEqual([]);
  // The notice is spoken through Polly; the request is signed with the faked clock, so only the request is checked.
  await expect.poll(() => net.polly.some((p) => p.text.includes('10 分間聞こえなかった')), { timeout: 30_000 }).toBe(true);
});

// Earphone switch: off by default (the mic is muted while the app speaks), persisted in localStorage.
test('US74 翻訳モード: イヤホン使用中のスイッチは初期オフで、オンにすると保存され次回も残る', async ({ page }) => {
  test.setTimeout(240_000);
  await fakeVoice(page, ['voice-translate', 'voice-en']);
  await startTranslate(page);
  const sw = page.getByRole('switch', { name: /イヤホン使用中/ });
  await expect(sw).not.toBeChecked();
  expect(await page.evaluate(() => localStorage.getItem('voiceEarphone'))).toBeNull();
  await sw.click();
  await expect(sw).toBeChecked();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('voiceEarphone'))).toBe('on');
  await checkLayout(page, 'voice-translate', { tabbar: false });
  await page.getByTestId('voice-translate-stop').click();
  await idle(page, 15_000);
  await page.reload();
  await page.getByTestId('voice-mic').waitFor();
  expect(await page.evaluate(() => localStorage.getItem('voiceEarphone'))).toBe('on');
  await page.evaluate(() => localStorage.removeItem('voiceEarphone'));
});

// US79: speed switch. Default バランス (Nova Micro), 速さ優先 persists and uses Amazon Translate only.
test('US79 翻訳モード: 通訳の速さは初期がバランスで、速さ優先に切り替えると保存され、Amazon Translate だけで訳す', async ({ page }) => {
  test.setTimeout(300_000);
  await fakeVoice(page, ['voice-translate', 'voice-en']);
  const net = { nova: [] as string[] };
  page.on('request', (r) => { if (NOVA_MICRO.test(r.url())) net.nova.push(r.url()); });
  const translateCalls: string[] = [];
  page.on('request', (r) => { if (/translate\.us-west-2\.amazonaws\.com/.test(r.url()) && r.method() === 'POST') translateCalls.push(r.url()); });
  await startTranslate(page);
  const speed = page.getByTestId('voice-speed');
  await expect(speed.getByRole('radio', { name: 'バランス' })).toBeChecked();
  expect(await page.evaluate(() => localStorage.getItem('voiceSpeed'))).toBeNull();
  expect(net.nova.length).toBeGreaterThan(0);
  await speed.getByText('速さ優先').click();
  await expect(speed.getByRole('radio', { name: '速さ優先' })).toBeChecked();
  await expect(page.getByTestId('voice-speed-hint')).toContainText('誤訳');
  await expect.poll(() => page.evaluate(() => localStorage.getItem('voiceSpeed'))).toBe('fast');
  await checkLayout(page, 'voice-translate-speed', { tabbar: false });
  await page.getByTestId('voice-translate-stop').click();
  await idle(page, 15_000);

  // New session with the saved setting: the English goes through Amazon Translate, not Nova Micro.
  await page.reload();
  await page.getByTestId('voice-mic').waitFor();
  net.nova.length = 0;
  translateCalls.length = 0;
  await startTranslate(page);
  await expect(page.getByTestId('voice-speed').getByRole('radio', { name: '速さ優先' })).toBeChecked();
  expect(net.nova).toHaveLength(0);
  expect(translateCalls.length).toBeGreaterThan(0);
  await page.getByTestId('voice-translate-stop').click();
  await idle(page, 15_000);
  await page.evaluate(() => localStorage.removeItem('voiceSpeed'));
});
