import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { clampZoom, DIGITAL_MAX_ZOOM, pinchZoom, snapZoom } from './zoomMath';

export interface CameraZoom {
  zoom: number;
  min: number;
  max: number;
  step: number;
  /** true = the camera's own zoom (full resolution); false = digital zoom (CSS scale + center crop on capture). */
  native: boolean;
  /** Factor to crop captured frames by. 1 when the hardware already zooms. */
  digital: number;
  setZoom: (z: number) => void;
}

interface Caps { min: number; max: number; step: number; native: boolean }
const DIGITAL: Caps = { min: 1, max: DIGITAL_MAX_ZOOM, step: 0.1, native: false };

/**
 * Zoom for the live <video> from useCamera. Uses MediaStreamTrack zoom when the camera offers it
 * (many Android phones), otherwise zooms digitally. `gestureRef` receives two-finger pinch.
 */
export function useCameraZoom(
  videoRef: RefObject<HTMLVideoElement | null>,
  gestureRef: RefObject<HTMLElement | null>,
  enabled: boolean,
): CameraZoom {
  const [caps, setCaps] = useState<Caps>(DIGITAL);
  const [zoom, setZoomState] = useState(1);
  const track = useRef<MediaStreamTrack | null>(null);
  const zoomRef = useRef(1);
  const capsRef = useRef(caps);
  capsRef.current = caps;

  const apply = useCallback((z: number) => {
    zoomRef.current = z;
    setZoomState(z);
    const c = capsRef.current;
    const v = videoRef.current;
    if (c.native) {
      track.current?.applyConstraints({ advanced: [{ zoom: z } as MediaTrackConstraintSet] }).catch(() => undefined);
    } else if (v) {
      v.style.transform = z > 1 ? `scale(${z})` : '';
    }
  }, [videoRef]);

  const setZoom = useCallback((z: number) => {
    const c = capsRef.current;
    apply(snapZoom(z, c.min, c.max, c.step));
  }, [apply]);

  // Read what the camera supports once a stream is attached (and again if the stream is replaced).
  useEffect(() => {
    const v = videoRef.current;
    if (!enabled || !v) return;
    const read = () => {
      const t = (v.srcObject as MediaStream | null)?.getVideoTracks()[0] ?? null;
      if (t === track.current) return;
      track.current = t;
      const z = (t?.getCapabilities?.() as { zoom?: { min: number; max: number; step?: number } } | undefined)?.zoom;
      const next: Caps = z && z.max > z.min
        ? { min: z.min, max: Math.min(z.max, z.min * 10), step: z.step || 0.1, native: true }
        : DIGITAL;
      capsRef.current = next;
      setCaps(next);
      apply(clampZoom(1, next.min, next.max));
    };
    read();
    v.addEventListener('loadedmetadata', read);
    return () => {
      v.removeEventListener('loadedmetadata', read);
      track.current = null;
      v.style.transform = '';
    };
  }, [enabled, videoRef, apply]);

  // Two-finger pinch. Single touches pass through untouched (taps on labels, scrolling the caption list).
  useEffect(() => {
    const el = gestureRef.current;
    if (!enabled || !el) return;
    const pts = new Map<number, { x: number; y: number }>();
    let start: { dist: number; zoom: number } | null = null;
    const dist = () => {
      const [a, b] = [...pts.values()];
      return Math.hypot(a.x - b.x, a.y - b.y);
    };
    const down = (e: PointerEvent) => {
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pts.size === 2) start = { dist: dist(), zoom: zoomRef.current };
    };
    const move = (e: PointerEvent) => {
      if (!pts.has(e.pointerId)) return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pts.size === 2 && start) {
        const c = capsRef.current;
        setZoom(pinchZoom(start.zoom, start.dist, dist(), c.min, c.max));
      }
    };
    const up = (e: PointerEvent) => {
      pts.delete(e.pointerId);
      if (pts.size < 2) start = null;
    };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    return () => {
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
    };
  }, [enabled, gestureRef, setZoom]);

  return { zoom, min: caps.min, max: caps.max, step: caps.step, native: caps.native, digital: caps.native ? 1 : zoom, setZoom };
}
