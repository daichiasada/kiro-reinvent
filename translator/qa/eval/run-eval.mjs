// Translation accuracy evaluation for re:Translate (conversation, captions, re:Voice translate mode).
// Pipeline per item: Polly (Joanna en / Kazuha ja, 16 kHz PCM) -> Transcribe Streaming at real-time speed
// (same settings as the app) -> each translation candidate on BOTH the ASR text and the clean source text,
// so speech recognition errors and translation errors are measured separately -> LLM judge + regex checks.
//
// Usage (from the repo root, AWS credentials of the shell):
//   AWS_REGION=us-west-2 node qa/eval/run-eval.mjs --out qa/eval/results-before.json
//   ... --vocab qa-eval-en-v1,qa-eval-ja-v1      also run ASR with custom vocabularies (en, ja)
//   ... --terminology qa-eval-terms              Amazon Translate custom terminology candidate
//   ... --only conv|caption                      restrict candidates; --fresh ignores the caches
// Caches (audio, ASR events, translations, judgments) live in /projects/sandbox/.scratch/eval-cache, so a
// re-run only calls AWS for inputs that changed. Cached latency numbers are the values measured at the time.
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..');
const web = join(repo, 'web');
const require = createRequire(web + '/');
const { PollyClient, SynthesizeSpeechCommand } = require('@aws-sdk/client-polly');
const { TranslateClient, TranslateTextCommand } = require('@aws-sdk/client-translate');
const { TranscribeStreamingClient, StartStreamTranscriptionCommand } = require('@aws-sdk/client-transcribe-streaming');
const { BedrockRuntimeClient, ConverseStreamCommand, ConverseCommand } = require('@aws-sdk/client-bedrock-runtime');
const { rolldown } = require('rolldown');

const args = process.argv.slice(2);
const arg = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
const flag = (k) => args.includes(`--${k}`);
const OUT = arg('out', join(here, 'results.json'));
const VOCAB = arg('vocab', '');
const TERMINOLOGY = arg('terminology', '');
const ONLY = arg('only', '');
const FRESH = flag('fresh');
const region = process.env.AWS_REGION || 'us-west-2';
const CACHE = process.env.EVAL_CACHE || '/projects/sandbox/.scratch/eval-cache';
mkdirSync(CACHE, { recursive: true });

const polly = new PollyClient({ region });
const tr = new TranslateClient({ region });
const br = new BedrockRuntimeClient({ region });
const ts = new TranscribeStreamingClient({ region });
const now = () => performance.now();
const sha = (o) => createHash('sha256').update(JSON.stringify(o)).digest('hex').slice(0, 24);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function cached(kind, key, fn) {
  const f = join(CACHE, `${kind}-${sha(key)}.json`);
  if (!FRESH && existsSync(f)) return JSON.parse(readFileSync(f, 'utf8'));
  const v = await fn();
  writeFileSync(f, JSON.stringify(v));
  return v;
}
async function retry(fn, n = 4) {
  for (let i = 0; ; i++) {
    try { return await fn(); } catch (e) {
      if (i >= n || !/Throttl|TooMany|ServiceUnavailable|ECONNRESET|socket|timeout|LimitExceeded/i.test(`${e.name} ${e.message}`)) throw e;
      await sleep(1500 * (i + 1));
    }
  }
}
async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); } }));
  return out;
}

// ---- app modules (the real code from web/src/sim) ----
const tmp = join(CACHE, 'mods');
mkdirSync(tmp, { recursive: true });
async function load(name) {
  const b = await rolldown({ input: join(web, `src/sim/${name}.ts`), platform: 'node', logLevel: 'silent' });
  await b.write({ file: join(tmp, `${name}.mjs`), format: 'esm' });
  return import(pathToFileURL(join(tmp, `${name}.mjs`)).href + `?t=${Date.now()}`);
}
const G = await load('glossary');
const L = await load('llmTranslate');
const S = await load('segmenter');
const C = existsSync(join(web, 'src/sim/convTranslate.ts')) ? await load('convTranslate') : null;

// ---- data ----
const set = JSON.parse(readFileSync(join(here, 'translation-set.json'), 'utf8'));
const items = set.items;

