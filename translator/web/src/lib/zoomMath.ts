/** Pure zoom math for the camera screens (Issue #5). No DOM, so scripts/zoom-check.mjs can run it in node. */

/** Largest digital zoom offered when the camera has no hardware zoom. */
export const DIGITAL_MAX_ZOOM = 4;

export const clampZoom = (z: number, min: number, max: number) =>
  Number.isFinite(z) ? Math.min(max, Math.max(min, z)) : min;

/** Snaps to the slider step so the hardware gets a value it accepts. */
export const snapZoom = (z: number, min: number, max: number, step: number) =>
  clampZoom(Math.round((z - min) / step) * step + min, min, max);

/** Centered source rectangle of a w×h frame that is visible at digital zoom `z` (z ≤ 1 = whole frame). */
export function zoomCrop(w: number, h: number, z: number) {
  const f = z > 1 ? 1 / z : 1;
  const sw = w * f;
  const sh = h * f;
  return { sx: (w - sw) / 2, sy: (h - sh) / 2, sw, sh };
}

/** Zoom after a pinch: the start zoom scaled by how much the two fingers moved apart. */
export function pinchZoom(startZoom: number, startDist: number, dist: number, min: number, max: number) {
  if (!(startDist > 0)) return clampZoom(startZoom, min, max);
  return clampZoom(startZoom * (dist / startDist), min, max);
}
