import { SynthesizeSpeechCommand, type VoiceId } from '@aws-sdk/client-polly';
import { polly } from './aws';
import type { Lang } from './transcribe';

// Neural voices from the Amazon Polly voice list.
const VOICES: Record<Lang, VoiceId> = { 'ja-JP': 'Kazuha', 'en-US': 'Joanna' };

type Listener = (speaking: boolean) => void;
const listeners = new Set<Listener>();
const queue: { text: string; lang: Lang; done?: () => void }[] = [];
const audio = new Audio();
let busy = false;
/** Bumped by stopSpeaking(), so audio still being fetched is dropped instead of played. */
let generation = 0;

/** Subscribe to speaking state, e.g. to mute the mic and avoid transcribing our own TTS. */
export function onSpeakingChange(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function setBusy(b: boolean) {
  busy = b;
  listeners.forEach((fn) => fn(b));
}

/** Queues text to be spoken with Amazon Polly. */
export function speak(text: string, lang: Lang) {
  if (!text.trim()) return;
  queue.push({ text, lang });
  if (!busy) void drain();
}

/** Like speak(), but resolves when this text has finished playing (or was dropped by stopSpeaking or an error). */
export function speakAsync(text: string, lang: Lang): Promise<void> {
  if (!text.trim()) return Promise.resolve();
  return new Promise((done) => {
    queue.push({ text, lang, done });
    if (!busy) void drain();
  });
}

const flush = () => queue.splice(0).forEach((q) => q.done?.());

export function stopSpeaking() {
  generation++;
  flush();
  audio.pause();
}

async function drain() {
  setBusy(true);
  try {
    while (queue.length) {
      const { text, lang, done } = queue.shift()!;
      const my = generation;
      try {
        const res = await polly().send(
          new SynthesizeSpeechCommand({
            Text: text,
            VoiceId: VOICES[lang],
            Engine: 'neural',
            OutputFormat: 'mp3',
            LanguageCode: lang,
          }),
        );
        // stopSpeaking() while the audio was being fetched: do not start it afterwards.
        if (!res.AudioStream || my !== generation) continue;
        const bytes = await res.AudioStream.transformToByteArray();
        if (my !== generation) continue;
        const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'audio/mpeg' }));
        try {
          audio.src = url;
          await audio.play();
          await new Promise<void>((resolve) => {
            audio.onended = audio.onpause = audio.onerror = () => resolve();
          });
        } finally {
          URL.revokeObjectURL(url);
        }
      } finally {
        done?.();
      }
    }
  } catch (err) {
    console.warn('TTS failed', err);
    flush();
  } finally {
    // Short tail so the mic does not catch the end of the playback. Text queued during the
    // tail would otherwise wait for the next speak() call, so drain it now.
    setTimeout(() => {
      setBusy(false);
      if (queue.length) void drain();
    }, 250);
  }
}
