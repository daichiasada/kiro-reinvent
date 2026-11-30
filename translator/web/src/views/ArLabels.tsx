import type { TextBox } from '../lib/vision';

/**
 * Translations drawn over the English they cover (custom part, see ASTRYX_USAGE.md).
 * Used by the live camera and by the camera history, which re-renders saved boxes.
 */
export function ArLabels(props: {
  boxes: TextBox[];
  /** Pixel size of the analysed image. */
  width: number;
  height: number;
  /** On-screen size of the stage the image fills with object-fit: cover. */
  stage: { w: number; h: number };
  selectedId?: number;
  onSelect: (b: TextBox) => void;
}) {
  return (
    <>
      {props.boxes.map((b) => {
        const style = placeLabel(b, props, props.stage);
        return (
          style && (
            <button key={`${b.id}-${b.text}`} className={`ar-label ${props.selectedId === b.id ? 'sel' : ''}`} style={style} onClick={() => props.onSelect(b)}>
              {b.translated}
            </button>
          )
        );
      })}
    </>
  );
}

/** object-fit: cover mapping from frame ratios to on-screen pixels. */
function placeLabel(b: TextBox, frame: { width: number; height: number }, stage: { w: number; h: number }) {
  if (!stage.w || !frame.width) return null;
  const scale = Math.max(stage.w / frame.width, stage.h / frame.height);
  const dw = frame.width * scale;
  const dh = frame.height * scale;
  const ox = (stage.w - dw) / 2;
  const oy = (stage.h - dh) / 2;
  const h = b.height * dh;
  // object-fit: cover crops the frame edges; keep labels on screen so the
  // start of a translation is never cut off.
  const margin = 4;
  const rawLeft = ox + b.left * dw;
  const left = Math.min(Math.max(rawLeft, margin), stage.w - 80);
  const width = Math.min(b.width * dw - (left - rawLeft), stage.w - left - margin);
  return {
    left,
    top: Math.max(oy + b.top * dh, margin),
    minWidth: Math.max(width, 40),
    maxWidth: stage.w - left - margin,
    minHeight: h,
    fontSize: Math.max(12, Math.min(28, h * 0.6)),
  };
}
