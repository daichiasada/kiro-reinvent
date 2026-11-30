// Headset buttons through the Media Session API (VOICE_DESIGN.md 調査結果 1 and 2).
// Chrome only routes media buttons to a page that is playing unmuted audio longer than 5 s, so a
// looping silent WAV (generated here, 10 s, volume 1 but all-zero samples) plays while the switch
// is on. A single press arrives as 'play' or 'pause' (Android toggles), a double press as 'nexttrack'.

export type HeadsetAction = 'press' | 'next' | 'previous' | 'stop';

const KEY = 'voiceHeadset';
const ACTIONS: [MediaSessionAction, HeadsetAction][] = [
  ['play', 'press'],
  ['pause', 'press'],
  ['nexttrack', 'next'],
  ['previoustrack', 'previous'],
  ['stop', 'stop'],
];

export const headsetPref = () => localStorage.getItem(KEY) === 'on';
export const setHeadsetPref = (on: boolean) => localStorage.setItem(KEY, on ? 'on' : 'off');

/** 10 s of 8 kHz 8-bit mono silence (value 128) as a WAV blob, about 80 KB, made once. */
function silentWav(seconds = 10, rate = 8000): Blob {
  const n = seconds * rate;
  const buf = new ArrayBuffer(44 + n);
  const v = new DataView(buf);
  const str = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF');
  v.setUint32(4, 36 + n, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, rate, true);
  v.setUint32(28, rate, true); // byte rate
  v.setUint16(32, 1, true); // block align
  v.setUint16(34, 8, true); // bits per sample
  str(36, 'data');
  v.setUint32(40, n, true);
  new Uint8Array(buf, 44).fill(128);
  return new Blob([buf], { type: 'audio/wav' });
}

let loop: HTMLAudioElement | undefined;
let loopUrl: string | undefined;
let enabled = false;
/** Label and busy flag last sent to the media notification ('' = nothing sent since enable). */
let lastSession = '';

function loopEl(): HTMLAudioElement {
  if (!loop) {
    loopUrl = URL.createObjectURL(silentWav());
    loop = new Audio(loopUrl);
    loop.loop = true;
    loop.volume = 1; // must not be 0 or muted, or Chrome treats it as "no audio"
    loop.setAttribute('data-testid', 'voice-silent-loop');
  }
  return loop;
}

/** Starts (or restarts) the silent loop. Needs a user gesture the first time. Returns false if blocked. */
export async function resumeLoop(): Promise<boolean> {
  if (!enabled) return false;
  const el = loopEl();
  if (!el.paused) return true;
  try {
    await el.play();
    return true;
  } catch {
    return false;
  }
}

/** Registers the handlers and starts the loop. Unsupported actions are skipped. */
export function enableHeadset(onAction: (a: HeadsetAction) => void): Promise<boolean> {
  enabled = true;
  lastSession = '';
  const ms = navigator.mediaSession;
  if (ms) {
    for (const [name, a] of ACTIONS) {
      try {
        ms.setActionHandler(name, () => onAction(a));
      } catch {
        // action not supported by this browser
      }
    }
  }
  return resumeLoop();
}

export function disableHeadset() {
  enabled = false;
  lastSession = '';
  const ms = navigator.mediaSession;
  if (ms) {
    for (const [name] of ACTIONS) {
      try {
        ms.setActionHandler(name, null);
      } catch {
        // ignore
      }
    }
    ms.playbackState = 'none';
    ms.metadata = null;
  }
  loop?.pause();
}

/**
 * Shows the state in the media notification / lock screen and tells Chrome whether a press
 * should read as play (idle, ready to listen) or pause (busy, press to stop).
 */
export function updateSession(stateLabel: string, busy: boolean) {
  const ms = navigator.mediaSession;
  if (!enabled || !ms) return;
  // Called on every state patch (partial transcripts too): rebuild the notification only on a change.
  const key = `${stateLabel}|${busy}`;
  if (key === lastSession) return;
  lastSession = key;
  try {
    ms.metadata = new MediaMetadata({
      title: 're:Voice',
      artist: stateLabel,
      album: 'イヤホンのボタンで話す',
      artwork: [{ src: '/voice/icon-192.png', sizes: '192x192', type: 'image/png' }, { src: '/voice/icon-512.png', sizes: '512x512', type: 'image/png' }],
    });
    ms.playbackState = busy ? 'playing' : 'paused';
  } catch {
    // MediaMetadata not available
  }
}
