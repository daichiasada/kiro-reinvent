import { expect, type Page, test } from '@playwright/test';
import { appendFileSync, readFileSync } from 'node:fs';
import path from 'node:path';

// Shared helpers for the re:Voice specs (voice.*.spec.ts).

const media = path.join(import.meta.dirname, '../media');
export const HAIKU = /bedrock-runtime\.us-west-2\.amazonaws\.com\/model\/us\.anthropic\.claude-haiku-4-5[^/]*\/converse$/;
export const NOVA_STREAM = /bedrock-runtime\.us-west-2\.amazonaws\.com\/model\/us\.amazon\.nova-2-lite[^/]*\/converse-stream$/;
const POLLY = /polly\.us-west-2\.amazonaws\.com\/v1\/speech/;
const TRANSCRIBE = /transcribestreaming\.us-west-2\.amazonaws\.com/;

/**
 * Deterministic fake microphone. Chrome's --use-file-for-fake-audio-capture loops ONE file per browser
 * launch, so a flow with several utterances (command, then はい) would hear random parts of it. Here
 * every getUserMedia({ audio }) call gets the next clip of a queue: a MediaStream from Web Audio that
 * plays the Polly WAV 0.6 s after the mic opens, then silence. '' in the queue = silence only.
 * The app code is unchanged; Transcribe still receives real speech through mic.ts and pcm-worklet.js.
 * Video requests (camera) go to Chrome's fake camera (menu.y4m) as before.
 */
export async function fakeVoice(page: Page, clips: string[]) {
  const data: Record<string, string> = {};
  for (const c of new Set(clips.filter((c) => c && !c.startsWith('!')))) data[c] = readFileSync(path.join(media, `${c}.wav`)).toString('base64');
  await page.addInitScript((d) => {
    type Live = { ctx: AudioContext; dest: MediaStreamAudioDestinationNode };
    const w = window as unknown as { __voice: { queue: string[]; used: string[]; live: Live[]; play(name: string): Promise<number> } };
    const playInto = async ({ ctx, dest }: Live, name: string) => {
      const bin = Uint8Array.from(atob(d[name]), (ch) => ch.charCodeAt(0));
      const buf = await ctx.decodeAudioData(bin.buffer);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(dest);
      src.start(ctx.currentTime + 0.6);
    };
    w.__voice = {
      queue: [],
      used: [],
      live: [],
      // Plays a clip into every fake mic that is still open (e.g. translation mode's English stream).
      play: async (name) => {
        await Promise.all(w.__voice.live.map((l) => playInto(l, name)));
        return w.__voice.live.length;
      },
    };
    const orig = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (c) => {
      if (!c?.audio || c.video) return orig(c);
      const name = w.__voice.queue.shift() ?? '';
      w.__voice.used.push(name || '(無音)');
      // '!fail' = the mic is gone (headset unplugged, permission revoked).
      if (name === '!fail') throw new DOMException('Requested device not found', 'NotFoundError');
      const live: Live = { ctx: new AudioContext(), dest: undefined! };
      live.dest = live.ctx.createMediaStreamDestination();
      if (name) await playInto(live, name);
      w.__voice.live.push(live);
      const track = live.dest.stream.getAudioTracks()[0];
      const stop = track.stop.bind(track);
      track.stop = () => {
        stop();
        w.__voice.live = w.__voice.live.filter((l) => l !== live);
        void live.ctx.close();
      };
      return live.dest.stream;
    };
  }, data);
}

/** Plays a clip (loaded by fakeVoice) into the fake mics that are open now. Returns how many. */
export const playNow = (page: Page, clip: string) =>
  page.evaluate((c) => (window as unknown as { __voice: { play(n: string): Promise<number> } }).__voice.play(c), clip);

/** Queues the clips for the next getUserMedia calls (one clip per call). */
export const say = (page: Page, ...clips: string[]) =>
  page.evaluate((c) => (window as unknown as { __voice: { queue: string[] } }).__voice.queue.push(...c), clips);
