// Asserts the pure ハンズオン logic (src/lib/handson/slides.ts, linesInReadingOrder). Usage: node scripts/handson-check.mjs (runs from npm run build).
import { rolldown } from 'rolldown';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(process.env.RECO_TMP ?? tmpdir(), 'handson-'));
const lib = join(root, 'src/lib/handson');
const entry = join(dir, 'entry.ts');
// capture.ts imports the AWS SDK; only the pure function is needed, so re-implement the import by bundling slides only
// and extracting linesInReadingOrder from the source text of capture.ts through a stub for ../aws.
writeFileSync(join(dir, 'aws-stub.ts'), 'export const rekognition = () => ({ send: async () => ({}) });');
writeFileSync(join(dir, 'rek-stub.ts'), 'export class DetectTextCommand { constructor(public i: unknown) {} }');
// navigator.ts imports ask() from ../rag (Amplify, SigV4); a stub records the call instead.
writeFileSync(join(dir, 'rag-stub.ts'), [
  'export const calls: Array<{ q: string; h: unknown[] }> = [];',
  'export const safeSourceUrl = (u: string) => /^https:\\/\\/(docs\\.)?aws\\.amazon\\.com\\//.test(u);',
  "export async function ask(q: string, h: unknown[], on: (e: unknown) => void) { calls.push({ q, h }); on({ type: 'final', answer: 'ok [1]', sources: [{ n: 1, url: 'https://docs.aws.amazon.com/x', title: 't', origin: 'docs' }, { n: 2, url: 'https://evil.example/x', title: 'e', origin: 'docs' }], removed: 0, grounded: true }); }",
].join('\n'));
writeFileSync(entry, [`export * from '${lib}/slides.ts';`, `export * from '${lib}/handoffKeys.ts';`, `export * from '${lib}/navigator.ts';`, `export { calls } from '${join(dir, 'rag-stub.ts')}';`, `export { linesInReadingOrder } from '${lib}/capture.ts';`].join('\n'));
const b = await rolldown({
  input: entry, platform: 'node', logLevel: 'silent',
  resolve: { alias: { '@aws-sdk/client-rekognition': join(dir, 'rek-stub.ts') } },
  plugins: [{ name: 'aws-stub', resolveId(id, importer) { if (importer?.endsWith('capture.ts') && id === '../aws') return join(dir, 'aws-stub.ts'); if (importer?.endsWith('navigator.ts') && id === '../rag') return join(dir, 'rag-stub.ts'); } }],
});
await b.write({ file: join(dir, 'h.mjs'), format: 'esm', codeSplitting: false });
const H = await import(pathToFileURL(join(dir, 'h.mjs')).href);

