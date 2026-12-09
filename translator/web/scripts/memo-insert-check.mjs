// Asserts the pure memo insert / scroll rules (src/lib/memoInsert.ts, Issue #37). Runs from npm run build.
import { rolldown } from 'rolldown';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(process.env.RECO_TMP ?? tmpdir(), 'minsert-'));
const b = await rolldown({ input: join(root, 'src/lib/memoInsert.ts'), platform: 'node', logLevel: 'silent' });
await b.write({ file: join(dir, 'm.mjs'), format: 'esm' });
const M = await import(pathToFileURL(join(dir, 'm.mjs')).href);

let failures = 0;
const ok = (c, m) => { if (!c) { failures++; console.error('FAIL', m); } };

ok(M.insertAt(1000, 2000) === 1500, 'midpoint');
ok(M.insertAt(1000, 1001) === 1001, 'no room: prev+1');
ok(M.insertAt(1000, 1000) === 1001, 'tie: prev+1');
ok(M.insertAt(1000) === 1001, 'no next: prev+1');
const m = M.insertAt(1000, 1003);
ok(m > 1000 && m <= 1003, 'within range');

ok(M.shouldScrollToEnd(undefined, 0, 'a', 3) === true, 'initial load scrolls');
ok(M.shouldScrollToEnd('c', 3, 'd', 4) === true, 'append scrolls');
ok(M.shouldScrollToEnd('c', 3, 'c', 2) === false, 'delete keeps position');
ok(M.shouldScrollToEnd('c', 3, 'b', 2) === false, 'delete last keeps position');
ok(M.shouldScrollToEnd('c', 3, 'c', 4) === false, 'insert in middle keeps position');
ok(M.shouldScrollToEnd('c', 1, undefined, 0) === false, 'empty');

if (failures) { console.error(`${failures} memo-insert check(s) failed`); process.exit(1); }
console.log('memo-insert-check: all passed');
