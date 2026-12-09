// Asserts the pure rotation math (src/lib/rotateMath.ts) for Issue #37 phase B.
// Usage: node scripts/rotate-check.mjs (runs from npm run build)
import { rolldown } from 'rolldown';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(process.env.RECO_TMP ?? tmpdir(), 'rotate-'));
const b = await rolldown({ input: join(root, 'src/lib/rotateMath.ts'), platform: 'node', logLevel: 'silent' });
await b.write({ file: join(dir, 'rotateMath.mjs'), format: 'esm' });
const R = await import(pathToFileURL(join(dir, 'rotateMath.mjs')).href);

let failures = 0;
const ok = (c, m) => { if (!c) { failures++; console.error('FAIL', m); } };

ok(R.normalizeTurn(undefined) === 0 && R.normalizeTurn(NaN) === 0, 'missing/NaN is 0');
ok(R.normalizeTurn(-90) === 270 && R.normalizeTurn(450) === 90 && R.normalizeTurn(360) === 0, 'normalises negatives and wraps');
ok(R.addTurn(0, 90) === 90 && R.addTurn(270, 90) === 0 && R.addTurn(0, -90) === 270 && R.addTurn(90, 180) === 270, 'addTurn');
let t = 0;
for (let i = 0; i < 4; i++) t = R.addTurn(t, 90);
ok(t === 0, 'four right turns come back to 0');
ok(R.addTurn(R.addTurn(0, 90), -90) === 0, 'right then left is 0');

ok(JSON.stringify(R.turnedSize(400, 300, 90)) === '{"w":300,"h":400}', 'quarter turn swaps size');
ok(JSON.stringify(R.turnedSize(400, 300, 270)) === '{"w":300,"h":400}', '270 swaps size');
ok(JSON.stringify(R.turnedSize(400, 300, 180)) === '{"w":400,"h":300}', '180 keeps size');
ok(JSON.stringify(R.turnedSize(400, 300, 0)) === '{"w":400,"h":300}', '0 keeps size');

// The transform must map the source's corners into the turned canvas: top-left of the source goes to top-right for a right turn.
const map = (w, h, turn, x, y) => {
  const { tx, ty, angle } = R.turnTransform(w, h, turn);
  const c = Math.round(Math.cos(angle)), s = Math.round(Math.sin(angle));
  return [tx + x * c - y * s, ty + x * s + y * c];
};
const eq = (a, b) => a[0] === b[0] && a[1] === b[1];
ok(eq(map(400, 300, 90, 0, 0), [300, 0]), 'right turn: top-left -> top-right');
ok(eq(map(400, 300, 90, 400, 0), [300, 400]), 'right turn: top-right -> bottom-right');
ok(eq(map(400, 300, 270, 0, 0), [0, 400]), 'left turn: top-left -> bottom-left');
ok(eq(map(400, 300, 180, 0, 0), [400, 300]), '180: top-left -> bottom-right');
ok(eq(map(400, 300, 0, 10, 20), [10, 20]), '0: identity');

ok(R.isPortrait(300, 400) && !R.isPortrait(400, 300) && !R.isPortrait(400, 410) && !R.isPortrait(0, 0), 'isPortrait');
ok(R.canUndoBatch(3, 3) && R.canUndoBatch(undefined, 0) && !R.canUndoBatch(4, 3), 'canUndoBatch only when rev unchanged');
const now = 1_000_000_000;
ok(R.rangeSince('all', now) === undefined && R.rangeSince('day', now) === now - 86_400_000 && R.rangeSince('zzz', now) === undefined, 'rangeSince');

if (failures) { console.error(`${failures} rotate check(s) failed`); process.exit(1); }
console.log('rotate-check OK');
