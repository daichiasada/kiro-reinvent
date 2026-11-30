// Thin network adapters (Bedrock, Polly, Amazon Translate) for the interpretation engine.
import { ConverseStreamCommand } from '@aws-sdk/client-bedrock-runtime';
import { SynthesizeSpeechCommand } from '@aws-sdk/client-polly';
import { bedrock, polly } from '../lib/aws';
import { translateText } from '../lib/translate';
import { getConfig } from '../config';
import type { EngineDeps } from './engine';
import { InterpretEngine } from './engine';
import { PcmPlayer } from './pcmPlayer';

export const SIM_MODEL_DEFAULT = 'us.amazon.nova-micro-v1:0';

async function* novaStream(system: string, user: string, signal: AbortSignal): AsyncIterable<string> {
  const res = await bedrock().send(
    new ConverseStreamCommand({
      modelId: getConfig().simModelId ?? SIM_MODEL_DEFAULT,
      system: [{ text: system }],
      messages: [{ role: 'user', content: [{ text: user }] }],
      inferenceConfig: { maxTokens: 200, temperature: 0.2 },
    }),
    { abortSignal: signal },
  );
  for await (const ev of res.stream ?? []) {
    const t = ev.contentBlockDelta?.delta?.text;
    if (t) yield t;
  }
}

/** Polly SynthesizeSpeech as a PCM byte stream (Kazuha, neural, 16 kHz). */
export async function pollyPcm(ssml: string, signal: AbortSignal): Promise<ReadableStream<Uint8Array>> {
  const res = await polly().send(
    new SynthesizeSpeechCommand({
      Text: ssml,
      TextType: 'ssml',
      VoiceId: 'Kazuha',
      Engine: 'neural',
      OutputFormat: 'pcm',
      SampleRate: '16000',
      LanguageCode: 'ja-JP',
    }),
    { abortSignal: signal },
  );
  const body = res.AudioStream;
  if (!body) throw new Error('Polly returned no audio');
  try {
    return body.transformToWebStream() as ReadableStream<Uint8Array>;
  } catch {
    // Not streamable in this environment: deliver the whole (short) phrase as one chunk.
    const bytes = await body.transformToByteArray();
    return new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(bytes);
        c.close();
      },
    });
  }
}

export type EngineCallbacks = Pick<
  EngineDeps,
  'onSourceText' | 'onTranslation' | 'onSpeakingChange' | 'onMetric' | 'onError'
>;

/** Creates the engine wired to Bedrock Nova Micro, Amazon Translate (fallback) and Polly. */
export function createAwsInterpreter(cb: EngineCallbacks): { engine: InterpretEngine; player: PcmPlayer } {
  const player = new PcmPlayer({ onSpeakingChange: cb.onSpeakingChange });
  const engine = new InterpretEngine({
    ...cb,
    translator: { stream: novaStream, fallback: (t) => translateText(t, 'en-US') },
    synth: pollyPcm,
    player,
  });
  return { engine, player };
}