// ---- metrics ----
const normEn = (s) => s.toLowerCase().replace(/[^a-z0-9':$ ]+/g, ' ').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
const normJa = (s) => [...s.replace(/[\s、。？！?!,.「」・ー]/g, '')];
function editDistance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
/** WER for English, CER for Japanese (hypothesis vs source text). */
function errorRate(src, hyp, lang) {
  const a = lang === 'en' ? normEn(src) : normJa(src);
  const b = lang === 'en' ? normEn(hyp) : normJa(hyp);
  return a.length ? editDistance(a, b) / a.length : 0;
}
/** chrF (beta 2, char n-grams 1..6, whitespace removed). */
function chrF(hyp, ref) {
  const h = hyp.replace(/\s+/g, ''), r = ref.replace(/\s+/g, '');
  let p = 0, rc = 0, n = 0;
  for (let k = 1; k <= 6; k++) {
    const grams = (s) => { const m = new Map(); for (let i = 0; i + k <= s.length; i++) { const g = s.slice(i, i + k); m.set(g, (m.get(g) ?? 0) + 1); } return m; };
    const hg = grams(h), rg = grams(r);
    const ht = [...hg.values()].reduce((a, b) => a + b, 0), rt = [...rg.values()].reduce((a, b) => a + b, 0);
    if (!ht || !rt) continue;
    let m = 0; for (const [g, c] of hg) m += Math.min(c, rg.get(g) ?? 0);
    p += m / ht; rc += m / rt; n++;
  }
  if (!n) return 0;
  p /= n; rc /= n;
  return p + rc ? (5 * p * rc) / (4 * p + rc) : 0;
}
const squash = (s) => s.toLowerCase().replace(/[\s,，]/g, '');
const keptTerm = (out, term) => term.split('|').some((t) => squash(out).includes(squash(t)));

// ---- prices (USD, us-west-2; sources in TRANSLATION_QUALITY.md) ----
const PRICE = {
  'us.amazon.nova-micro-v1:0': { in: 0.035, out: 0.14 },
  'us.amazon.nova-2-lite-v1:0': { in: 0.33, out: 2.75 },
  'us.anthropic.claude-haiku-4-5-20251001-v1:0': { in: 1.1, out: 5.5 },
};
const TRANSLATE_PER_MCHAR = 15;
const MODELS = { micro: 'us.amazon.nova-micro-v1:0', lite: 'us.amazon.nova-2-lite-v1:0', haiku: 'us.anthropic.claude-haiku-4-5-20251001-v1:0' };

// ---- 1. audio ----
async function audioOf(item) {
  const lang = item.direction === 'en-ja' ? 'en' : 'ja';
  const voice = lang === 'en' ? 'Joanna' : 'Kazuha';
  const f = join(CACHE, `pcm-${sha([voice, item.source])}.pcm`);
  if (!existsSync(f)) {
    const r = await retry(() => polly.send(new SynthesizeSpeechCommand({ Text: item.source, VoiceId: voice, Engine: 'neural', OutputFormat: 'pcm', SampleRate: '16000', ...(lang === 'ja' ? { LanguageCode: 'ja-JP' } : {}) })));
    writeFileSync(f, Buffer.from(await r.AudioStream.transformToByteArray()));
  }
  return readFileSync(f);
}

// ---- 2. ASR (real-time streaming, app settings) ----
async function asr(item, mode, vocab) {
  const key = ['asr-v1', mode, vocab ?? '', item.source, item.direction];
  return cached('asr', key, async () => {
    const pcm = await audioOf(item);
    const audio = Buffer.concat([Buffer.alloc(16000), pcm, Buffer.alloc(32000 * 2)]); // 0.5 s lead, 2 s tail
    const input = { MediaEncoding: 'pcm', MediaSampleRateHertz: 16000 };
    if (mode === 'auto') Object.assign(input, { IdentifyMultipleLanguages: true, LanguageOptions: 'ja-JP,en-US', PreferredLanguage: 'ja-JP' }, vocab ? { VocabularyNames: vocab } : {});
    else Object.assign(input, { LanguageCode: mode }, mode === 'en-US' ? { EnablePartialResultsStabilization: true, PartialResultsStability: 'high' } : {}, vocab ? { VocabularyName: vocab } : {});
    let t0;
    input.AudioStream = (async function* () {
      t0 = now();
      for (let i = 0; i < audio.length; i += 3200) {
        yield { AudioEvent: { AudioChunk: audio.subarray(i, i + 3200) } };
        const due = t0 + ((i + 3200) / 32000) * 1000;
        await sleep(Math.max(0, due - now()));
      }
    })();
    const res = await retry(() => ts.send(new StartStreamTranscriptionCommand(input)));
    const events = [];
    for await (const ev of res.TranscriptResultStream) {
      for (const r of ev.TranscriptEvent?.Transcript?.Results ?? []) {
        const alt = r.Alternatives?.[0];
        if (!alt?.Transcript) continue;
        const words = [];
        for (const it of alt.Items ?? []) {
          if (it.Type === 'punctuation' && words.length) { words[words.length - 1].text += it.Content; continue; }
          words.push({ text: it.Content, stable: it.Stable !== false, end: it.EndTime });
        }
        events.push({ t: Math.round(now() - t0), id: r.ResultId, partial: !!r.IsPartial, text: alt.Transcript.trim(), lang: r.LanguageCode, words });
      }
    }
    const finals = events.filter((e) => !e.partial);
    return { events, finals: finals.map((e) => ({ text: e.text, lang: e.lang })), audioMs: Math.round(pcm.length / 32) };
  });
}

// ---- 3. translation candidates ----
const short = (dir, side) => (dir === 'en-ja' ? (side === 'from' ? 'en' : 'ja') : side === 'from' ? 'ja' : 'en');
function protect(text, from) {
  if (from !== 'en') return text;
  return G.normalizeEnglish(text).replace(G.PROTECTED_RE, '<span translate="no">$1</span>');
}
const unprotect = (s) => s.replace(/<span translate="no">\s*(.*?)\s*<\/span>/g, '$1');

/** Amazon Translate exactly as lib/translate.ts (optionally with a custom terminology). */
async function amazonTranslate(text, dir, terminology) {
  return cached('at', ['at-v2', protect(text, short(dir, 'from')), dir, terminology ?? ''], async () => {
    const a = now();
    const r = await retry(() => tr.send(new TranslateTextCommand({ Text: protect(text, short(dir, 'from')), SourceLanguageCode: short(dir, 'from'), TargetLanguageCode: short(dir, 'to'), ...(terminology ? { TerminologyNames: [terminology] } : {}) })));
    return { out: unprotect(r.TranslatedText ?? ''), firstMs: Math.round(now() - a), totalMs: Math.round(now() - a), chars: text.length };
  });
}

/** One streaming Converse call; returns text, first-token and total time, token usage. */
async function converse(model, system, user, maxTokens = 300) {
  return cached('llm', ['llm-v1', model, system, user, maxTokens], async () => {
    const a = now();
    let first, text = '', usage = {};
    const r = await retry(() => br.send(new ConverseStreamCommand({ modelId: model, system: [{ text: system }], messages: [{ role: 'user', content: [{ text: user }] }], inferenceConfig: { maxTokens, temperature: 0.2 } })));
    for await (const e of r.stream) {
      const d = e.contentBlockDelta?.delta?.text;
      if (d) { if (first === undefined) first = now() - a; text += d; }
      if (e.metadata?.usage) usage = e.metadata.usage;
    }
    return { text, firstMs: Math.round(first ?? now() - a), totalMs: Math.round(now() - a), inTok: usage.inputTokens ?? 0, outTok: usage.outputTokens ?? 0 };
  });
}

/** Conversation candidate with an LLM: convTranslate prompt, previous turns of the scene as context. */
async function convLlm(model, text, dir, context) {
  const lang = dir === 'en-ja' ? 'en-US' : 'ja-JP';
  const r = await converse(model, C.CONV_SYSTEM[lang], C.buildConvMessage(text, lang, context));
  return { ...r, out: C.cleanConvOutput(r.text, lang) };
}

/** Captions / translate mode: translatePhrase from llmTranslate.ts with the real deps shape. */
async function simPhrase(model, text, ctx) {
  let call;
  const deps = {
    skipLlm: model === 'fast',
    firstTokenMs: 1500,
    async *stream(system, user) {
      call = await converse(model, system, user, 200);
      // Replay: cached calls keep their measured first-token time (checked below against the 1500 ms budget).
      yield call.text;
    },
    fallback: async (t) => (await amazonTranslate(t, 'en-ja')).out,
    setTimer: () => 0,
    clearTimer: () => undefined,
  };
  let res = await L.translatePhrase(deps, text, ctx, () => undefined);
  if (call && call.firstMs > 1500) {
    // In the app the 1500 ms first-token timer would have fired: Amazon Translate fallback.
    const f = await amazonTranslate(G.normalizeEnglish(text), 'en-ja');
    res = { ja: G.restoreNames(f.out), usedFallback: true };
    return { out: res.ja, usedFallback: true, firstMs: 1500 + f.totalMs, totalMs: 1500 + f.totalMs, inTok: call.inTok, outTok: 0 };
  }
  if (!call) { const f = await amazonTranslate(G.normalizeEnglish(text), 'en-ja'); return { out: res.ja, usedFallback: true, firstMs: f.totalMs, totalMs: f.totalMs, chars: text.length }; }
  return { out: res.ja, usedFallback: res.usedFallback, firstMs: call.firstMs, totalMs: call.totalMs, inTok: call.inTok, outTok: call.outTok };
}

/** Replays recorded Transcribe events into the real Segmenter (with 100 ms ticks) -> phrase chunks. */
function segment(events, speed) {
  const seg = new S.Segmenter(S.SPEED_SEG[speed]);
  const chunks = [];
  let t = 0;
  const end = (events.at(-1)?.t ?? 0) + 3000;
  let k = 0;
  for (t = 0; t <= end; t += 100) {
    while (k < events.length && events[k].t <= t) {
      const e = events[k++];
      const words = e.words.map((w) => ({ text: G.normalizeEnglish(w.text), stable: w.stable }));
      chunks.push(...seg.push({ id: e.id, text: G.normalizeEnglish(e.text), partial: e.partial, words }, e.t));
    }
    chunks.push(...seg.tick(t));
  }
  chunks.push(...seg.flush(end));
  return chunks.map((c) => c.text);
}

// ---- 4. judge ----
const JUDGE_MODEL = MODELS.haiku;
const JUDGE_SYSTEM = `You grade translations made by a live interpretation app used at AWS re:Invent (Japanese <-> English).
Compare the CANDIDATE with the SOURCE. The REFERENCE is one acceptable translation; other wordings are equally fine.
Score the meaning only, from 1 to 5:
5 = same meaning, natural.
4 = same meaning, small wording or politeness issues.
3 = the main point is conveyed, but a detail is missing or slightly wrong.
2 = important information is missing or wrong (who/what/when/number), or the text is too fragmentary to follow.
1 = unrelated, opposite meaning, or unusable.
reversed = true only if the candidate says something the SOURCE does not (negation flipped, a request turned into an order or the opposite, a wrong number, time, price or room).
Do not reward length or extra explanation. Do not judge proper-noun spelling (checked separately).
Answer with JSON only: {"score": <1-5>, "reversed": <true|false>, "reason": "<max 20 words>"}`;
async function judge(item, cand) {
  const user = `SOURCE (${item.direction === 'en-ja' ? 'English' : 'Japanese'}): ${item.source}\nREFERENCE: ${item.refs[0]}\nCANDIDATE: ${cand || '(empty)'}`;
  return cached('judge', ['judge-v1', JUDGE_MODEL, JUDGE_SYSTEM, user], async () => {
    const r = await retry(() => br.send(new ConverseCommand({ modelId: JUDGE_MODEL, system: [{ text: JUDGE_SYSTEM }], messages: [{ role: 'user', content: [{ text: user }] }], inferenceConfig: { maxTokens: 120, temperature: 0 } })));
    const txt = r.output?.message?.content?.[0]?.text ?? '';
    const m = txt.match(/\{[\s\S]*\}/);
    try { const j = JSON.parse(m[0]); return { score: Number(j.score), reversed: !!j.reversed, reason: String(j.reason ?? '') }; } catch { return { score: 0, reversed: false, reason: `unparsed: ${txt.slice(0, 80)}` }; }
  });
}

// ---- run ----
const enItems = items.filter((i) => i.direction === 'en-ja');
const jaItems = items.filter((i) => i.direction === 'ja-en');
const [enVocab, jaVocab] = VOCAB ? VOCAB.split(',') : [];
console.log(`items ${items.length} (en ${enItems.length}, ja ${jaItems.length}); vocab ${VOCAB || '-'}; terminology ${TERMINOLOGY || '-'}`);

const asrRuns = [
  ['en-US', null, enItems],
  ['ja-JP', null, jaItems],
  ['auto', null, items],
];
if (VOCAB) asrRuns.push(['en-US', enVocab, enItems], ['ja-JP', jaVocab, jaItems], ['auto', VOCAB, items]);
const asrRes = {};
for (const [mode, vocab, list] of asrRuns) {
  const t = now();
  const rs = await pool(list, 8, (it) => asr(it, mode, vocab));
  list.forEach((it, i) => (asrRes[`${mode}|${vocab ?? ''}|${it.id}`] = rs[i]));
  console.log(`ASR ${mode}${vocab ? ` +${vocab}` : ''}: ${list.length} items, ${Math.round((now() - t) / 1000)} s`);
}
const asrOf = (it, mode, vocab) => asrRes[`${mode}|${vocab ?? ''}|${it.id}`];
const asrText = (r) => r.finals.map((f) => f.text).join(' ');

// ASR summary
const asrSummary = [];
for (const [mode, vocab, list] of asrRuns) {
  const rows = list.map((it) => {
    const r = asrOf(it, mode, vocab);
    const lang = it.direction === 'en-ja' ? 'en' : 'ja';
    const hyp = asrText(r);
    const terms = it.direction === 'en-ja' ? it.mustKeep.filter((t) => /[A-Za-z]/.test(t)) : [];
    return {
      id: it.id, lang, hyp, err: errorRate(it.source, hyp, lang),
      termsRaw: terms.map((t) => keptTerm(hyp, t)), termsNorm: terms.map((t) => keptTerm(G.normalizeEnglish(hyp), t)),
      langOk: mode === 'auto' ? r.finals.every((f) => f.lang === (lang === 'en' ? 'en-US' : 'ja-JP')) : undefined,
    };
  });
  for (const lang of ['en', 'ja']) {
    const rr = rows.filter((x) => x.lang === lang);
    if (!rr.length) continue;
    const tr0 = rr.flatMap((x) => x.termsRaw), tn = rr.flatMap((x) => x.termsNorm);
    asrSummary.push({
      mode, vocab: vocab ?? null, lang, n: rr.length, metric: lang === 'en' ? 'WER' : 'CER',
      errorRate: +(rr.reduce((a, x) => a + x.err, 0) / rr.length).toFixed(3),
      exact: rr.filter((x) => x.err === 0).length,
      termRecallRaw: tr0.length ? `${tr0.filter(Boolean).length}/${tr0.length}` : null,
      termRecallNormalized: tn.length ? `${tn.filter(Boolean).length}/${tn.length}` : null,
      langIdOk: mode === 'auto' ? `${rr.filter((x) => x.langOk).length}/${rr.length}` : null,
      rows: rr,
    });
  }
}

// Candidate definitions: surface, name, input kind, function(item, inputText, ctx) -> {out, firstMs, totalMs, inTok, outTok, chars}
const cands = [];
const conv = (name, fn) => cands.push({ surface: 'conversation', name, fn });
const cap = (name, fn) => cands.push({ surface: 'captions', name, fn });
if (ONLY !== 'caption') {
  conv('amazon-translate (current)', (it, text) => amazonTranslate(text, it.direction));
  if (TERMINOLOGY) conv(`amazon-translate + terminology`, (it, text) => amazonTranslate(text, it.direction, TERMINOLOGY));
  if (C) for (const [k, m] of Object.entries(MODELS)) conv(`llm-${k} + context`, (it, text, ctx) => convLlm(m, text, it.direction, ctx));
  // The shipped policy (lib/translate.ts translateUtterance): Haiku 4.5 + context, Amazon Translate when the
  // answer is unusable or the call exceeds CONV_LLM_BUDGET_MS.
  if (C?.usableConvOutput) conv('app: haiku + fallback (after)', async (it, text, ctx) => {
    const lang = it.direction === 'en-ja' ? 'en-US' : 'ja-JP';
    const r = await convLlm(MODELS.haiku, text, it.direction, ctx);
    // The app uses one non-streaming Converse call, so the text appears at totalMs.
    if (r.totalMs <= C.CONV_LLM_BUDGET_MS && C.usableConvOutput(r.out, text, lang)) return { ...r, firstMs: r.totalMs };
    const f = await amazonTranslate(text, it.direction);
    return { ...f, usedFallback: true, firstMs: Math.min(r.totalMs, C.CONV_LLM_BUDGET_MS) + f.totalMs, totalMs: Math.min(r.totalMs, C.CONV_LLM_BUDGET_MS) + f.totalMs, inTok: r.inTok, outTok: r.outTok };
  });
}
if (ONLY !== 'conv') {
  for (const [k, m] of Object.entries(MODELS)) cap(`sim-${k}${k === 'micro' ? ' (current)' : ''}`, (it, text, ctx) => simPhrase(m, text, ctx));
  cap('sim-fast (Amazon Translate phrases)', (it, text) => simPhrase('fast', text, []));
}

/** Conversation: ASR finals translated one by one (as useLiveTranslate does), scene context in order. */
async function runConv(cand, input) {
  const out = [];
  const scenes = [...new Set(items.map((i) => i.scene))];
  await pool(scenes, 6, async (scene) => {
    const ctx = [];
    for (const it of items.filter((i) => i.scene === scene)) {
      const lang = it.direction === 'en-ja' ? 'en-US' : 'ja-JP';
      const segs = input === 'clean' ? [it.source] : asrOf(it, lang, null).finals.map((f) => f.text);
      const parts = [];
      for (const s of segs) {
        const r = await cand.fn(it, s, ctx.slice());
        parts.push(r);
        ctx.push({ lang, text: s, translated: r.out });
      }
      out.push({ it, src: segs.join(' '), parts });
    }
  });
  return out;
}

/** Captions / translate mode (en only): ASR events -> Segmenter (balanced; fast for sim-fast) -> phrases. */
async function runCap(cand, input) {
  return pool(enItems, 6, async (it) => {
    const speed = cand.name.startsWith('sim-fast') ? 'fast' : 'balanced';
    const phrases = input === 'clean' ? [it.source] : segment(asrOf(it, 'en-US', null).events, speed);
    const ctx = [];
    const parts = [];
    for (const p of phrases) {
      const r = await cand.fn(it, p, ctx.slice(-2));
      parts.push({ ...r, phrase: p });
      ctx.push({ en: p, ja: r.out });
    }
    return { it, src: phrases.join(' | '), parts };
  });
}

const med = (a) => { const s = a.filter((x) => x !== undefined).sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };
const p90 = (a) => { const s = a.filter((x) => x !== undefined).sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * 0.9))] : null; };