export const clipsUsed = (page: Page) => page.evaluate(() => (window as unknown as { __voice: { used: string[] } }).__voice.used);

/** Captures the Media Session handlers the app registers (the real API is still called). */
export async function captureHandlers(page: Page) {
  await page.addInitScript(() => {
    const ms = navigator.mediaSession;
    const w = window as unknown as { __handlers: Record<string, MediaSessionActionHandler | null> };
    w.__handlers = {};
    // Every MediaMetadata the app builds (notification updates), by artist (= state label).
    const m = window as unknown as { __metadata: string[] };
    m.__metadata = [];
    if (typeof MediaMetadata === 'function') {
      const Orig = MediaMetadata;
      window.MediaMetadata = class extends Orig {
        constructor(init?: MediaMetadataInit) {
          super(init);
          m.__metadata.push(init?.artist ?? '');
        }
      };
    }
    if (!ms) return;
    const orig = ms.setActionHandler.bind(ms);
    ms.setActionHandler = (a, h) => {
      w.__handlers[a] = h;
      return orig(a, h);
    };
  });
}
export const handlers = (page: Page) =>
  page.evaluate(() => Object.entries((window as unknown as { __handlers: Record<string, unknown> }).__handlers).filter(([, h]) => h).map(([a]) => a).sort());
/** Artists (state labels) of the MediaMetadata objects built so far (captureHandlers must be installed). */
export const metadataBuilt = (page: Page) => page.evaluate(() => (window as unknown as { __metadata: string[] }).__metadata);
/** Calls a captured handler, as Chrome does when a headset button is pressed (NOT a real button press). */
export const press = (page: Page, action: string) =>
  page.evaluate((a) => (window as unknown as { __handlers: Record<string, (d: object) => void> }).__handlers[a]({ action: a }), action);

export interface ConverseCall { url: string; body: string; at: number; usage?: { inputTokens?: number; outputTokens?: number } }
export interface PollyCall { voice: string; text: string; at: number }

/** Records the AWS calls of a page: Haiku Converse (with token usage), Nova, Polly, Transcribe streams. */
export function watchAws(page: Page) {
  const net = { haiku: [] as ConverseCall[], nova: [] as string[], polly: [] as PollyCall[], transcribe: [] as string[] };
  page.on('request', (r) => {
    const u = r.url();
    if (POLLY.test(u) && r.method() === 'POST') {
      const b = JSON.parse(r.postData() ?? '{}');
      // The interpreter sends SSML (prosody rate, name aliases): record the plain text that is spoken.
      const text = b.TextType === 'ssml' ? String(b.Text).replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>') : b.Text;
      net.polly.push({ voice: b.VoiceId, text, at: Date.now() });
    } else if (NOVA_STREAM.test(u)) net.nova.push(u);
  });
  page.on('response', async (r) => {
    if (!HAIKU.test(r.url())) return;
    const call: ConverseCall = { url: r.url(), body: r.request().postData() ?? '', at: Date.now() };
    net.haiku.push(call);
    try {
      call.usage = (await r.json()).usage;
    } catch {
      // aborted or not JSON
    }
  });
  page.on('websocket', (ws) => {
    if (TRANSCRIBE.test(ws.url())) net.transcribe.push(new URL(ws.url()).searchParams.get('language-code') ?? '');
  });
  return net;
}
export type Net = ReturnType<typeof watchAws>;

/** Records every change of voice-state (data-state and text) with a timestamp. */
export async function watchStates(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __states: [number, string, string][] };
    const el = document.querySelector<HTMLElement>('[data-testid=voice-state]')!;
    w.__states = [[Date.now(), el.dataset.state ?? '', el.textContent ?? '']];
    new MutationObserver(() => {
      const last = w.__states.at(-1)!;
      if (last[1] !== el.dataset.state || last[2] !== el.textContent) w.__states.push([Date.now(), el.dataset.state ?? '', el.textContent ?? '']);
    }).observe(el, { attributes: true, childList: true, subtree: true, characterData: true });
  });
}
export const states = (page: Page) => page.evaluate(() => (window as unknown as { __states: [number, string, string][] }).__states);
/** The distinct data-state sequence, e.g. idle > listening > thinking > speaking > idle. */
export const stateSeq = async (page: Page) => (await states(page)).map((s) => s[1]).filter((s, i, a) => s !== a[i - 1]);

