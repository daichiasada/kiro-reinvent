// One utterance from the mic: opens Transcribe Streaming, waits for the first usable final result,
// then always closes the mic again (so Android can leave call mode and Bluetooth goes back to A2DP,
// see VOICE_DESIGN.md 調査結果 3).
import { startTranscription, type Lang, type TranscriptionSession } from '../lib/transcribe';
import { acquireMic } from '../lib/micLease';
import { stopSpeaking } from '../lib/tts';
import { earcon } from './earcon';
import { isNoise } from './intentRules';

export interface ListenOptions {
  /** Give up when nothing was heard for this long. */
  timeoutMs?: number;
  /** After speech started, wait at most this long for the final result. */
  maxMs?: number;
  lang?: Lang;
  onPartial?: (text: string) => void;
  /** Called once the mic is open and the stream is ready. */
  onOpen?: () => void;
  signal?: AbortSignal;
  /** Play the start / end tones (default true). */
  tones?: boolean;
}

/**
 * Resolves with the first final, non-noise transcript, or '' on timeout / abort.
 * Rejects when the mic or the stream cannot be opened (permission, network).
 */
export async function listenOnce(o: ListenOptions = {}): Promise<string> {
  const timeoutMs = o.timeoutMs ?? 8000;
  const maxMs = o.maxMs ?? 15000;
  stopSpeaking(); // the reply audio must not be transcribed
  if (o.signal?.aborted) return '';
  if (o.tones !== false) await earcon('start');

  try {
    return await capture(o, timeoutMs, maxMs);
  } finally {
    if (o.tones !== false) void earcon('end');
  }
}

/** The mic part of listenOnce: settles exactly once, and every path closes the stream. */
function capture(o: ListenOptions, timeoutMs: number, maxMs: number): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    let session: TranscriptionSession | undefined;
    let settled = false;
    let heard = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const releaseMic = acquireMic('voice'); // the 会話 tab's always-on listening yields while this runs
    const finish = (text: string, err?: unknown) => {
      if (settled) return;
      settled = true;
      releaseMic();
      clearTimeout(timer);
      session?.stop();
      o.signal?.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve(text);
    };
    const onAbort = () => finish('');
    o.signal?.addEventListener('abort', onAbort);
    const arm = (ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => finish(''), ms);
    };

    startTranscription({
      mode: o.lang ?? 'ja-JP',
      onEvent: (e) => {
        if (settled) return;
        if (e.partial) {
          if (!heard && !isNoise(e.text)) {
            heard = true;
            arm(maxMs); // speech started: allow time for the sentence to finish
          }
          o.onPartial?.(e.text);
          return;
        }
        if (!isNoise(e.text)) finish(e.text);
      },
      onEnd: (err) => finish('', err),
    }).then(
      (s) => {
        if (settled) return s.stop(); // aborted while connecting
        session = s;
        arm(timeoutMs);
        o.onOpen?.();
      },
      (err) => finish('', err),
    );
  });
}
