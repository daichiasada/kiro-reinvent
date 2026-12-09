/** Pure rotation math (no DOM) for Issue #37 phase B: 写真の回転 and the 横向きの写真をまとめて直す tool. */

/** Net clockwise rotation in degrees. */
export type Turn = 0 | 90 | 180 | 270;
/** A rotation step the user can pick: 右 = clockwise 90, 左 = counter-clockwise 90. */
export type Step = 90 | -90 | 180;

/** Normalises any whole-degree rotation into 0 / 90 / 180 / 270 (a missing or odd value is 0). */
export function normalizeTurn(deg: number | undefined): Turn {
  if (typeof deg !== 'number' || !Number.isFinite(deg)) return 0;
  const n = ((Math.round(deg / 90) * 90) % 360 + 360) % 360;
  return n as Turn;
}

/** The net rotation after adding a step to the current one. */
export const addTurn = (cur: number | undefined, step: Step): Turn => normalizeTurn(normalizeTurn(cur) + step);

/** Pixel size of a w x h picture after turning it. */
export function turnedSize(w: number, h: number, turn: number): { w: number; h: number } {
  const t = normalizeTurn(turn);
  return t === 90 || t === 270 ? { w: h, h: w } : { w, h };
}

/** Canvas transform (translate, then rotate) that draws a w x h source turned clockwise into the turned canvas. */
export function turnTransform(w: number, h: number, turn: number): { tx: number; ty: number; angle: number } {
  switch (normalizeTurn(turn)) {
    case 90: return { tx: h, ty: 0, angle: Math.PI / 2 };
    case 180: return { tx: w, ty: h, angle: Math.PI };
    case 270: return { tx: 0, ty: w, angle: -Math.PI / 2 };
    default: return { tx: 0, ty: 0, angle: 0 };
  }
}

/** Whether a picture is clearly taller than wide (a candidate for 横向きの写真をまとめて直す). Squares and near-squares are not. */
export const isPortrait = (w: number, h: number) => w > 0 && h > w * 1.05;

/** Whether a batch undo may put a photo back: only while nobody changed it after the batch wrote it (same rev). */
export const canUndoBatch = (currentRev: number | undefined, writtenRev: number) => (currentRev ?? 0) === writtenRev;

/** Time ranges offered by the batch tool; `since` is the earliest photo time included (undefined = all). */
export const RANGES = [
  { key: 'all', label: 'すべて', ms: 0 },
  { key: 'day', label: '24 時間', ms: 24 * 3600_000 },
  { key: 'week', label: '7 日', ms: 7 * 24 * 3600_000 },
] as const;
export const rangeSince = (key: string, now: number): number | undefined => {
  const r = RANGES.find((x) => x.key === key);
  return r && r.ms ? now - r.ms : undefined;
};
