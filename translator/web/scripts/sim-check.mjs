// Asserts the pure simultaneous-interpretation logic (src/sim/*). No AWS calls; runs from npm run build.
import { rolldown } from 'rolldown';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(process.env.RECO_TMP ?? tmpdir(), 'sim-'));
const load = async (name) => {
  const b = await rolldown({ input: join(root, `src/sim/${name}.ts`), platform: 'node', logLevel: 'silent' });
  await b.write({ file: join(dir, `${name}.mjs`), format: 'esm' });
  return import(pathToFileURL(join(dir, `${name}.mjs`)).href);
};
const { Segmenter } = await load('segmenter');
const G = await load('glossary');
const P = await load('pacer');
const L = await load('llmTranslate');
const E = await load('engine');

const { SPEED_SEG } = await load('segmenter');

let failures = 0;
let total = 0;
const check = (ok, msg) => { total++; if (!ok) { failures++; console.log(`  FAIL: ${msg}`); } };
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const W = (s, stable = true) => s.split(' ').map((text) => ({ text, stable }));
const texts = (cs) => cs.map((c) => c.text);

// ---- segmenter ----
{
  const s = new Segmenter();
  let c = s.push({ id: 'a', text: 'Welcome to re:Invent. Today we', partial: true, words: [...W('Welcome to re:Invent.'), ...W('Today we', false)] }, 0);
  check(eq(texts(c), ['Welcome to re:Invent.']), 'flush at sentence end only stable words');
  check(c[0]?.reason === 'sentence' && c[0]?.sentenceEnd, 'sentence reason');
  c = s.push({ id: 'a', text: 'Welcome to re:Invent. Today we', partial: true, words: [...W('Welcome to re:Invent.'), ...W('Today we', false)] }, 100);
  check(c.length === 0, 'no duplicate emit for already-emitted words');
  c = s.push({ id: 'a', text: 'Welcome to re:Invent. Today we launch', partial: true, words: W('Welcome to re:Invent. Today we launch') }, 200);
  check(c.length === 0, 'stable words without punctuation wait');
  check(s.tick(500).length === 0, 'no pause flush before 600 ms');
  c = s.tick(800);
  check(eq(texts(c), ['Today we launch']) && c[0].reason === 'pause', 'pause flush after 600 ms of no growth');
  c = s.push({ id: 'a', text: 'Welcome to re:Invent. Today we launch it.', partial: false, words: W('Welcome to re:Invent. Today we launch it.') }, 900);
  check(eq(texts(c), ['it.']) && c[0].reason === 'sentence', 'final emits only the remainder');
  check(s.tick(5000).length === 0, 'state cleared after final');
}
{
  const s = new Segmenter();
  const c = s.push({ id: 'b', text: 'First we add Bedrock, then', partial: true, words: W('First we add Bedrock, then') }, 0);
  check(eq(texts(c), ['First we add Bedrock,']) && c[0].reason === 'clause', 'clause break at comma with >=3 words');
  const s2 = new Segmenter();
  const c2 = s2.push({ id: 'c', text: 'Yes, we', partial: true, words: W('Yes, we') }, 0);
  check(c2.length === 0, 'short clause not cut at comma');
}
{
  const s = new Segmenter();
  const c = s.push({ id: 'd', text: 'we build agents with the new SDK and deploy them', partial: true, words: W('we build agents with the new SDK and deploy them') }, 0);
  check(c.length === 1 && c[0].text === 'we build agents with the new SDK' && c[0].reason === 'conjunction', 'cut before conjunction after a long phrase');
}
{
  const s = new Segmenter({ pauseMs: 600, forceMs: 2500 });
  let t = 0;
  let out = [];
  // A speaker adding one word every 200 ms for 1.6 s, no pause: only fast reaches its force limit.
  const run = (mode) => {
    const s = new Segmenter(SPEED_SEG[mode]);
    const ws = 'one two three four five six seven eight'.split(' ');
    let n = 0;
    for (let i = 1; i <= ws.length; i++) {
      const t = ws.slice(0, i).join(' ');
      n += s.push({ id: 'a', text: t, partial: true, words: W(t) }, i * 200).length;
      n += s.tick(i * 200).length;
    }
    return n;
  };
  check(run('fast') >= 1 && run('balanced') === 0 && run('accurate') === 0, 'fast cuts mid-speech at 1.2 s; balanced and accurate hold');
  // fast mode: no LLM call, no context
  const calls = { llm: 0, fb: 0, ctx: [] };
  const eng = new E.InterpretEngine({
    translator: { stream: async function* () { calls.llm++; yield 'はい。'; }, fallback: async () => { calls.fb++; return 'はい。'; } },
    synth: async () => new ReadableStream({ start(c) { c.close(); } }),
    player: { enqueue: async () => {}, queuedSeconds: () => 0, inFlight: 0, stop() {} },
    tickMs: 0,
  });
  eng.setSpeed('fast');
  eng.handleTranscript({ id: 'q', text: 'Hello there.', partial: false, words: W('Hello there.') });
  await eng.whenIdle();
  check(calls.llm === 0 && calls.fb === 1, 'fast mode uses the plain translator only');
  eng.setSpeed('balanced');
  eng.handleTranscript({ id: 'r', text: 'Hello again.', partial: false, words: W('Hello again.') });
  await eng.whenIdle();
  check(calls.llm === 1, 'balanced mode calls the LLM');
  eng.stop();
}

