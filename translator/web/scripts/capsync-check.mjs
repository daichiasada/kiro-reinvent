// Asserts the pure photo/subtitle time-sync (src/lib/captionSync.ts, Issue #38 item 6). Runs from npm run build.
import { rolldown } from 'rolldown';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(process.env.RECO_TMP ?? tmpdir(), 'capsync-'));
const b = await rolldown({ input: join(root, 'src/lib/captionSync.ts'), platform: 'node', logLevel: 'silent' });
await b.write({ file: join(dir, 'captionSync.mjs'), format: 'esm' });
const S = await import(pathToFileURL(join(dir, 'captionSync.mjs')).href);

let failures = 0;
const ok = (c, m) => { if (!c) { failures++; console.error('FAIL', m); } };
const L = [10, 20, 20, 30, 50].map((at) => ({ at }));

ok(S.lineIndexAt([], 5) === -1, 'no lines -> -1');
ok(S.lineIndexAt(L, 1) === 0, 'before the first line -> 0');
ok(S.lineIndexAt(L, 10) === 0, 'at the first line');
ok(S.lineIndexAt(L, 19) === 0 && S.lineIndexAt(L, 21) === 2, 'between lines -> the last one fixed before');
ok(S.lineIndexAt(L, 20) === 2, 'equal times pick the last of them');
ok(S.lineIndexAt(L, 50) === 4 && S.lineIndexAt(L, 999) === 4, 'at or after the last line -> last');
ok(S.lineIndexAt([{ at: 5 }], 99) === 0, 'single line');

const P = [{ at: 10 }, { at: 40 }, { at: 100 }];
ok(S.photoIndexAt([], 5) === -1, 'no photos -> -1');
ok(S.photoIndexAt(P, 0) === 0 && S.photoIndexAt(P, 1e6) === 2, 'clamped at both ends');
ok(S.photoIndexAt(P, 24) === 0 && S.photoIndexAt(P, 26) === 1, 'nearest photo');
ok(S.photoIndexAt(P, 25) === 0, 'a tie goes to the earlier photo');
ok(S.photoIndexAt(P, 40) === 1, 'exact time');

ok(S.nearbyRange([], 5) === null, 'no lines -> null range');
const r = S.nearbyRange(L, 30, 1);
ok(r.from === 2 && r.to === 4, 'range around the matched line');
const e = S.nearbyRange(L, 1, 2);
ok(e.from === 0 && e.to === 2, 'range clamps at the start');
const f = S.nearbyRange(L, 999, 2);
ok(f.from === 2 && f.to === 4, 'range clamps at the end');

if (failures) { console.error(`${failures} capsync check(s) failed`); process.exit(1); }
console.log('capsync-check: ok');
