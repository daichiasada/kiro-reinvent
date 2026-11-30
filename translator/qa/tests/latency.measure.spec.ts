import { expect, test, type Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fakeVoice, nextTurn, openVoice, say, watchAws } from './voiceKit';

// Latency measurement of re:Voice translate mode (English speech -> Japanese speech), on production.
// The English clip (media/latency-en.wav, timeline in latency-en.json) is played in real time into the
// fake mic. Japanese audio is detected in the page by patching HTMLAudioElement.play (the mp3 queue of
// lib/tts.ts) and AudioBufferSourceNode.start (the Web Audio player of the new pipeline), so the same
// spec measures before and after. Output file: LATENCY_OUT (default latency-before.json).
// A real Android phone and Bluetooth earphones are NOT measured (no device in this environment).

const RUNS = Number(process.env.LATENCY_RUNS ?? 3);
const OUT = path.join(import.meta.dirname, '..', process.env.LATENCY_OUT ?? 'latency-before.json');
const timeline: { leadMs: number; sentences: { text: string; startMs: number; endMs: number }[] } = JSON.parse(
  readFileSync(path.join(import.meta.dirname, '../media/latency-en.json'), 'utf8'),
);
const speechMs = timeline.sentences.at(-1)!.endMs;

/** Proper nouns the pipeline must keep, in any of the forms a good Japanese output may use. */
const TERMS: [string, RegExp][] = [
  ['AgentCore', /Agent\s?Core|エージェントコア|エージェント・コア/i],
  ['Bedrock', /Bedrock|ベッドロック|ベドロック/i],
  ['Kiro', /Kiro|キロ|キーロ/i],
  ['re:Invent', /re:?\s?Invent|リインベント|リ・インベント|リ:インベント/i],
  ['Lambda', /Lambda|ラムダ/i],
  ['S3', /\bS3\b|エスサン|S３/i],
];

interface Play { t: number; src: string; durMs?: number; endT?: number }
interface Probe { speechT0: number | null; plays: Play[] }

async function probe(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __lat: Probe };
    w.__lat = { speechT0: null, plays: [] };
    const origPlay = HTMLAudioElement.prototype.play;
    HTMLAudioElement.prototype.play = function (this: HTMLAudioElement) {
      const rec: Play = { t: Date.now(), src: 'audio-element' };
      w.__lat.plays.push(rec);
      this.addEventListener('loadedmetadata', () => { rec.durMs = this.duration * 1000; }, { once: true });
      this.addEventListener('ended', () => { rec.endT = Date.now(); }, { once: true });
      return origPlay.call(this);
    };
    // Sources feeding the fake microphone (MediaStreamAudioDestinationNode) are the English input, not output.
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
        if (buf && buf.duration > 20 && w.__lat.speechT0 === null) w.__lat.speechT0 = at;
      } else if (buf) {
        // Japanese playback of the new pipeline: PCM chunks scheduled on a playback context.
        w.__lat.plays.push({ t: at, src: 'web-audio', durMs: buf.duration * 1000, endT: at + buf.duration * 1000 });
      }
      return origStart.call(this, when, ...rest);
    };
  });
}

const median = (a: number[]) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return Math.round(s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2);
};

const results: Record<string, unknown>[] = [];