/** Opens re:Voice signed in (storage state) and waits for 待機中. */
export async function openVoice(page: Page) {
  await page.goto('/voice/');
  await expect(page.getByTestId('voice-state')).toHaveAttribute('data-state', 'idle', { timeout: 30_000 });
  await expect(page.getByTestId('voice-state')).toHaveText('待機中');
  await watchStates(page);
}

export const turns = (page: Page) => page.getByTestId('voice-turn');
export const idle = (page: Page, timeout = 60_000) => expect(page.getByTestId('voice-state')).toHaveAttribute('data-state', 'idle', { timeout });

/** Waits for a new turn (newest first), returns its text "heard | action | reply". */
export async function nextTurn(page: Page, before: number, timeout = 60_000): Promise<string> {
  await expect(turns(page)).toHaveCount(before + 1, { timeout });
  return (await turns(page).first().innerText()).replace(/\n+/g, ' | ');
}

/**
 * Per-command cost inputs (appended to qa/voice-metrics.jsonl, summarized in VOICE_DESIGN.md 費用):
 * Transcribe seconds = time the mic stream was open while listening, Haiku tokens from the Converse usage,
 * Polly characters of the spoken replies.
 */
export async function recordMetrics(page: Page, net: Net, label: string, since: number) {
  const st = await states(page);
  let listenMs = 0;
  for (let i = 0; i < st.length; i++) {
    if (st[i][1] !== 'listening' && st[i][1] !== 'confirm') continue;
    if (st[i][0] < since) continue;
    const end = st.slice(i + 1).find((s) => s[1] !== st[i][1]);
    if (end) listenMs += end[0] - st[i][0];
  }
  const haiku = net.haiku.filter((h) => h.at >= since);
  const m = {
    label,
    listenMs,
    haikuCalls: haiku.length,
    inputTokens: haiku.reduce((s, h) => s + (h.usage?.inputTokens ?? 0), 0),
    outputTokens: haiku.reduce((s, h) => s + (h.usage?.outputTokens ?? 0), 0),
    pollyChars: net.polly.filter((p) => p.at >= since).reduce((s, p) => s + p.text.length, 0),
    novaCalls: net.nova.length,
  };
  test.info().annotations.push({ type: 'voice-metrics', description: JSON.stringify(m) });
  console.log('[voice-metrics]', JSON.stringify(m));
  appendFileSync(path.join(import.meta.dirname, '../voice-metrics.jsonl'), `${JSON.stringify(m)}\n`);
}

/** One spoken command from the big button to idle; checks the pipeline and returns the turn text. */
export async function command(page: Page, net: Net, clips: string[], label: string) {
  const since = Date.now();
  const n = await turns(page).count();
  const [h0, p0, t0] = [net.haiku.length, net.polly.length, net.transcribe.length];
  if (clips.length) await say(page, ...clips);
  await page.getByTestId('voice-mic').click();
  await expect(page.getByTestId('voice-state')).toHaveAttribute('data-state', /listening|thinking/);
  const turn = await nextTurn(page, n);
  await idle(page);
  const seq = await stateSeq(page);
  expect(seq.join('>'), 'listening comes before thinking').toMatch(/listening>thinking/);
  expect(net.transcribe.length, 'a Transcribe stream was opened').toBeGreaterThan(t0);
  expect(net.transcribe.at(-1)).toBe('ja-JP');
  expect(net.haiku.length, 'Haiku 4.5 Converse was called').toBeGreaterThan(h0);
  expect(net.polly.length, 'Polly spoke the reply').toBeGreaterThan(p0);
  expect(net.polly.at(-1)!.voice).toBe('Kazuha');
  await recordMetrics(page, net, label, since);
  return turn;
}