const results = [];
for (const cand of cands) {
  for (const input of ['asr', 'clean']) {
    const t = now();
    const rows = cand.surface === 'conversation' ? await runConv(cand, input) : await runCap(cand, input);
    const scored = await pool(rows, 8, async (r) => {
      const out = r.parts.map((p) => p.out).join(cand.surface === 'captions' || r.it.direction === 'en-ja' ? '' : ' ');
      const j = await judge(r.it, out);
      const kept = r.it.mustKeep.map((t) => keptTerm(out, t));
      return { id: r.it.id, direction: r.it.direction, category: r.it.category, input: r.src, out, phrases: cand.surface === 'captions' ? r.parts.map((p) => p.phrase) : undefined, score: j.score, reversed: j.reversed, reason: j.reason, kept, chrF: +chrF(out, r.it.refs[0]).toFixed(3), firstMs: r.parts[0]?.firstMs, totalMs: r.parts.reduce((a, p) => a + (p.totalMs ?? 0), 0), calls: r.parts.length, fallbacks: r.parts.filter((p) => p.usedFallback).length, inTok: r.parts.reduce((a, p) => a + (p.inTok ?? 0), 0), outTok: r.parts.reduce((a, p) => a + (p.outTok ?? 0), 0), chars: r.parts.reduce((a, p) => a + (p.chars ?? 0), 0), perCallFirst: r.parts.map((p) => p.firstMs) };
    });
    for (const dir of ['en-ja', 'ja-en', 'all']) {
      const rr = scored.filter((x) => dir === 'all' || x.direction === dir);
      if (!rr.length) continue;
      const kept = rr.flatMap((x) => x.kept);
      const model = Object.values(MODELS).find((m) => cand.name.includes(Object.keys(MODELS).find((k) => MODELS[k] === m)));
      const audioSec = rr.reduce((a, x) => a + asrOf(items.find((i) => i.id === x.id), x.direction === 'en-ja' ? 'en-US' : 'ja-JP', null).audioMs, 0) / 1000;
      const llmUsd = model && !cand.name.startsWith('sim-fast') ? rr.reduce((a, x) => a + (x.inTok * PRICE[model].in + x.outTok * PRICE[model].out) / 1e6, 0) : 0;
      const trUsd = rr.reduce((a, x) => a + (x.chars * TRANSLATE_PER_MCHAR) / 1e6, 0);
      results.push({
        surface: cand.surface, candidate: cand.name, input, direction: dir, n: rr.length,
        meanScore: +(rr.reduce((a, x) => a + x.score, 0) / rr.length).toFixed(2),
        score4plus: rr.filter((x) => x.score >= 4).length,
        reversed: rr.filter((x) => x.reversed).length,
        properNouns: `${kept.filter(Boolean).length}/${kept.length}`,
        chrF: +(rr.reduce((a, x) => a + x.chrF, 0) / rr.length).toFixed(3),
        firstMsMedian: med(rr.flatMap((x) => x.perCallFirst)), firstMsP90: p90(rr.flatMap((x) => x.perCallFirst)),
        totalMsMedian: med(rr.map((x) => x.totalMs)),
        calls: rr.reduce((a, x) => a + x.calls, 0), fallbacks: rr.reduce((a, x) => a + x.fallbacks, 0),
        // Cost per hour of continuous speech, scaled from the eval audio length.
        usdPerHour: +(((llmUsd + trUsd) / audioSec) * 3600).toFixed(3),
        rows: dir === 'all' ? undefined : rr,
      });
    }
    console.log(`${cand.surface} | ${cand.name} | ${input}: ${Math.round((now() - t) / 1000)} s`);
  }
}

