/** Pure crop-rectangle math (no DOM), shared by the review screen's drag handles and cropJpeg. */

/** A crop rectangle in 0-1 ratios of the full image, e.g. from a drag on the review screen. */
export interface CropRect {
  left: number;
  top: number;
  width: number;
  height: number;
}
export const FULL_CROP: CropRect = { left: 0, top: 0, width: 1, height: 1 };
/** Below this fraction of the original side, a crop is treated as "no crop" (image.ts already caps the longer side). */
const MIN_CROP_RATIO = 0.05;

/** Clamps a crop rectangle to the 0-1 image bounds and a minimum size, so a handle dragged past an edge or
 * collapsed to a point never produces an empty or out-of-frame crop. */
export function clampCrop(r: CropRect): CropRect {
  const left = Math.min(Math.max(0, r.left), 1 - MIN_CROP_RATIO);
  const top = Math.min(Math.max(0, r.top), 1 - MIN_CROP_RATIO);
  const width = Math.min(Math.max(MIN_CROP_RATIO, r.width), 1 - left);
  const height = Math.min(Math.max(MIN_CROP_RATIO, r.height), 1 - top);
  return { left, top, width, height };
}

/** Whether a crop rectangle covers (near enough) the whole image, i.e. cropping would be a no-op. */
export function isFullCrop(r: CropRect): boolean {
  const c = clampCrop(r);
  return c.left < 0.01 && c.top < 0.01 && c.width > 0.99 && c.height > 0.99;
}

/** Moves one corner of the crop box by a drag delta (ratios), keeping the opposite corner fixed. Used by the
 * review screen's 4 corner handles; dx/dy are in image-ratio units (already divided by the on-screen pixel size). */
export function dragCorner(base: CropRect, corner: 'nw' | 'ne' | 'sw' | 'se', dx: number, dy: number): CropRect {
  const right = base.left + base.width;
  const bottom = base.top + base.height;
  switch (corner) {
    case 'nw':
      return clampCrop({ left: base.left + dx, top: base.top + dy, width: right - (base.left + dx), height: bottom - (base.top + dy) });
    case 'ne':
      return clampCrop({ left: base.left, top: base.top + dy, width: base.width + dx, height: bottom - (base.top + dy) });
    case 'sw':
      return clampCrop({ left: base.left + dx, top: base.top, width: right - (base.left + dx), height: base.height + dy });
    case 'se':
      return clampCrop({ left: base.left, top: base.top, width: base.width + dx, height: base.height + dy });
  }
}

/** Moves the whole crop box by a drag delta without resizing it, clamped so it stays inside the image. */
export function dragBox(base: CropRect, dx: number, dy: number): CropRect {
  const left = Math.min(Math.max(0, base.left + dx), 1 - base.width);
  const top = Math.min(Math.max(0, base.top + dy), 1 - base.height);
  return { left, top, width: base.width, height: base.height };
}
