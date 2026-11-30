import { useEffect, useState } from 'react';
import { errorMessage } from './aws';
import { postEvent } from './team';
import { distanceM } from './venues';
import { isRecording, recordPosition, setRecordingPref } from './timeline/locLog';

/**
 * Shares my GPS position with the team while the app is open (any tab).
 * Browsers cannot track in the background, so updates stop when the screen
 * is off or the app is closed.
 */
export interface GeoState {
  on: boolean;
  last?: { lat: number; lng: number; acc: number; ts: number; venue?: string };
  posted?: number;
  error?: string;
}

const PREF = 'geoShare';
const MIN_INTERVAL_MS = 15_000; // when moving
const HEARTBEAT_MS = 60_000; // when standing still
const MIN_MOVE_M = 25;

let state: GeoState = { on: false };
let watchId: number | undefined;
let lastPost: { lat: number; lng: number; ts: number } | undefined;
const listeners = new Set<(s: GeoState) => void>();

function set(patch: Partial<GeoState>) {
  state = { ...state, ...patch };
  listeners.forEach((fn) => fn(state));
}

async function onPosition(p: GeolocationPosition) {
  const pos = { lat: p.coords.latitude, lng: p.coords.longitude, acc: Math.round(p.coords.accuracy), ts: Date.now() };
  set({ last: { ...state.last, ...pos }, error: undefined });
  // Timeline recording is separate from sharing: it stores coarse samples on this device only.
  if (isRecording()) void recordPosition(pos.lat, pos.lng, pos.ts);
  if (!state.on) return; // recording only, nothing is sent to the team
  const since = lastPost ? pos.ts - lastPost.ts : Infinity;
  const moved = lastPost ? distanceM(lastPost, pos) : Infinity;
  if (since < MIN_INTERVAL_MS || (moved < MIN_MOVE_M && since < HEARTBEAT_MS)) return;
  lastPost = pos;
  try {
    const e = await postEvent({ kind: 'gps', lat: pos.lat, lng: pos.lng, acc: pos.acc });
    set({ posted: e.ts, last: { ...pos, venue: e.venue } });
  } catch (err) {
    lastPost = undefined;
    set({ error: errorMessage(err) });
  }
}

function startWatch() {
  if (watchId !== undefined) return;
  if (!('geolocation' in navigator)) return set({ on: false, error: 'この端末は位置情報に対応していません' });
  watchId = navigator.geolocation.watchPosition(onPosition, (err) => {
    set({ error: err.code === err.PERMISSION_DENIED ? '位置情報の使用が許可されていません。ブラウザの設定で許可してください。' : `位置を取得できません (${err.message})` });
    if (err.code === err.PERMISSION_DENIED) {
      stopSharing();
      setTimelineRecording(false);
    }
  }, { enableHighAccuracy: true, maximumAge: 10_000, timeout: 30_000 });
}

/** The position watch runs while sharing or timeline recording needs it. */
function syncWatch() {
  if (state.on || isRecording()) return startWatch();
  if (watchId !== undefined) navigator.geolocation.clearWatch(watchId);
  watchId = undefined;
}

export function startSharing() {
  localStorage.setItem(PREF, 'on');
  if (!('geolocation' in navigator)) return set({ on: false, error: 'この端末は位置情報に対応していません' });
  set({ on: true, error: undefined });
  syncWatch();
}

export function stopSharing() {
  localStorage.setItem(PREF, 'off');
  lastPost = undefined;
  set({ on: false });
  syncWatch();
}

/** Turns timeline recording on or off (default off). Works without sharing. */
export function setTimelineRecording(on: boolean) {
  setRecordingPref(on);
  set({}); // notify listeners
  syncWatch();
}

/** Resume sharing and/or timeline recording after a reload if the user had them on. */
export function resumeSharing() {
  if (localStorage.getItem(PREF) === 'on') startSharing();
  else if (isRecording()) syncWatch();
}

export function useGeoShare(): GeoState {
  const [s, setS] = useState(state);
  useEffect(() => {
    listeners.add(setS);
    return () => void listeners.delete(setS);
  }, []);
  return s;
}
