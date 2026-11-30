// Usage: node bundle-size.mjs <dist-dir>. Prints raw and gzip(-9) bytes of the files index.html loads at start.
import fs from 'node:fs'; import zlib from 'node:zlib'; import path from 'node:path';
const dist = process.argv[2];
const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
const files = [...new Set([...html.matchAll(/(?:src|href)="\/?(assets\/[^"]+\.(?:js|css))"/g)].map((m) => m[1]))];
let R = { js: [0, 0], css: [0, 0] };
for (const f of files) {
  const b = fs.readFileSync(path.join(dist, f)); const g = zlib.gzipSync(b, { level: 9 }).length;
  const k = f.endsWith('.js') ? 'js' : 'css'; R[k][0] += b.length; R[k][1] += g;
  console.log(f, b.length, g);
}
console.log('INITIAL js raw/gzip', R.js.join('/'), 'css raw/gzip', R.css.join('/'));
