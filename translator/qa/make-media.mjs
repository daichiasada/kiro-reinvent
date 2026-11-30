// Generates fake mic/camera inputs for Chrome:
//   --use-file-for-fake-audio-capture=<wav>  --use-file-for-fake-video-capture=<y4m>
// Speech is synthesized with Amazon Polly; the camera shows a restaurant menu.
import { PollyClient, SynthesizeSpeechCommand } from '@aws-sdk/client-polly';
import { Resvg } from '@resvg/resvg-js';
import { mkdirSync, writeFileSync } from 'node:fs';

const out = new URL('./media/', import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const polly = new PollyClient({ region: 'us-west-2' });

// lead / tail in seconds of silence around the speech (16 kHz, 16-bit mono = 32,000 bytes per second).
async function synth(text, voice, lang) {
  const r = await polly.send(new SynthesizeSpeechCommand({
    Text: text, VoiceId: voice, Engine: 'neural', OutputFormat: 'pcm', SampleRate: '16000', LanguageCode: lang,
  }));
  return Buffer.from(await r.AudioStream.transformToByteArray());
}

// text may be a Buffer of speech already synthesized (several voices in one file).
async function wav(name, text, voice, lang, lead = 0.5, tail = 2) {
  const speech = Buffer.isBuffer(text) ? text : await synth(text, voice, lang);
  const pcm = Buffer.concat([Buffer.alloc(Math.round(lead * 32000)), speech, Buffer.alloc(Math.round(tail * 32000))]);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8); h.write('fmt ', 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(16000, 24);
  h.writeUInt32LE(32000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  writeFileSync(out + name, Buffer.concat([h, pcm]));
}

await wav('en.wav', 'Welcome to re Invent. Today we are announcing three new services for builders. Let me show you how agents can deploy your application in minutes.', 'Matthew', 'en-US');
await wav('ja.wav', 'すみません、基調講演の会場はどこですか。', 'Kazuha', 'ja-JP');

// re:Voice. One utterance per file. Most voice.*.spec.ts tests feed them one per getUserMedia call
// (tests/voiceMic.ts), so a multi-turn flow (command, then はい) hears each clip exactly when the app
// opens the mic. voice-memo.wav is also the Chrome fake-capture file of the voice-chrome project, which
// loops it: the 6 s tail keeps the loop from cutting into the next listen (see VOICE_DESIGN.md 試験).
const VOICE = [
  ['voice-next.wav', '次のセッションは?'],
  ['voice-floor.wav', 'ベネチアンの2階を開いて'],
  ['voice-translate.wav', '翻訳スタート'],
  ['voice-memo.wav', 'メモ、AgentCore の新機能が発表された', 6],
  ['voice-colleague.wav', '同僚はどこ?'],
  ['voice-explain.wav', 'これ何?カメラで見て'],
  ['voice-unclear.wav', 'フロア図を開いて'],
  ['voice-unclear-answer.wav', 'ベネチアンの2階'],
  ['voice-unrelated.wav', '昨日のディナーはおいしかったね'],
  ['voice-delete.wav', '最後のメモを消して'],
  ['voice-yes.wav', 'はい'],
  ['voice-no.wav', 'いいえ'],
  ['voice-reply.wav', '基調講演の会場はどこですか'],
  ['voice-signout.wav', 'サインアウトして'],
];
for (const [name, text, tail] of VOICE) await wav(name, text, 'Kazuha', 'ja-JP', 0.5, tail ?? 2);
// The other person in translation mode (English, a different voice from en.wav).
await wav('voice-en.wav', 'Excuse me, where is the keynote hall?', 'Matthew', 'en-US', 0.5, 3);
// The user reading their own reply card aloud (the English that Amazon Translate makes of voice-reply.wav,
// as seen in US57), played into the open English stream by voice.translate.spec.ts US69.
await wav('voice-reply-en.wav', 'Where will the keynote address be held?', 'Joanna', 'en-US', 0.5, 2);
// Review v2: the user reads the card aloud and the other person answers right away (0.3 s gap), so
// Transcribe may put both in one segment. The partner's part must not be dropped (US73).
await wav('voice-reply-en-answer.wav', Buffer.concat([
  await synth('Where will the keynote address be held?', 'Joanna', 'en-US'),
  Buffer.alloc(Math.round(0.3 * 32000)),
  await synth('At the Venetian, level two.', 'Matthew', 'en-US'),
]), '', '', 0.5, 3);

// Simultaneous-interpretation measurement (tests/latency.measure.spec.ts): ~50 s of real-time English with
// the proper nouns the pipeline must keep (AgentCore, Bedrock, Kiro, re:Invent, Lambda, S3), short sentences
// and long clauses. latency-en.json is the timeline: the speech start of each sentence, in ms from the start
// of the speech (the WAV adds 0.5 s lead, the test adds 0.6 s when it plays the clip into the fake mic).
const LATENCY_EN = [
  'Welcome to re Invent.',
  'Today we are launching a new capability for Amazon Bedrock AgentCore, and it lets your agents remember context across sessions without any extra code on your side.',
  'It works.',
  'Kiro can now call an AWS Lambda function, read the results from Amazon S3, and then explain what changed in the application so that your team can review it together.',
  'Let me show you a quick demo.',
  'First, we create the agent in Bedrock.',
  'Then we connect it to the bucket in S3, and the whole setup takes about five minutes if you already have an account and the right permissions in place.',
  'That is it.',
  'Thank you for coming to re Invent, and enjoy the rest of the week.',
];
{
  const gap = Buffer.alloc(Math.round(0.4 * 32000));
  const parts = [], timeline = [];
  let at = 0;
  for (const text of LATENCY_EN) {
    const pcm = await synth(text, 'Matthew', 'en-US');
    timeline.push({ text, startMs: Math.round((at / 32000) * 1000), endMs: Math.round(((at + pcm.length) / 32000) * 1000) });
    parts.push(pcm, gap);
    at += pcm.length + gap.length;
  }
  await wav('latency-en.wav', Buffer.concat(parts), '', '', 0.5, 6);
  writeFileSync(out + 'latency-en.json', JSON.stringify({ leadMs: 500, sentences: timeline }, null, 2));
}

// 1280x720 menu frame → Y4M (I420), a few identical frames (Chrome loops the file).
const W = 1280, H = 720;
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect width="${W}" height="${H}" fill="#3b2f2a"/>
<rect x="240" y="40" width="800" height="640" rx="16" fill="#fdf6e3"/>
<text x="290" y="130" font-family="sans-serif" font-size="56" font-weight="700" fill="#222">BREAKFAST MENU</text>
<text x="290" y="240" font-family="sans-serif" font-size="40" fill="#222">Eggs Benedict $18.95</text>
<text x="290" y="320" font-family="sans-serif" font-size="40" fill="#222">Avocado Toast $14.50</text>
<text x="290" y="400" font-family="sans-serif" font-size="40" fill="#222">Cold Brew Coffee $6.25</text>
<text x="290" y="480" font-family="sans-serif" font-size="40" fill="#222">Fresh Orange Juice $7.00</text>
<text x="290" y="620" font-family="sans-serif" font-size="30" fill="#555">Gratuity not included</text></svg>`;
const rendered = new Resvg(svg).render();
writeFileSync(out + 'menu.png', rendered.asPng()); // for photo-upload tests
const rgba = rendered.pixels;
const Y = Buffer.alloc(W * H), U = Buffer.alloc((W * H) / 4), V = Buffer.alloc((W * H) / 4);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const i = (y * W + x) * 4, r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
  Y[y * W + x] = 0.257 * r + 0.504 * g + 0.098 * b + 16;
  if (y % 2 === 0 && x % 2 === 0) {
    const j = (y / 2) * (W / 2) + x / 2;
    U[j] = -0.148 * r - 0.291 * g + 0.439 * b + 128;
    V[j] = 0.439 * r - 0.368 * g - 0.071 * b + 128;
  }
}
const frame = Buffer.concat([Buffer.from('FRAME\n'), Y, U, V]);
writeFileSync(out + 'menu.y4m', Buffer.concat([Buffer.from(`YUV4MPEG2 W${W} H${H} F10:1 Ip A1:1 C420jpeg\n`), ...Array(10).fill(frame)]));
// Simple floor plan for the floor-map check-in tests.
const floor = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800"><rect width="1200" height="800" fill="#f8fafc"/>
${[['Hall A',40,40],['Hall B',440,40],['Hall C',40,420],['Hall D',440,420]].map(([n,x,y]) => `<rect x="${x}" y="${y}" width="360" height="340" fill="#e2e8f0" stroke="#334155" stroke-width="4"/><text x="${x+180}" y="${y+180}" font-family="sans-serif" font-size="44" text-anchor="middle" fill="#0f172a">${n}</text>`).join('')}
<rect x="840" y="40" width="320" height="720" fill="#fde68a" stroke="#334155" stroke-width="4"/><text x="1000" y="400" font-family="sans-serif" font-size="44" text-anchor="middle">Expo</text></svg>`;
writeFileSync(out + 'floor.png', new Resvg(floor).render().asPng());
console.log('media ready in', out);
