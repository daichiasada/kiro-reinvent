import { expect, test, type Page } from '@playwright/test';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fakeVoice, nextTurn, openVoice, say, watchAws } from './voiceKit';
import { TERMS, toSsml } from '../../web/src/sim/glossary';

// Simultaneous-interpretation pipeline of re:Voice translate mode (phrase-level Japanese audio, glossary,
// earphone switch, LLM fallback, Polly SSML for every glossary term). Production, Chrome fake mic.
// Not covered here: a real phone, Bluetooth earphones, listening to the audio itself.

const NOVA_MICRO = /bedrock-runtime\.us-west-2\.amazonaws\.com\/model\/us\.amazon\.nova-micro[^/]*\/converse-stream/;
const timeline: { leadMs: number; sentences: { startMs: number; endMs: number }[] } = JSON.parse(
  readFileSync(path.join(import.meta.dirname, '../media/latency-en.json'), 'utf8'),
);
const speechMs = timeline.sentences.at(-1)!.endMs;

interface Probe {
  speechT0: number | null;
  out: { at: number; dur: number }[];
  frames: { t: number; silent: boolean }[];
}

/** Records Japanese playback (Web Audio sources not feeding the fake mic) and whether each mic frame sent to Transcribe is silence. */
async function probe(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __p: Probe };
    w.__p = { speechT0: null, out: [], frames: [] };
    const origConnect = AudioNode.prototype.connect as (...a: unknown[]) => unknown;
    AudioNode.prototype.connect = function (this: AudioNode, ...a: unknown[]) {
      if (a[0] instanceof MediaStreamAudioDestinationNode) (this as unknown as { __mic: boolean }).__mic = true;
      return origConnect.apply(this, a);
    } as typeof AudioNode.prototype.connect;
    const origStart = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (this: AudioBufferSourceNode, when?: number, ...rest: number[]) {
      const ctx = this.context as AudioContext;
      const at = Date.now() + Math.max(0, ((when ?? 0) - ctx.currentTime) * 1000);
      const buf = this.buffer;
      if ((this as unknown as { __mic?: boolean }).__mic) {
        if (buf && buf.duration > 20 && w.__p.speechT0 === null) w.__p.speechT0 = at;
      } else if (buf) w.__p.out.push({ at, dur: buf.duration * 1000 });
      return origStart.call(this, when, ...rest);
    };
    const origSend = WebSocket.prototype.send;
    WebSocket.prototype.send = function (this: WebSocket, data: unknown) {
      if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
        const b = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        if (b.length > 1000) w.__p.frames.push({ t: Date.now(), silent: b.subarray(b.length - 1000).filter((x) => x === 0).length > 950 });
      }
      return origSend.call(this, data as never);
    };
  });
}

const getProbe = (page: Page) => page.evaluate(() => (window as unknown as { __p: Probe }).__p);

async function startLong(page: Page) {
  await probe(page);
  await fakeVoice(page, ['voice-translate', 'latency-en']);
  const net = watchAws(page);
  await openVoice(page);
  await say(page, 'voice-translate', 'latency-en');
  await page.getByTestId('voice-mic').click();
  expect(await nextTurn(page, 0)).toContain('翻訳を開始');
  await expect(page.getByTestId('voice-translate')).toBeVisible({ timeout: 60_000 });
  await expect.poll(async () => (await getProbe(page)).speechT0, { timeout: 30_000 }).not.toBeNull();
  return net;
}

test('US75 翻訳モード: 英語を話し終える前に日本語の音声が始まり、固有名詞は英字のまま出る', async ({ page }) => {
  test.setTimeout(240_000);
  // Earphone on: with it off the mic is muted while Japanese plays (by design, US76), so the English
  // spoken then (Bedrock, Kiro, Lambda in this clip) never reaches Transcribe and cannot be counted here.
  await page.addInitScript(() => localStorage.setItem('voiceEarphone', 'on'));
  const net = await startLong(page);
  const speechT0 = (await getProbe(page)).speechT0! + timeline.leadMs;
  const speechEnd = speechT0 + speechMs;
  await expect.poll(async () => (await getProbe(page)).out.length, { timeout: 90_000 }).toBeGreaterThan(0);
  // The view keeps only the last lines, so collect everything it showed during the run (a name shown once counts).
  let shown = '';
  await expect.poll(async () => {
    const t = await page.getByTestId('voice-translate-lines').innerText().catch(() => '');
    for (const l of t.split('\n')) if (l && !shown.includes(l)) shown += l + '\n';
    return Date.now();
  }, { timeout: 90_000, intervals: [700] }).toBeGreaterThan(speechEnd + 8_000);
  const p = await getProbe(page);
  const first = p.out.map((o) => o.at).sort((a, b) => a - b)[0];
  console.log('[US75] first Japanese audio from speech start ms:', Math.round(first - speechT0), 'speech length ms:', speechMs);
  expect(first, 'Japanese audio starts before the English speech ends').toBeLessThan(speechEnd);
  const spoken = net.polly.filter((x) => x.voice === 'Kazuha').map((x) => x.text).join('\n');
  expect(spoken.length).toBeGreaterThan(0);
  const kept = ['AgentCore', 'Bedrock', 'Kiro', 'Lambda', 're:Invent'].filter((n) => shown.includes(n));
  console.log('[US75] proper nouns shown in Latin:', kept.join(','), '\n' + shown);
  expect(kept.length, 'glossary names stay in Latin letters on screen').toBeGreaterThanOrEqual(3);
  await page.getByTestId('voice-translate-stop').click();
});