let failures = 0;
const ok = (c, m) => { if (!c) { failures++; console.error('FAIL', m); } };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m}: got ${JSON.stringify(a)} want ${JSON.stringify(b)}`);
const at = (iso) => +new Date(iso);
const lab = { title: 'Lab 1 --- S3', startedAt: at('2026-12-01T09:00:00-08:00'), endedAt: at('2026-12-01T10:30:00-08:00') };

// ordering and numbering
const shots = [
  { id: 'b', at: at('2026-12-01T09:20:00-08:00'), ocrText: 'Step two\nStep two\n  \nab\nCreate bucket', note: 'メモ <b>' },
  { id: 'a', at: at('2026-12-01T09:05:00-08:00'), ocrText: '---\n# Heading\nOpen console' },
  { id: 'c', at: at('2026-12-01T09:20:00-08:00'), ocrText: '' },
];
const o = H.orderShots(shots);
eq(o.map((s) => s.id), ['a', 'b', 'c'], 'order by time then id');
eq(o.map((s) => s.step), [1, 2, 3], 'step numbers');
eq(H.orderShots([{ id: 'x', at: 1, ocrText: '', stepNo: 7 }])[0].step, 7, 'stepNo kept');

// key lines
eq(H.keyLines('Step two\nStep two\n  \nab\nCreate bucket'), ['Step two', 'Create bucket'], 'dedupe, drop short and blank');
eq(H.keyLines('a1\nb2\nc3\nd4\ne5\nf6\ng7\n'.replace(/(\w)(\d)/g, '$1$2 x')).length, 6, 'at most 6 lines');

// escaping
eq(H.escapeLine('---'), '\\---', 'divider escaped');
eq(H.escapeLine('# Heading'), '\\# Heading', 'heading escaped');
eq(H.escapeLine('<script>'), '&lt;script&gt;', 'html escaped');
eq(H.escapeLine('1. one'), '\\1. one', 'ordered list escaped');
eq(H.escapeLine('plain text'), 'plain text', 'plain untouched');

// slides: one slide per shot
const md = H.slidesMarkdown(lab, shots, { a: 'data:image/jpeg;base64,AAA' });
const slides = md.split('\n\n---\n\n');
eq(slides.length, 2 + 3, 'front matter + title + 3 shots');
ok(slides[0].startsWith('---\nmarp: true'), 'marp header');
ok(!/^---$/m.test(slides.slice(1).join('\n')), 'no stray divider inside slide bodies');
ok(slides[2].includes('![w:800](data:image/jpeg;base64,AAA)'), 'image on first shot');
ok(slides[3].includes('&lt;b&gt;'), 'note escaped');
ok(slides[1].includes('# Lab 1 --- S3'), 'title kept');
eq(H.slidesMarkdown(lab, []).split('\n\n---\n\n').length, 2, 'empty lab: header + title only');

// plain markdown + empty lab
ok(H.plainMarkdown(lab, []).includes('キャプチャはまだありません'), 'empty plain md');
ok(!H.plainMarkdown(lab, shots).includes('marp:'), 'plain has no marp header');

// memo summary
const memo = H.memoSummary(lab, shots);
ok(memo.includes('キャプチャ 3 枚'), 'memo count');
ok(memo.includes('手順 2') && memo.includes('(文字なし)'), 'memo steps and empty ocr');
const big = H.memoSummary(lab, Array.from({ length: 400 }, (_, i) => ({ id: String(i), at: i, ocrText: 'x'.repeat(50) + i, note: 'n'.repeat(40) })));
ok(big.length <= H.MEMO_MAX_CHARS, 'memo capped');

// file name
eq(H.safeFileName('a/b:c', 'md'), 'a_b_c.md', 'file name sanitized');
eq(H.safeFileName('  ', 'md'), 'ハンズオン.md', 'file name never empty');

// clock is Las Vegas time regardless of process zone
eq(H.clock(at('2026-12-01T09:05:00-08:00')), '09:05', 'LA clock');

// OCR reading order
const det = (t, top, left, type = 'LINE') => ({ Type: type, DetectedText: t, Geometry: { BoundingBox: { Top: top, Left: left, Height: 0.02 } } });
eq(H.linesInReadingOrder([det('B', 0.5, 0.1), det('word', 0.1, 0.1, 'WORD'), det('right', 0.1, 0.6), det('A', 0.1, 0.1)]), 'A\nright\nB', 'reading order, lines only');
eq(H.linesInReadingOrder([]), '', 'no text');

// hand-off key listing (phase 2)
const P = 'backup/ap-1:abc/handson/inbox/';
eq(H.pendingIds([`${P}a1.json`, `${P}a1.jpg`, `${P}b2.jpg`, `${P}c3.json`, `${P}../x.json`, `${P}d/e.json`, 'backup/ap-1:abc/data.json', `other/${P}z.json`, `${P}.json`], P, new Set(['c3'])), ['a1'], 'only complete, valid, not-yet-imported ids');
eq(H.pendingIds([], P, new Set()), [], 'empty listing');
// Navigator (phase 3): masking, question building, ask() call
const AK = 'AKIAIOSFODNN7EXAMPLE';
const SK = 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY';
const mk = (t) => H.maskSecrets(t);
let m = mk(`key ${AK} and ASIAIOSFODNN7EXAMPLE`);
eq([m.hits.accessKey, m.text.includes('AKIA'), m.text.includes('ASIA')], [2, false, false], 'access key ids');
m = mk(`secret ${SK}`);
eq([m.hits.secretKey, m.text.includes('wJalr')], [1, false], '40 char secret');
m = mk('arn:aws:iam::123456789012:role/Admin');
eq([m.hits.arnAccount, m.text], [1, 'arn:aws:iam::[アカウントID]:role/Admin'], 'arn account id');
m = mk('Account 1234-5678-9012 and 123456789012');
eq([m.hits.accountId, /\d{4}/.test(m.text)], [2, false], '12 digit account ids');
m = mk('mail taro.yamada+x@example.co.jp now');
eq([m.hits.email, m.text.includes('@')], [1, false], 'email');
const tok = 'A1b2'.repeat(40);
m = mk(`token ${tok}`);
eq([m.hits.token, m.text.includes('A1b2A1b2')], [1, false], 'long token');
for (const t of ['09:05 - 10:30', 'Room 1204 Level 3', 'DVT409-R and CMP301 and ARC201-R', 'Tel 090-1234-5678 / +1 702-555-0123', '12345678901 (11 digits)', 'ordinary-english-words-only-here-forty-chars', 'arn:aws:s3:::my-bucket', 'a'.repeat(40), '1234567890123 (13 digits)']) {
  const r = mk(t);
  eq([t, H.totalHits(r.hits), r.text], [t, 0, t], 'no false positive: ' + t);
}
// question building
const long = ('S3 バケットを作成 ' + '𠮷野家のテスト'.repeat(30) + ` ${AK} ${SK}\n`).repeat(20);
for (const kind of ['next', 'error']) {
  for (const [ocr, uq] of [[long, undefined], [long, 'あ'.repeat(600)], ['', ''], ['短い\nCreate bucket\nBucket name', 'これは何?'], ['😀'.repeat(400), '😀'.repeat(400)]]) {
    const b = H.buildQuestion(kind, ocr, uq);
    ok(b.question.length <= 500, `question <= 500 (${kind}, got ${b.question.length})`);
    ok(b.question.startsWith(H.PROMPTS[kind].slice(0, 20)), 'prompt prefix present');
    ok(!b.question.includes(AK) && !b.question.includes(SK), 'no raw secret in question');
    ok(!/[\ud800-\udbff]$/.test(b.question), 'no split surrogate pair');
  }
}
const bq = H.buildQuestion('next', `Create bucket\nBucket name ${AK}\nowner 123456789012`, 'どこを押す?');
ok(bq.question.includes('どこを押す?') && bq.question.includes('Create bucket') && bq.question.includes('[画面]'), 'screen and user text kept');
eq([bq.hits.accessKey, bq.hits.accountId], [1, 1], 'buildQuestion hit counts');
ok(H.buildQuestion('error', 'x').question.includes('エラーの原因'), 'error prompt');
ok(!Object.values(H.PROMPTS).some((p) => p.includes('ハンズオン')), 'prompts avoid the word hands-on (it misleads the search rewrite)');
const errLine = 'An error occurred (AccessDenied) when calling the CreateBucket operation: User is not authorized to perform: s3:CreateBucket';
ok(H.buildQuestion('error', `Create bucket\n${errLine}`).question.includes(errLine), 'a full AWS error line is kept (operation name not cut)');
// askNavigator masks again, sends empty history, filters unsafe sources
const ans = await H.askNavigator(`この鍵 ${AK} と ${SK} と 123456789012`);
const sent = H.calls.at(-1);
ok(!sent.q.includes(AK) && !sent.q.includes(SK) && !sent.q.includes('123456789012'), 'askNavigator masks before sending');
eq(sent.h, [], 'history is empty');
eq([ans.answer, ans.sources.length, ans.grounded], ['ok [1]', 1, true], 'askNavigator result');
if (failures) { console.error(`${failures} handson check(s) failed`); process.exit(1); }
console.log('handson-check: ok');
