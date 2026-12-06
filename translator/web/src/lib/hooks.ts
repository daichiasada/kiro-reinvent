import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { errorMessage } from './aws';
import { startTranscription, type Lang, type ListenMode, type TranscriptEvent, type Stability, type TranscriptionSession } from './transcribe';
import { translateText, translateUtterance } from './translate';
import type { ConvTurn } from '../sim/convTranslate';
import { onSpeakingChange } from './tts';
import { createAwsInterpreter } from '../sim/adapters';
import type { InterpretEngine } from '../sim/engine';

export type ListenState = 'idle' | 'connecting' | 'live' | 'error';

/**
 * Owns one Transcribe streaming session at a time. With `autoRestart`, the
 * session reconnects after network drops (useful during long keynotes).
 */
export function useTranscriber(onEvent: (e: TranscriptEvent) => void, opts: { autoRestart?: boolean; stability?: Stability } = {}) {
  const [state, setState] = useState<ListenState>('idle');
  const [mode, setMode] = useState<ListenMode | null>(null);
  const [level, setLevel] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const session = useRef<TranscriptionSession | null>(null);
  const token = useRef(0);
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;

  const stop = useCallback(() => {
    token.current++;
    session.current?.stop();
    session.current = null;
    setMode(null);
    setState('idle');
    setLevel(0);
  }, []);

  const start = useCallback(
    async (m: ListenMode) => {
      session.current?.stop();
      session.current = null;
      const my = ++token.current;
      setMode(m);
      setState('connecting');
      setError(null);
      try {
        const s = await startTranscription({
          mode: m,
          stability: opts.stability,
          onEvent: (e) => onEventRef.current(e),
          onLevel: setLevel,
          onEnd: (err) => {
            if (my !== token.current) return;
            session.current = null;
            setError(errorMessage(err));
            if (opts.autoRestart) {
              setState('connecting');
              setTimeout(() => my === token.current && void start(m), 1000);
            } else {
              setState('error');
              setMode(null);
            }
          },
        });
        if (my !== token.current) return s.stop(); // superseded while connecting
        session.current = s;
        setState('live');
      } catch (err) {
        if (my !== token.current) return;
        setError(errorMessage(err));
        setState('error');
        setMode(null);
      }
    },
    [opts.autoRestart, opts.stability],
  );

  // Mute the mic while our own TTS is playing so it isn't transcribed again.
  useEffect(() => onSpeakingChange((speaking) => session.current?.setMuted(speaking)), []);
  useEffect(() => () => {
    token.current++;
    session.current?.stop();
  }, []);

  return { state, mode, level, error, start, stop };
}

export interface Utterance {
  id: string;
  lang: Lang;
  original: string;
  translated: string;
  partial: boolean;
  /** Translation of the final text failed (translated stays empty). */
  failed?: boolean;
}

/**
 * Turns transcript events into translated utterances. Partial results are
 * translated at most every `partialIntervalMs` so the translation keeps up
 * with speech; final results are translated immediately. Out-of-order
 * responses are discarded with a per-utterance sequence number.
 */
