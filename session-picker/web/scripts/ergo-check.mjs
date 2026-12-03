// Build-time check for ERGO mode on the client: the mode never enters the input hash, old states/links load unchanged,
// the model provenance round-trips, and the request bodies (default byte-identical to before, ergo adds only `mode`).
import { build } from 'esbuild';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(process.env.CORE_TMP ?? tmpdir(), 'ergo-'));
const bundle = async (entry, name) => {
  await build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', outfile: join(dir, name), logLevel: 'silent' });
  return import(pathToFileURL(join(dir, name)).href);
};
const C = await bundle(join(root, 'src/core/index.ts'), 'core.mjs');
let failures = 0;
const check = (ok, msg) => { if (!ok) { failures++; console.log(`  FAIL: ${msg}`); } };

// 1. mode is not part of the input: validateInput drops it, so the hash is the same.
const input = { ...C.DEFAULT_INPUT, tracks: ['AIM'], keywords: 'Bedrock' };
const v1 = C.validateInput(input);
const v2 = C.validateInput({ ...input, mode: 'ergo' });
check(v1.ok && v2.ok, 'validateInput accepts input with and without mode');
check(JSON.stringify(v1.value) === JSON.stringify(v2.value), 'mode is dropped by validateInput');
check(C.inputHash(v1.value) === C.inputHash(v2.value), 'input hash does not depend on mode');

// 2. request bodies as api.ts builds them (source check keeps the default body free of a mode field).
const api = readFileSync(join(root, 'src/api.ts'), 'utf8');
check(/o\.mode === 'ergo' \? post\(\{ \.\.\.input, mode: 'ergo' \}, o\.signal, ERGO_TIMEOUT_MS\) : post\(input, o\.signal\)/.test(api), 'recommend: default body is the bare input, ergo adds only mode');
check(/ergo \? \{ \.\.\.req, mode: 'ergo' \} : req/.test(api), 'chat: default body is the bare request');
check(/ERGO_TIMEOUT_MS = 65_000/.test(api) && /ERGO_CHAT_TIMEOUT_MS = 62_000/.test(api), 'ERGO client ceilings (65 s / 62 s)');
const ms = (n) => Number(new RegExp(`${n} = ([0-9_]+)`).exec(api)?.[1].replace(/_/g, ''));
check(ms('ERGO_CHAT_TIMEOUT_MS') >= 58_000 + 4_000 && ms('ERGO_TIMEOUT_MS') >= 58_000 + 4_000, 'client ERGO ceilings are at least 4 s above the 58 s server budget');
check(ms('ERGO_CHAT_TIMEOUT_MS') > 60_000, 'client chat ceiling is above the 60 s CloudFront/Lambda limit');
const wait = readFileSync(join(root, 'src/ErgoWait.tsx'), 'utf8');
check(/LONG_AFTER_S = 40/.test(wait) && /QUICK_AFTER_S = 25/.test(wait), 'waiting view: quick button after 25 s, long-wait text after 40 s');
const results = readFileSync(join(root, 'src/Results.tsx'), 'utf8');
check(/result\.ergo\?\.notice \? <Banner[^>]*title=\{result\.ergo\.notice\}/.test(results), 'results show the server notice text as is (the server words rules-only notices)');
const pref = readFileSync(join(root, 'src/ergoPref.ts'), 'utf8');
check(!/location|URLSearchParams|hash/.test(pref), 'ERGO preference never reads the URL');
check(/=== '1'/.test(pref), 'ERGO preference is a boolean flag, default off');

// 3. state: provenance round trip, legacy files without model load identically.
const dataset = { eventsHash: '0123456789abcdef', count: 1 };
const form = { keywords: '', role: [], years: [], certs: [], services: [] };
const base = { summary: 's', mode: 'ai', inputHash: '0123456789abcdef', days: [] };
const legacy = C.buildState({ input: v1.value, form, result: base, dataset, now: new Date(0) });
check(!('model' in legacy.result), 'no model key when the result has none (legacy shape unchanged)');
const withErgo = C.buildState({ input: v1.value, form, result: { ...base, model: 'ergo' }, dataset, now: new Date(0) });
check(withErgo.result.model === 'ergo', 'buildState keeps model ergo');
const back = C.parseState(JSON.stringify(withErgo));
check(back.ok && back.state.result.model === 'ergo', 'parseState reads model ergo');
const old = C.parseState(JSON.stringify(legacy));
check(old.ok && !('model' in old.state.result), 'legacy state parses without model');
const bad = JSON.parse(JSON.stringify(withErgo));
bad.result.model = 'gpt';
const b = C.parseState(JSON.stringify(bad));
check(b.ok && !('model' in b.state.result), 'unknown model value is dropped');
// A result from before this change, byte for byte equal when serialized.
check(JSON.stringify(legacy) === JSON.stringify(C.buildState({ input: v1.value, form, result: { ...base, model: undefined }, dataset, now: new Date(0) })), 'undefined model leaves the JSON identical');

if (failures) { console.log(`ergo-check: ${failures} failure(s)`); process.exit(1); }
console.log('ergo-check: all checks passed');