for (const earphone of [true, false]) {
  test(`US76 翻訳モード: イヤホン${earphone ? 'オン' : 'オフ'}のとき、日本語を読み上げている間${earphone ? 'も英語を送り続ける' : 'は聞き取りを止める'}`, async ({ page }) => {
    test.setTimeout(240_000);
    if (earphone) await page.addInitScript(() => localStorage.setItem('voiceEarphone', 'on'));
    await startLong(page);
    const speechT0 = (await getProbe(page)).speechT0! + timeline.leadMs;
    await expect.poll(async () => (await getProbe(page)).out.length, { timeout: 90_000 }).toBeGreaterThan(2);
    await expect.poll(() => Date.now(), { timeout: 90_000, intervals: [1000] }).toBeGreaterThan(speechT0 + 20_000);
    const p = await getProbe(page);
    // Frames sent while Japanese audio plays and the English clip is still speaking (inside the playback, 600 ms margins).
    // Chunks of one phrase are scheduled back to back, so merge them into playback spans first.
    const spans: { a: number; b: number }[] = [];
    for (const o of [...p.out].sort((x, y) => x.at - y.at)) {
      const last = spans.at(-1);
      if (last && o.at <= last.b + 300) last.b = Math.max(last.b, o.at + o.dur);
      else spans.push({ a: o.at, b: o.at + o.dur });
    }
    const during = p.frames.filter((f) => f.t < speechT0 + speechMs - 1500 && spans.some((s) => f.t > s.a + 600 && f.t < s.b - 600));
    const voiced = during.filter((f) => !f.silent).length;
    console.log(`[US76] earphone=${earphone} frames during Japanese playback: ${during.length}, with sound: ${voiced}`);
    expect(during.length).toBeGreaterThan(5);
    if (earphone) expect(voiced).toBeGreaterThan(5);
    else expect(voiced).toBe(0);
    await page.getByTestId('voice-translate-stop').click();
  });
}

test('US77 翻訳モード: 翻訳の LLM (Nova Micro) が失敗しても Amazon Translate に切り替わり、日本語の文字と音声が出る', async ({ page }) => {
  test.setTimeout(240_000);
  await probe(page);
  const st = { nova: 0, translate: 0 };
  page.on('request', (r) => {
    if (NOVA_MICRO.test(r.url())) st.nova++;
    if (/translate\.us-west-2\.amazonaws\.com/.test(r.url())) st.translate++;
  });
  await page.route(NOVA_MICRO, (route) => route.abort());
  await fakeVoice(page, ['voice-translate', 'voice-en']);
  const net = watchAws(page);
  await openVoice(page);
  await say(page, 'voice-translate', 'voice-en');
  await page.getByTestId('voice-mic').click();
  expect(await nextTurn(page, 0)).toContain('翻訳を開始');
  await expect(page.getByTestId('voice-translate-lines')).toContainText(/基調講演|キーノート/, { timeout: 60_000 });
  await expect.poll(async () => (await getProbe(page)).out.length, { timeout: 30_000 }).toBeGreaterThan(0);
  expect(st.nova).toBeGreaterThan(0);
  expect(st.translate).toBeGreaterThan(0);
  expect(net.polly.some((p) => p.voice === 'Kazuha')).toBe(true);
});

test('US78 読み上げの SSML: 用語集の全語が Polly (Kazuha) でエラーにならない', async () => {
  test.setTimeout(120_000);
  const req = createRequire(path.join(import.meta.dirname, '../../web/package.json'));
  const { PollyClient, SynthesizeSpeechCommand } = req('@aws-sdk/client-polly');
  const polly = new PollyClient({ region: 'us-west-2' });
  const failures: string[] = [];
  for (const t of TERMS) {
    for (const rate of [110, 140]) {
      const ssml = toSsml(`${t.name}を使って新しい機能を発表しました。`, rate);
      try {
        const r = await polly.send(new SynthesizeSpeechCommand({ Text: ssml, TextType: 'ssml', VoiceId: 'Kazuha', Engine: 'neural', OutputFormat: 'pcm', SampleRate: '16000', LanguageCode: 'ja-JP' }));
        const bytes = await r.AudioStream.transformToByteArray();
        if (bytes.length < 3000) failures.push(`${t.name}@${rate}: short audio ${bytes.length}`);
      } catch (e) {
        failures.push(`${t.name}@${rate}: ${(e as Error).message}`);
      }
    }
  }
  expect(failures).toEqual([]);
});
