import {
  StartStreamTranscriptionCommand,
  type StartStreamTranscriptionCommandInput,
} from '@aws-sdk/client-transcribe-streaming';
import { transcribe } from './aws';
import { openMic } from './mic';

export type Lang = 'ja-JP' | 'en-US';
/** A fixed language, or 'auto' = multi-language identification (ja-JP + en-US). */
export type ListenMode = Lang | 'auto';

/** One recognized word (punctuation is attached to the preceding word's text). */
export interface TranscriptWord {
  text: string;
  /** Partial results only: the word will not change in later updates. Always true in final results. */
  stable: boolean;
  /** Seconds from the start of the stream, when the service reports it. */
  start?: number;
  end?: number;
}

export interface TranscriptEvent {
  id: string;
  text: string;
  partial: boolean;
  lang: Lang;
  /** Word-level detail with stability flags (en-US only; absent when the service sends no items). */
  words?: TranscriptWord[];
}

export type Stability = 'low' | 'medium' | 'high';

export interface TranscriptionSession {
  stop(): void;
  setMuted(muted: boolean): void;
}

export interface StartOptions {
  mode: ListenMode;
  onEvent(e: TranscriptEvent): void;
  /** Called once if the stream fails or the service closes it. */
  onEnd(err?: unknown): void;
  onLevel?(level: number): void;
  /** en-US partial-result stability. 'high' settles words sooner and keeps them fixed (default 'medium'). */
  stability?: Stability;
}

type RawItem = { Type?: string; Content?: string; StartTime?: number; EndTime?: number; Stable?: boolean };

function wordsOf(items: RawItem[]): TranscriptWord[] {
  const out: TranscriptWord[] = [];
  for (const it of items) {
    const c = it.Content ?? '';
    if (!c) continue;
    if (it.Type === 'punctuation' && out.length) {
      out[out.length - 1].text += c;
      continue;
    }
    out.push({ text: c, stable: it.Stable !== false, start: it.StartTime, end: it.EndTime });
  }
  return out;
}

export async function startTranscription(o: StartOptions): Promise<TranscriptionSession> {
  const mic = await openMic(o.onLevel);
  let stopped = false;

  const input: StartStreamTranscriptionCommandInput = {
    MediaEncoding: 'pcm',
    MediaSampleRateHertz: 16000,
    AudioStream: (async function* () {
      for await (const chunk of mic.chunks) yield { AudioEvent: { AudioChunk: chunk } };
    })(),
  };
  if (o.mode === 'auto') {
    // Each result carries its own LanguageCode, so both people can speak freely.
    input.IdentifyMultipleLanguages = true;
    input.LanguageOptions = 'ja-JP,en-US';
    input.PreferredLanguage = 'ja-JP';
  } else {
    input.LanguageCode = o.mode;
    if (o.mode === 'en-US') {
      // Stable partials flicker less, which matters for live captions.
      input.EnablePartialResultsStabilization = true;
      input.PartialResultsStability = o.stability ?? 'medium';
    }
  }

  let response;
  try {
    response = await transcribe().send(new StartStreamTranscriptionCommand(input));
  } catch (err) {
    mic.stop();
    throw err;
  }

  void (async () => {
    try {
      for await (const event of response.TranscriptResultStream ?? []) {
        for (const r of event.TranscriptEvent?.Transcript?.Results ?? []) {
          const text = r.Alternatives?.[0]?.Transcript?.trim();
          if (!text || !r.ResultId) continue;
          const lang = (r.LanguageCode as Lang | undefined) ?? (o.mode === 'auto' ? 'ja-JP' : o.mode);
          const words = r.Alternatives?.[0]?.Items?.length ? wordsOf(r.Alternatives[0].Items) : undefined;
          o.onEvent({ id: r.ResultId, text, partial: !!r.IsPartial, lang, words });
        }
      }
      if (!stopped) o.onEnd(new Error('ストリームが終了しました'));
    } catch (err) {
      if (!stopped) o.onEnd(err);
    } finally {
      mic.stop();
    }
  })();

  return {
    stop() {
      stopped = true;
      mic.stop(); // ends the audio iterator, which closes the WebSocket cleanly
    },
    setMuted: mic.setMuted,
  };
}

export interface FeedOptions {
  /** Language of the stream (default en-US). */
  lang?: Lang;
  /** en-US partial-result stability (default 'high'). */
  stability?: Stability;
  onEvent(e: TranscriptEvent): void;
  /** Called once if the stream fails or the service ends it, not after stop(). */
  onEnd(err?: unknown): void;
}

/**
 * Transcription (English unless `lang` says otherwise) of audio that someone else owns (announcement standby, the
 * always-on 会話 listener): chunks come from `audio`,
 * the microphone stays open outside. Ends cleanly when `audio` ends; `stop()` is for giving up early.
 * startTranscription (conversation, captions, re:Voice) is not affected.
 */
export async function startTranscriptionOn(audio: AsyncIterable<Uint8Array>, o: FeedOptions): Promise<{ stop(): void }> {
  let stopped = false;
  const lang = o.lang ?? 'en-US';
  const response = await transcribe().send(
    new StartStreamTranscriptionCommand({
      MediaEncoding: 'pcm',
      MediaSampleRateHertz: 16000,
      LanguageCode: lang,
      ...(lang === 'en-US' ? { EnablePartialResultsStabilization: true, PartialResultsStability: o.stability ?? 'high' } : {}),
      AudioStream: (async function* () {
        for await (const chunk of audio) yield { AudioEvent: { AudioChunk: chunk } };
      })(),
    }),
  );
  void (async () => {
    try {
      for await (const event of response.TranscriptResultStream ?? []) {
        for (const r of event.TranscriptEvent?.Transcript?.Results ?? []) {
          const text = r.Alternatives?.[0]?.Transcript?.trim();
          if (!text || !r.ResultId) continue;
          const words = r.Alternatives?.[0]?.Items?.length ? wordsOf(r.Alternatives[0].Items) : undefined;
          o.onEvent({ id: r.ResultId, text, partial: !!r.IsPartial, lang, words });
        }
      }
      if (!stopped) o.onEnd();
    } catch (err) {
      if (!stopped) o.onEnd(err);
    }
  })();
  return { stop: () => { stopped = true; } };
}
