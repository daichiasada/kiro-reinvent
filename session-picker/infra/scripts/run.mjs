// Bundle a TS script with the same loaders as the Lambda (json, .bin) and run it: node scripts/run.mjs scripts/x.ts
import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';

const entry = process.argv[2];
const out = join(mkdtempSync(join(process.cwd(), '.run-')), 'out.mjs');
await build({ entryPoints: [entry], bundle: true, platform: 'node', target: 'node22', format: 'esm', outfile: out, loader: { '.bin': 'binary' }, external: ['@aws-sdk/*'], logLevel: 'error', banner: { js: "import { createRequire } from 'module'; const require = createRequire(import.meta.url);" } });
process.exit(spawnSync('node', [out, ...process.argv.slice(3)], { stdio: 'inherit' }).status ?? 1);
