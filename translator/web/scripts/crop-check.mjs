// Asserts the pure crop-rectangle math (src/lib/cropMath.ts) used by the caption photo review screen (Issue #1).
// Usage: node scripts/crop-check.mjs (runs from npm run build)
import { rolldown } from 'rolldown';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(process.env.RECO_TMP ?? tmpdir(), 'crop-'));
const b = await rolldown({ input: join(root, 'src/lib/cropMath.ts'), platform: 'node', logLevel: 'silent' });
await b.write({ file: join(dir, 'cropMath.mjs'), format: 'esm' });
const C = await import(pathToFileURL(join(dir, 'cropMath.mjs')).href);

let failures = 0;
const ok = (c, m) => { if (!c) { failures++; console.error('FAIL', m); } };
const close = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;
const eqRect = (a, b) => close(a.left, b.left) && close(a.top, b.top) && close(a.width, b.width) && close(a.height, b.height);

// clampCrop: stays inside 0-1, never shrinks below the minimum, never grows past the far edge.
ok(eqRect(C.clampCrop(C.FULL_CROP), C.FULL_CROP), 'full crop is unchanged by clamp');
ok(eqRect(C.clampCrop({ left: -0.5, top: -0.5, width: 0.3, height: 0.3 }), { left: 0, top: 0, width: 0.3, height: 0.3 }), 'negative origin clamps to 0');
ok(eqRect(C.clampCrop({ left: 0.9, top: 0.9, width: 0.5, height: 0.5 }), { left: 0.9, top: 0.9, width: 0.1, height: 0.1 }), 'width/height clamp to the far edge');
ok(C.clampCrop({ left: 0.5, top: 0.5, width: 0, height: 0 }).width >= 0.05 && C.clampCrop({ left: 0.5, top: 0.5, width: 0, height: 0 }).height >= 0.05, 'collapsed rect gets a minimum size');
ok(C.clampCrop({ left: 2, top: 2, width: 0.1, height: 0.1 }).left <= 0.95, 'left is capped so width still fits');

// isFullCrop: only true for (near) the whole image.
ok(C.isFullCrop(C.FULL_CROP), 'full crop is detected as full');
ok(C.isFullCrop({ left: 0.005, top: 0, width: 0.998, height: 1 }), 'near-full crop (sub-pixel drag) still counts as full');
ok(!C.isFullCrop({ left: 0.1, top: 0.1, width: 0.5, height: 0.5 }), 'a real crop is not full');

// dragCorner: the opposite corner stays fixed; each corner only moves its own edges.
{
  const base = { left: 0.2, top: 0.2, width: 0.4, height: 0.4 }; // corners at (0.2,0.2) and (0.6,0.6)
  const se = C.dragCorner(base, 'se', 0.1, 0.1);
  ok(close(se.left, 0.2) && close(se.top, 0.2) && close(se.width, 0.5) && close(se.height, 0.5), 'se drag grows width/height, keeps nw corner');
  const nw = C.dragCorner(base, 'nw', 0.1, 0.1);
  ok(close(nw.left, 0.3) && close(nw.top, 0.3) && close(nw.left + nw.width, 0.6) && close(nw.top + nw.height, 0.6), 'nw drag moves left/top, keeps se corner');
  const ne = C.dragCorner(base, 'ne', -0.1, 0.1);
  ok(close(ne.left, 0.2) && close(ne.left + ne.width, 0.5) && close(ne.top, 0.3) && close(ne.top + ne.height, 0.6), 'ne drag: left and bottom fixed');
  const sw = C.dragCorner(base, 'sw', 0.1, -0.1);
  ok(close(sw.top, 0.2) && close(sw.top + sw.height, 0.5) && close(sw.left, 0.3) && close(sw.left + sw.width, 0.6), 'sw drag: top and right fixed');
  // Dragging a corner past its opposite never inverts the rectangle (width/height stay non-negative, clamped to the minimum).
  const inverted = C.dragCorner(base, 'se', -1, -1);
  ok(inverted.width > 0 && inverted.height > 0, 'dragging a corner past its opposite does not invert the box');
}

// dragBox: translates without resizing, clamped to stay inside the image.
{
  const base = { left: 0.3, top: 0.3, width: 0.2, height: 0.2 };
  const moved = C.dragBox(base, 0.1, -0.1);
  ok(close(moved.width, 0.2) && close(moved.height, 0.2), 'dragBox never resizes');
  ok(close(moved.left, 0.4) && close(moved.top, 0.2), 'dragBox moves by the given delta');
  const atEdge = C.dragBox(base, 10, 10);
  ok(close(atEdge.left, 0.8) && close(atEdge.top, 0.8) && close(atEdge.width, 0.2) && close(atEdge.height, 0.2), 'dragBox clamps so the box never leaves the image');
}

if (failures) { console.error(`crop-check: ${failures} failure(s)`); process.exit(1); }
console.log('crop-check ok');
