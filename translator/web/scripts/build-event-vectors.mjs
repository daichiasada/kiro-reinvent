// Embeds every event in src/data/events.json with Titan Text Embeddings v2
// (256 dims, normalized), quantizes to int8 and writes:
//   src/data/eventVectors.bin  (count x 256 int8, row order = manifest.ids)
//   src/data/eventVectors.json (manifest: model, dims, count, ids, generatedAt, tokens)
// Usage: node scripts/build-event-vectors.mjs [--check]
// Needs AWS credentials in the environment. Region is us-west-2.
import { readFileSync, writeFileSync } from 'node:fs';
import { BedrockRuntimeClient, InvokeModelCommand } from '@aws-sdk/client-bedrock-runtime';

const MODEL = 'amazon.titan-embed-text-v2:0';
const DIMS = 256;
const dir = new URL('../src/data/', import.meta.url);
const { events } = JSON.parse(readFileSync(new URL('events.json', dir), 'utf8'));

const TRACK_JA = {};
const src = readFileSync(new URL('../src/lib/recoMeta.ts', import.meta.url), 'utf8');
for (const m of src.matchAll(/^\s{2}([A-Z]{3}): \{ id: '[A-Z]+', ja: '([^']+)', en: '([^']+)'/gm)) {
  TRACK_JA[m[1]] = m[3]; // English track name: titles are English
}
const textOf = (e) => {
  const p = /^([A-Z]+)\d+/.exec(e.code || '')?.[1];
  return [e.title, TRACK_JA[p], e.label].filter(Boolean).join(' | ');
};

if (process.argv.includes('--check')) {
  const man = JSON.parse(readFileSync(new URL('eventVectors.json', dir), 'utf8'));
  const bin = readFileSync(new URL('eventVectors.bin', dir));
  const ok = man.count === events.length && man.dims === DIMS && bin.length === man.count * man.dims &&
    man.ids.length === events.length && events.every((e, i) => man.ids[i] === e.id);
  console.log(`events=${events.length} manifest.count=${man.count} dims=${man.dims} bytes=${bin.length} model=${man.model} ok=${ok}`);
  process.exit(ok ? 0 : 1);
}

const client = new BedrockRuntimeClient({ region: 'us-west-2' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let tokens = 0;
async function embed(text) {
  for (let a = 0; ; a++) {
    try {
      const r = await client.send(new InvokeModelCommand({
        modelId: MODEL, contentType: 'application/json', accept: 'application/json',
        body: JSON.stringify({ inputText: text, dimensions: DIMS, normalize: true }),
      }));
      const j = JSON.parse(new TextDecoder().decode(r.body));
      tokens += j.inputTextTokenCount || 0;
      return j.embedding;
    } catch (e) {
      if (a >= 6 || !/Throttl|TooMany|ServiceUnavailable|Timeout/i.test(e.name + e.message)) throw e;
      await sleep(500 * 2 ** a);
    }
  }
}

// Repeats share a title, so embed each distinct text once.
const texts = events.map(textOf);
const distinct = [...new Set(texts)];
const vec = new Map();
let next = 0;
async function worker() {
  while (next < distinct.length) {
    const t = distinct[next++];
    vec.set(t, await embed(t));
    if (next % 200 === 0) console.log(`${next}/${distinct.length}`);
  }
}
await Promise.all(Array.from({ length: 6 }, worker));

const bin = Buffer.alloc(events.length * DIMS);
texts.forEach((t, i) => {
  const v = vec.get(t);
  for (let d = 0; d < DIMS; d++) bin.writeInt8(Math.max(-127, Math.min(127, Math.round(v[d] * 127))), i * DIMS + d);
});
writeFileSync(new URL('eventVectors.bin', dir), bin);
writeFileSync(new URL('eventVectors.json', dir), JSON.stringify({
  model: MODEL, dims: DIMS, normalized: true, quant: 'int8 (round(x*127))', count: events.length,
  distinctTexts: distinct.length, inputTokens: tokens, generatedAt: new Date().toISOString(),
  ids: events.map((e) => e.id),
}));
console.log(`done events=${events.length} distinct=${distinct.length} tokens=${tokens} bytes=${bin.length}`);