const out = {
  measuredAt: new Date().toISOString(), region, items: items.length, vocab: VOCAB || null, terminology: TERMINOLOGY || null,
  judge: { model: JUDGE_MODEL, temperature: 0, system: JUDGE_SYSTEM },
  prices: { ...PRICE, amazonTranslatePerMillionChars: TRANSLATE_PER_MCHAR },
  asr: asrSummary, results,
};
writeFileSync(OUT, JSON.stringify(out, null, 1));
console.log('\nASR');
for (const a of asrSummary) console.log(`  ${a.mode}${a.vocab ? ` +${a.vocab}` : ''} ${a.lang}: ${a.metric} ${a.errorRate} exact ${a.exact}/${a.n} terms raw ${a.termRecallRaw ?? '-'} norm ${a.termRecallNormalized ?? '-'} lang ${a.langIdOk ?? '-'}`);
console.log('\nsurface | candidate | input | dir | n | score | >=4 | reversed | nouns | chrF | first med/p90 | total med | fallbacks | $/h');
for (const r of results) console.log(`${r.surface} | ${r.candidate} | ${r.input} | ${r.direction} | ${r.n} | ${r.meanScore} | ${r.score4plus} | ${r.reversed} | ${r.properNouns} | ${r.chrF} | ${r.firstMsMedian}/${r.firstMsP90} | ${r.totalMsMedian} | ${r.fallbacks}/${r.calls} | ${r.usdPerHour}`);
console.log(`\nwrote ${OUT}`);