export function useLiveTranslate(opts: { onFinal?: (u: Utterance) => void; partialIntervalMs?: number; max?: number } = {}) {
  const interval = opts.partialIntervalMs ?? 600;
  const max = opts.max ?? 200;
  const [items, setItems] = useState<Utterance[]>([]);
  const meta = useRef(new Map<string, { seq: number; lastAt: number; timer?: number; latest: TranscriptEvent }>());
  const onFinalRef = useRef(opts.onFinal);
  onFinalRef.current = opts.onFinal;
  /** Finished turns of this session, given to the LLM as context. */
  const turns = useRef<ConvTurn[]>([]);

  const patch = useCallback(
    (id: string, p: Partial<Utterance>, init?: Utterance) =>
      setItems((prev) => {
        const i = prev.findIndex((x) => x.id === id);
        if (i < 0) return init ? [...prev, { ...init, ...p }].slice(-max) : prev;
        const next = prev.slice();
        next[i] = { ...next[i], ...p };
        return next;
      }),
    [max],
  );

  const run = useCallback(
    async (ev: TranscriptEvent) => {
      const m = meta.current.get(ev.id)!;
      const seq = ++m.seq;
      m.lastAt = Date.now();
      try {
        // Partials: Amazon Translate (fast, shown while speaking). Finals: LLM with context, Translate fallback.
        const translated = ev.partial ? await translateText(ev.text, ev.lang) : await translateUtterance(ev.text, ev.lang, turns.current);
        if (seq !== m.seq) return;
        patch(ev.id, { translated });
        if (!ev.partial) {
          meta.current.delete(ev.id);
          turns.current = [...turns.current, { lang: ev.lang, text: ev.text, translated }].slice(-3);
          onFinalRef.current?.({ id: ev.id, lang: ev.lang, original: ev.text, translated, partial: false });
        }
      } catch (err) {
        console.warn('translate failed', err);
        // A final utterance still goes to history (original only), so a network blip does not lose what was said.
        if (ev.partial || seq !== m.seq) return;
        meta.current.delete(ev.id);
        // Drop the translation of an earlier partial: it would read as a complete translation of the final text.
        patch(ev.id, { failed: true, translated: '' });
        onFinalRef.current?.({ id: ev.id, lang: ev.lang, original: ev.text, translated: '', partial: false, failed: true });
      }
    },
    [patch],
  );

  const push = useCallback(
    (ev: TranscriptEvent) => {
      patch(
        ev.id,
        { original: ev.text, partial: ev.partial, lang: ev.lang },
        { id: ev.id, lang: ev.lang, original: ev.text, translated: '', partial: ev.partial },
      );
      let m = meta.current.get(ev.id);
      if (!m) meta.current.set(ev.id, (m = { seq: 0, lastAt: 0, latest: ev }));
      m.latest = ev;
      if (!ev.partial) {
        clearTimeout(m.timer);
        void run(ev);
        return;
      }
      const wait = interval - (Date.now() - m.lastAt);
      if (wait <= 0) void run(ev);
      else if (m.timer === undefined) {
        const mm = m;
        mm.timer = window.setTimeout(() => {
          mm.timer = undefined;
          if (mm.latest.partial) void run(mm.latest);
        }, wait);
      }
    },
    [interval, patch, run],
  );

  /** Adds a typed (non-spoken) utterance. */
  const addText = useCallback(
    (text: string, lang: Lang) =>
      push({ id: `typed-${Date.now()}`, text, lang, partial: false }),
    [push],
  );

  const clear = useCallback(() => {
    turns.current = [];
    setItems([]);
  }, []);

  /** Removes an utterance that was shown but must not count (junk English heard while Japanese is spoken, echo). Nothing is recorded. */
  const drop = useCallback((id: string) => {
    const m = meta.current.get(id);
    if (m) {
      clearTimeout(m.timer);
      m.seq++; // a translation still in flight is discarded when it returns
      meta.current.delete(id);
    }
    setItems((prev) => (prev.some((x) => x.id === id) ? prev.filter((x) => x.id !== id) : prev));
  }, []);
  return { items, push, addText, clear, drop };
}

/**
 * Live subtitles from the simultaneous-interpretation engine (screen only, nothing is spoken): English stable
 * words are cut into phrases, translated by Nova Micro (Amazon Translate as fallback) and appended to the
 * Japanese line of their utterance. On-screen text of a phrase may be revised until the phrase is done.
 */
export function useSimCaptions(opts: { max?: number; /** Speak the Japanese (announcement standby). Default off: captions are silent. */ speak?: boolean; onSpeakingChange?: (speaking: boolean) => void } = {}) {
  const max = opts.max ?? 200;
  const speakRef = useRef(!!opts.speak);
  speakRef.current = !!opts.speak;
  const speakingCb = useRef(opts.onSpeakingChange);
  speakingCb.current = opts.onSpeakingChange;
  const [items, setItems] = useState<Utterance[]>([]);
  const engine = useRef<InterpretEngine | null>(null);
  const phrases = useRef(new Map<string, Map<number, string>>());

  useEffect(() => {
    const { engine: e } = createAwsInterpreter({
      onTranslation: (ja, _revisable, chunkId, sourceId) => {
        let m = phrases.current.get(sourceId);
        if (!m) phrases.current.set(sourceId, (m = new Map()));
        m.set(chunkId, ja);
        const joined = [...m.entries()].sort((a, b) => a[0] - b[0]).map((x) => x[1]).join('');
        setItems((prev) => prev.map((u) => (u.id === sourceId ? { ...u, translated: joined } : u)));
      },
      onError: (err) => console.warn('interpret failed', err),
      onSpeakingChange: (s) => speakingCb.current?.(s),
    });
    e.setMuted(!speakRef.current);
    engine.current = e;
    return () => {
      e.stop();
      engine.current = null;
    };
  }, []);

  useEffect(() => engine.current?.setMuted(!opts.speak), [opts.speak]);

  const push = useCallback(
    (ev: TranscriptEvent) => {
      setItems((prev) => {
        const i = prev.findIndex((x) => x.id === ev.id);
        if (i < 0) return [...prev, { id: ev.id, lang: ev.lang, original: ev.text, translated: '', partial: ev.partial }].slice(-max);
        const next = prev.slice();
        next[i] = { ...next[i], original: ev.text, partial: ev.partial };
        return next;
      });
      engine.current?.handleTranscript(ev);
    },
    [max],
  );

  const clear = useCallback(() => {
    phrases.current.clear();
    setItems([]);
  }, []);
  return { items, push, clear };
}

