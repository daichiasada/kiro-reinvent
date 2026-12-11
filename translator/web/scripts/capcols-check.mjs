// Asserts the captions run keeps its stacked default and a side-by-side rule inside a container query (Issue: captions side by side). Runs from npm run build.
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const css = readFileSync(join(root, 'src/views/captionsrun.css'), 'utf8');
const tsx = readFileSync(join(root, 'src/views/CaptionsRunView.tsx'), 'utf8');
let failures = 0;
const ok = (c, m) => { if (!c) { failures++; console.error('FAIL', m); } };

const at = css.indexOf('@container cap-run (min-width:');
ok(at > 0, 'a container query on the run width exists');
const wide = at > 0 ? css.slice(at) : '';
const outside = at > 0 ? css.slice(0, at) : css;
ok(/grid-template-columns:\s*minmax\(0, 1fr\) minmax\(0, 1fr\)/.test(wide), 'two columns are set inside the container query');
ok(/position:\s*sticky/.test(wide), 'the photo column stays in view inside the container query');
ok(!/grid-template-columns/.test(outside), 'no column rule outside the query (stacked by default)');
ok(/\.cap-run \{[^}]*flex-direction: column/.test(outside), 'the default .cap-run is a vertical stack');
ok(/\.cap-run-host \{[^}]*container:\s*cap-run \/ inline-size/.test(css), 'the host is the size container');
ok(/className="cap-run-host"/.test(tsx), 'CaptionsRunView renders the host');
ok(!/#[0-9a-f]{3,6}\b/i.test(wide), 'no hex colors in the side-by-side rule');
if (failures) process.exit(1);
console.log('capcols-check: ok');
