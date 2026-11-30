import { InvokeModelCommand } from '@aws-sdk/client-bedrock-runtime';
import { getConfig } from '../config';
import { bedrock } from './aws';
import { type Prefs, hashText, interestText, saveQueryVec } from './reco';

/**
 * Query embedding for the recommendation. Only the interest text (track names,
 * typed keywords; never memo-derived terms) is sent to Bedrock; the event vectors are a bundled file
 * (src/data/eventVectors.bin, see RECOMMEND_SOURCES.md) loaded lazily.
 */
const DIMS = 256;

interface Vectors {
  ids: string[];
  data: Int8Array;
}
let vectors: Promise<Vectors> | undefined;
export function loadVectors(): Promise<Vectors> {
  return (vectors ??= (async () => {
    const [manifest, bin] = await Promise.all([
      import('../data/eventVectors.json').then((m) => m.default as unknown as { ids: string[]; dims: number }),
      import('../data/eventVectors.bin?url').then((m) => fetch(m.default)).then((r) => {
        if (!r.ok) throw new Error(`eventVectors.bin ${r.status}`);
        return r.arrayBuffer();
      }),
    ]);
    if (manifest.dims !== DIMS || bin.byteLength !== manifest.ids.length * DIMS) throw new Error('eventVectors mismatch');
    return { ids: manifest.ids, data: new Int8Array(bin) };
  })().catch((e) => {
    vectors = undefined;
    throw e;
  }));
}

/** Cosine similarity of the (unit length) query to every event: int8 dot / 127. */
export function similarities(q: number[], v: Vectors): Map<string, number> {
  const out = new Map<string, number>();
  for (let i = 0; i < v.ids.length; i++) {
    let d = 0;
    const o = i * DIMS;
    for (let k = 0; k < DIMS; k++) d += q[k] * v.data[o + k];
    out.set(v.ids[i], d / 127);
  }
  return out;
}

async function embed(text: string): Promise<number[]> {
  const res = await bedrock().send(
    new InvokeModelCommand({
      modelId: getConfig().embedModelId ?? 'amazon.titan-embed-text-v2:0',
      contentType: 'application/json',
      accept: 'application/json',
      body: JSON.stringify({ inputText: text, dimensions: DIMS, normalize: true }),
    }),
  );
  const j = JSON.parse(new TextDecoder().decode(res.body)) as { embedding?: number[] };
  if (!j.embedding || j.embedding.length !== DIMS) throw new Error('embedding response');
  return j.embedding;
}

export interface EmbedResult {
  sims?: Map<string, number>;
  prefs: Prefs;
  /** 'cache' = reused the stored vector, 'live' = called Bedrock, 'none' = nothing to embed, 'failed' = rules only. */
  source: 'cache' | 'live' | 'none' | 'failed';
  error?: string;
}

/** Returns similarities for the current interests, using the cached vector when the text is unchanged. */
export async function embedInterests(prefs: Prefs): Promise<EmbedResult> {
  const text = interestText(prefs);
  if (!text) return { prefs, source: 'none' };
  const hash = hashText(text);
  try {
    const v = await loadVectors();
    if (prefs.queryHash === hash && prefs.queryVec?.length === DIMS) return { prefs, sims: similarities(prefs.queryVec, v), source: 'cache' };
    const q = await embed(text);
    const next = { ...prefs, queryHash: hash, queryVec: q };
    await saveQueryVec(hash, q).catch(() => undefined);
    return { prefs: next, sims: similarities(q, v), source: 'live' };
  } catch (e) {
    return { prefs, source: 'failed', error: e instanceof Error ? e.message : String(e) };
  }
}