const MAX_CAMERA_RETRIES = 4;

/**
 * Rear camera stream attached to a <video>. When the stream ends (the OS reclaims the camera after
 * the page was backgrounded) or the video stalls, it is acquired again once the page is visible.
 */
export function useCamera(videoRef: RefObject<HTMLVideoElement | null>, enabled: boolean) {
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let stream: MediaStream | undefined;
    let cancelled = false;
    let pending = false;
    let denied = false; // permission denied or no camera: do not re-prompt on every tab switch
    let attempts = 0; // re-acquires since the last stream that stayed alive
    let acquiredAt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const release = () => {
      stream?.getTracks().forEach((t) => { t.onended = null; t.stop(); });
      stream = undefined;
    };
    const live = () => stream?.getVideoTracks().some((t) => t.readyState === 'live') ?? false;
    const retryLater = () => {
      if (attempts >= MAX_CAMERA_RETRIES) return setError('カメラが繰り返し切断されました。他のアプリがカメラを使っていないか確認してください。');
      const delay = 500 * 2 ** attempts++;
      clearTimeout(timer);
      timer = setTimeout(() => document.visibilityState === 'visible' && acquire(), delay);
    };
    const acquire = () => {
      if (pending || cancelled) return;
      pending = true;
      navigator.mediaDevices
        .getUserMedia({
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
          audio: false,
        })
        .then((s) => {
          if (cancelled) return s.getTracks().forEach((t) => t.stop());
          release();
          stream = s;
          acquiredAt = Date.now();
          s.getVideoTracks().forEach((t) => {
            t.onended = () => {
              if (Date.now() - acquiredAt > 10_000) attempts = 0; // it ran fine for a while
              if (document.visibilityState === 'visible') retryLater();
            };
          });
          if (videoRef.current) {
            videoRef.current.srcObject = s;
            void videoRef.current.play().catch(() => undefined);
          }
          denied = false;
          setError(null);
        })
        .catch((err) => {
          denied = err instanceof DOMException && ['NotAllowedError', 'SecurityError', 'NotFoundError'].includes(err.name);
          setError(errorMessage(err));
        })
        .finally(() => { pending = false; });
    };
    const onVisible = () => {
      if (document.visibilityState !== 'visible' || cancelled || denied) return;
      if (!live()) {
        attempts = 0; // an explicit return to the page starts a fresh series
        return acquire();
      }
      const v = videoRef.current;
      if (v?.paused) void v.play().catch(() => undefined);
    };
    acquire();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
      release();
    };
  }, [enabled, videoRef]);
  return error;
}

/** Keeps the screen on while `active` (Screen Wake Lock API). */
export function useWakeLock(active: boolean) {
  useEffect(() => {
    if (!active || !('wakeLock' in navigator)) return;
    let lock: WakeLockSentinel | undefined;
    const acquire = () =>
      navigator.wakeLock.request('screen').then((l) => (lock = l)).catch(() => undefined);
    void acquire();
    const onVisible = () => document.visibilityState === 'visible' && void acquire();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      void lock?.release();
    };
  }, [active]);
}

const touchLandscape = () => (typeof window.matchMedia === 'function' ? window.matchMedia('(orientation: landscape) and (pointer: coarse)') : undefined);
// Touch devices only: a wide desktop window must not rotate the subtitles.
export const isLandscapeNow = () =>
  typeof window === 'undefined' ? false
    : touchLandscape() ? !!touchLandscape()?.matches
    : !!window.screen?.orientation?.type?.startsWith('landscape') && 'ontouchstart' in window;

/**
 * Tracks the device orientation. Reads the `(orientation: landscape)` media query on touch devices (falls back to `screen.orientation.type`),
 * and listens to both the media query and the Screen Orientation API `change` events. `onChange` fires only on a real change
 * (not on mount); the current value is returned for the initial state.
 */
export function useLandscape(onChange: (landscape: boolean) => void): boolean {
  const [landscape, setLandscape] = useState(isLandscapeNow);
  const cb = useRef(onChange);
  cb.current = onChange;
  useEffect(() => {
    let last = isLandscapeNow();
    const update = () => {
      const now = isLandscapeNow();
      if (now === last) return;
      last = now;
      setLandscape(now);
      cb.current(now);
    };
    const so = window.screen?.orientation;
    const mq = touchLandscape();
    so?.addEventListener?.('change', update);
    mq?.addEventListener?.('change', update);
    return () => {
      so?.removeEventListener?.('change', update);
      mq?.removeEventListener?.('change', update);
    };
  }, []);
  return landscape;
}