// ---- phrase tails (qa/eval known bad cases) ----
{
  const { safeCut } = await load('segmenter');
  const sc = (s) => { const w = s.split(' '); return w.slice(0, safeCut(w)).join(' '); };
  check(sc('your customers do not have to') === 'your customers', 'no cut after "do not have to" (was 「繰り返してください」)');
  check(sc('then we connect it to a') === 'then we connect it', 'no cut after "to a" (was 「a に接続します」)');
  check(sc('finally we deploy it with a single') === 'finally we deploy it', 'no cut inside "with a single" (was 「シングルで」)');
  check(sc('Agents can now') === 'Agents', 'no cut after "can now"');
  check(sc('Checkout is at 11:00') === 'Checkout', 'numbers wait for their unit');
  check(sc('we build agents with Bedrock') === 'we build agents with Bedrock', 'complete phrase kept');
  check(sc('Ladies and gentlemen,') === 'Ladies and gentlemen,', 'clause mark ends safely');
  // Pause cut: the dangling tail is held and starts the next phrase.
  const s = new Segmenter();
  let c = s.push({ id: 'k', text: 'This means your customers do not have to', partial: true, words: W('This means your customers do not have to') }, 0);
  check(c.length === 0, 'nothing cut before the pause');
  c = s.tick(700);
  check(eq(texts(c), ['This means your customers']) && c[0].reason === 'pause', 'pause cut stops before "do not have to"');
  c = s.push({ id: 'k', text: 'This means your customers do not have to repeat themselves.', partial: false, words: W('This means your customers do not have to repeat themselves.') }, 900);
  check(eq(texts(c), ['do not have to repeat themselves.']), 'held words start the next phrase');
  // Only dangling words pending: pause waits, force still cuts.
  const s2 = new Segmenter();
  s2.push({ id: 'm', text: 'It will be about', partial: true, words: W('It will be about') }, 0);
  check(s2.tick(800).length === 0, 'pause does not cut a phrase that would be too short');
  check(eq(texts(s2.tick(2600)), ['It will be about']), 'force limit still cuts');
  const s4 = new Segmenter();
  s4.push({ id: 'h', text: 'Welcome to', partial: true, words: W('Welcome to') }, 0);
  check(s4.tick(700).length === 0, 'dangling tail held during the first pause length');
  const h = s4.tick(1300);
  check(eq(texts(h), ['Welcome to']) && h[0].reason === 'pause', 'hold is bounded: spoken after two pause lengths');
  // fast mode (minClauseWords 2) also holds the tail
  const s3 = new Segmenter(SPEED_SEG.fast);
  s3.push({ id: 'n', text: 'and then we connect it to a', partial: true, words: W('and then we connect it to a') }, 0);
  check(eq(texts(s3.tick(400)), ['and then we connect it']), 'fast mode pause cut holds "to a"');
  check(G.normalizeEnglish('Amazon Bedrock Agent Corp.') === 'Amazon Bedrock AgentCore.', 'Agent Corp heard as AgentCore');
  check(G.normalizeEnglish('a demo of Quiro') === 'a demo of Kiro', 'Quiro heard as Kiro');
}

// ---- conversation LLM translation (convTranslate.ts) ----
{
  const C = await load('convTranslate');
  const m = C.buildConvMessage('what does agent core do', 'en-US', [
    { lang: 'ja-JP', text: '一', translated: 'one' }, { lang: 'en-US', text: 'two', translated: '二' },
    { lang: 'ja-JP', text: '三', translated: 'three' }, { lang: 'en-US', text: 'four', translated: '四' },
  ]);
  check(m.includes('AgentCore') && !m.includes('one') && m.includes('EN: four\n=> 四') && m.endsWith('[Translate]\nwhat does AgentCore do'), 'conv message: last 3 turns + normalized utterance');
  check(!C.buildConvMessage('こんにちは', 'ja-JP', []).includes('[Previous'), 'no context block without turns');
  check(C.CONV_SYSTEM['ja-JP'].includes('キーロ=Kiro') && C.CONV_SYSTEM['en-US'].includes('AgentCore'), 'prompts carry the product names');
  check(C.cleanConvOutput('訳: 「こんにちは」', 'en-US') === 'こんにちは', 'strips label and quotes');
  check(C.cleanConvOutput('Hello.\n\nNote: casual tone.', 'ja-JP') === 'Hello.', 'drops a trailing note paragraph');
  check(C.cleanConvOutput('エージェントコアのデモです。', 'en-US') === 'AgentCoreのデモです。', 'restores Latin names in Japanese output');
  check(C.usableConvOutput('こんにちは', 'Hello', 'en-US') && !C.usableConvOutput('Hello', 'Hello', 'en-US'), 'en->ja output must be Japanese');
  check(C.usableConvOutput('Hello', 'こんにちは', 'ja-JP') && !C.usableConvOutput('こんにちは', 'こんにちは', 'ja-JP'), 'ja->en output must be English');
  check(!C.usableConvOutput('', 'x', 'ja-JP') && !C.usableConvOutput('a'.repeat(400), 'はい', 'ja-JP'), 'empty or runaway output falls back');
}

if (failures) { console.log(`sim-check: ${failures} of ${total} checks FAILED`); process.exit(1); }
console.log(`sim-check: all ${total} checks passed`);