for (let run = 1; run <= RUNS; run++) {
  test(`latency run ${run}: 英語音声から日本語音声が始まるまで`, async ({ page }) => {
    test.setTimeout(240_000);
    await probe(page);
    await fakeVoice(page, ['voice-translate', 'latency-en']);
    const net = watchAws(page);
    await openVoice(page);
    await say(page, 'voice-translate', 'latency-en');
    await page.getByTestId('voice-mic').click();
    expect(await nextTurn(page, 0)).toContain('翻訳を開始');
    await expect(page.getByTestId('voice-translate')).toBeVisible({ timeout: 60_000 });

    const lat = () => page.evaluate(() => (window as unknown as { __lat: Probe }).__lat);
    await expect.poll(async () => (await lat()).speechT0, { timeout: 30_000 }).not.toBeNull();
    const speechT0 = (await lat()).speechT0! + timeline.leadMs;

    // Wait until the speech is over, then until no Japanese audio has started for 12 s (and none is playing).
    let lastCount = -1;
    let lastChange = Date.now();
    await expect
      .poll(
        async () => {
          const l = await lat();
          if (l.plays.length !== lastCount) {
            lastCount = l.plays.length;
            lastChange = Date.now();
          }
          const playing = l.plays.some((p) => p.src === 'audio-element' && !p.endT && Date.now() - p.t < 30_000);
          return Date.now() > speechT0 + speechMs + 6_000 && !playing && Date.now() - lastChange > 12_000;
        },
        { timeout: 200_000, intervals: [1000] },
      )
      .toBe(true);

    const l = await lat();
    const plays = l.plays.filter((p) => p.t > speechT0 - 2000).sort((a, b) => a.t - b.t);
    const shown = await page.getByTestId('voice-translate-lines').innerText().catch(() => '');
    const spoken = net.polly.filter((p) => p.voice === 'Kazuha').map((p) => p.text);
    const jaAll = `${shown}\n${spoken.join('\n')}`;
    const terms = Object.fromEntries(TERMS.map(([n, re]) => [n, re.test(jaAll)]));

    // Lag of each Japanese utterance behind the END of the English sentence it belongs to (by order when the
    // counts match, else by the nearest sentence end before the utterance starts).
    const sentenceEnds = timeline.sentences.map((s) => speechT0 + s.endMs);
    const perPlay = plays.map((p, i) => {
      const k = plays.length === sentenceEnds.length ? i : sentenceEnds.filter((e) => e <= p.t).length - 1;
      return { start: p.t - speechT0, lagAfterSentenceEnd: k >= 0 ? p.t - sentenceEnds[k] : null, sentence: k };
    });
    const lags = perPlay.map((p) => p.lagAfterSentenceEnd).filter((v): v is number => v !== null);
    const lastEnd = Math.max(...plays.map((p) => p.endT ?? p.t + (p.durMs ?? 0)), 0);
    const r = {
      run,
      speechMs,
      japaneseUtterances: plays.length,
      pollyCalls: spoken.length,
      firstAudioFromSpeechStartMs: plays.length ? Math.round(plays[0].t - speechT0) : null,
      firstAudioAfterFirstSentenceEndMs: plays.length ? Math.round(plays[0].t - sentenceEnds[0]) : null,
      lagAfterSentenceEndMs: lags.map(Math.round),
      lagFirstHalfMedianMs: median(lags.slice(0, Math.ceil(lags.length / 2))),
      lagSecondHalfMedianMs: median(lags.slice(Math.floor(lags.length / 2))),
      lagGrowthMs: lags.length > 1 ? Math.round(lags.at(-1)! - lags[0]) : null,
      lastAudioEndAfterSpeechEndMs: plays.length ? Math.round(lastEnd - (speechT0 + speechMs)) : null,
      properNouns: terms,
      properNounsKept: Object.values(terms).filter(Boolean).length,
      properNounsTotal: TERMS.length,
      spokenJapanese: spoken,
      shown,
      perPlay,
    };
    console.log('[latency]', JSON.stringify({ ...r, shown: undefined, perPlay: undefined }));
    results.push(r);
    expect(plays.length, 'Japanese audio was played').toBeGreaterThan(0);
  });
}

test('latency summary', async () => {
  const pick = (k: string) => results.map((r) => r[k]).filter((v): v is number => typeof v === 'number');
  const stat = (k: string) => {
    const v = pick(k);
    return { median: median(v), worst: v.length ? Math.max(...v) : null, best: v.length ? Math.min(...v) : null };
  };
  const allLags = results.flatMap((r) => r.lagAfterSentenceEndMs as number[]);
  const summary = {
    measuredAt: new Date().toISOString(),
    target: process.env.APP_URL ?? 'https://d2bf5zclm989ck.cloudfront.net',
    note: 'Headless Chrome (Pixel 7 emulation) on a cloud host with a Web Audio fake mic. Real Android device and Bluetooth earphone latency are NOT measured.',
    runs: results.length,
    firstAudioFromSpeechStartMs: stat('firstAudioFromSpeechStartMs'),
    firstAudioAfterFirstSentenceEndMs: stat('firstAudioAfterFirstSentenceEndMs'),
    lagAfterSentenceEndMs: { median: median(allLags), worst: allLags.length ? Math.max(...allLags) : null },
    lagGrowthMs: stat('lagGrowthMs'),
    lastAudioEndAfterSpeechEndMs: stat('lastAudioEndAfterSpeechEndMs'),
    japaneseUtterances: stat('japaneseUtterances'),
    properNounsKept: stat('properNounsKept'),
    properNounsTotal: TERMS.length,
    detail: results,
  };
  writeFileSync(OUT, JSON.stringify(summary, null, 2));
  expect(results.length).toBeGreaterThanOrEqual(Math.min(RUNS, 3));
});
