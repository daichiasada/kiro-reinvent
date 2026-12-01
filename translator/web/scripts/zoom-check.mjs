// Asserts the pure zoom math (src/lib/zoomMath.ts) behind camera zoom (Issue #5). Runs from npm run build.
import { rolldown } from 'rolldown';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(process.env.RECO_TMP ?? tmpdir(), 'zoom-'));
const b = await rolldown({ input: join(root, 'src/lib/zoomMath.ts'), platform: 'node', logLevel: 'silent' });
await b.write({ file: join(dir, 'zoomMath.mjs'), format: 'esm' });
const Z = await import(pathToFileURL(join(dir, 'zoomMath.mjs')).href);

let failures = 0;
const ok = (c, m) => { if (!c) { failures++; console.error('FAIL', m); } };
const close = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;

ok(Z.clampZoom(0.2, 1, 4) === 1 && Z.clampZoom(9, 1, 4) === 4 && Z.clampZoom(2, 1, 4) === 2, 'clampZoom stays in range');
ok(Z.clampZoom(NaN, 1, 4) === 1, 'NaN falls back to min');
ok(close(Z.snapZoom(2.04, 1, 4, 0.1), 2.0) && close(Z.snapZoom(2.06, 1, 4, 0.1), 2.1), 'snapZoom rounds to the step');
ok(Z.snapZoom(99, 1, 4, 0.1) === 4, 'snapZoom clamps');

// zoomCrop: whole frame at 1x (and below), centered 1/z window above, aspect ratio kept (portrait and landscape).
const full = Z.zoomCrop(1920, 1080, 1);
ok(full.sx === 0 && full.sy === 0 && full.sw === 1920 && full.sh === 1080, '1x is the whole frame');
ok(Z.zoomCrop(1920, 1080, 0.5).sw === 1920, 'below 1x does not crop');
const c2 = Z.zoomCrop(1920, 1080, 2);
ok(c2.sw === 960 && c2.sh === 540 && c2.sx === 480 && c2.sy === 270, '2x landscape crop is the centered half');
const p4 = Z.zoomCrop(1080, 1920, 4);
ok(p4.sw === 270 && p4.sh === 480 && p4.sx === 405 && p4.sy === 720, '4x portrait crop is the centered quarter');
ok(close(p4.sw / p4.sh, 1080 / 1920), 'crop keeps the aspect ratio');

// pinchZoom: fingers apart = zoom in, together = out, clamped; a zero start distance is harmless.
ok(close(Z.pinchZoom(1, 100, 200, 1, 4), 2), 'doubling the finger distance doubles the zoom');
ok(close(Z.pinchZoom(2, 200, 100, 1, 4), 1), 'halving it halves the zoom');
ok(Z.pinchZoom(2, 100, 1000, 1, 4) === 4 && Z.pinchZoom(2, 100, 1, 1, 4) === 1, 'pinch is clamped');
ok(Z.pinchZoom(2, 0, 50, 1, 4) === 2, 'zero start distance keeps the zoom');

if (failures) { console.error(`${failures} zoom check(s) failed`); process.exit(1); }
console.log('zoom-check: ok');
