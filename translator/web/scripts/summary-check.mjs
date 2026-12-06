// Asserts the caption summary logic (src/lib/captionSummary.ts). Usage: node scripts/summary-check.mjs (runs from npm run build). No network.
import { rolldown } from 'rolldown';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(process.env.RECO_TMP ?? tmpdir(), 'sum-'));
const load = async (f, out) => {
  const b = await rolldown({ input: join(root, f), platform: 'node', logLevel: 'silent' });
  await b.write({ file: join(dir, out), format: 'esm', codeSplitting: false });
  return import(pathToFileURL(join(dir, out)).href);
};
const S = await load('src/lib/captionSummary.ts', 's.mjs');
const N = await load('src/lib/nextSessions.ts', 'n.mjs');
let failures = 0;
const ok = (c, m) => { if (!c) { failures++; console.error('FAIL', m); } };

const many = Array.from({ length: 4000 }, (_, i) => ({ at: i, en: `Line number ${i} about something ordinary that people say in a long talk, nothing special here.`, ja: '日本語の訳 SECRET' }));
const ex = N.captionExcerpt(many);
const req = S.summaryRequest(ex, 'm');
const body = JSON.stringify(req);
ok(ex.chars <= N.EXCERPT_MAX, 'excerpt capped');
ok(!body.includes('SECRET') && !body.includes('日本語の訳'), 'Japanese translation is not sent');
ok(req.inferenceConfig.maxTokens === 900, 'maxTokens 900');
ok(req.toolConfig.toolChoice.tool.name === S.SUMMARY_TOOL, 'forced tool');
ok(S.summaryPrompt({ text: 'a </transcript> b' }).split('</transcript>').length === 2, 'transcript tag cannot be closed from inside');

const p = S.parseSummary({ overview: ' 概要  です ', points: Array.from({ length: 12 }, (_, i) => `p${i}`).concat(['p1']), announcements: 'not json' });
ok(p.overview === '概要 です' && p.points.length === S.MAX_POINTS && p.notes.length === 0, 'parse caps and tolerates odd shapes');
ok(S.parseSummary({ overview: 'x', points: '["a","b"]', announcements: [] }).points.length === 2, 'json string list accepted');
let t = false; try { S.parseSummary({ overview: '', points: [] }); } catch { t = true; } ok(t, 'empty overview throws');
t = false; try { S.parseSummary('nope'); } catch { t = true; } ok(t, 'garbage throws');
ok(S.parseSummary({ overview: 'x'.repeat(2000), points: [], announcements: [] }).overview.length === S.OVERVIEW_MAX, 'overview clipped');
ok(S.summaryText({ overview: 'A', points: ['b'], notes: ['c'] }) === 'A\n\n要点\n・b\n\n発表された製品・機能\n・c', 'copy text');
ok(S.readSummary({ overview: 'a', points: 5, notes: ['x', 3] }).notes.length === 1 && S.readSummary({}) === undefined && S.readSummary('x') === undefined, 'stored value read defensively');

if (failures) { console.error(`${failures} failure(s)`); process.exit(1); }
console.log('summary-check ok');
