// Asserts the conversation title normalizer and prompt input (src/lib/convTitleText.ts). Usage: node scripts/convtitle-check.mjs (runs from npm run build).
import { rolldown } from 'rolldown';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(process.env.RECO_TMP ?? tmpdir(), 'convtitle-'));
const b = await rolldown({ input: join(root, 'src/lib/convTitleText.ts'), platform: 'node', logLevel: 'silent' });
await b.write({ file: join(dir, 't.mjs'), format: 'esm', codeSplitting: false });
const T = await import(pathToFileURL(join(dir, 't.mjs')).href);

let failures = 0;
const eq = (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) { failures++; console.error('FAIL', m, 'got', JSON.stringify(a), 'want', JSON.stringify(b)); } };

eq(T.normalizeTitle('re:Invent 会場の行き方の相談'), 're:Invent 会場の行き方の相談', 'plain');
eq(T.normalizeTitle('「会場へのシャトルバスの乗り場を尋ねた会話」'), '会場へのシャトルバスの乗り場を尋ねた会話', 'kakko');
eq(T.normalizeTitle('"Lunch plan with Sarah"\n'), 'Lunch plan with Sarah', 'ascii quotes and newline');
eq(T.normalizeTitle('\n\n タイトル: ランチの店選び。\n補足の説明'), 'ランチの店選び', 'label, first line, trailing 。');
eq(T.normalizeTitle('会議室の場所を教えてもらい、あわせて昼食の予定も決めた会話の記録です。'), '会議室の場所を教えてもらい、あわせて昼食の予定も決めた会話の', 'cap 30 chars');
eq(Array.from(T.normalizeTitle('あ'.repeat(50))).length, 30, 'cap length 30');
eq(Array.from(T.normalizeTitle('😀'.repeat(40))).length, 30, 'cap counts code points');
eq(T.normalizeTitle('   '), '', 'blank rejected');
eq(T.normalizeTitle('「」。'), '', 'only quotes rejected');
eq(T.normalizeTitle(''), '', 'empty rejected');

const items = [{ lang: 'ja-JP', original: 'こんにちは' }, { lang: 'en-US', original: 'Hello' }, { lang: 'en-US', original: '' }];
eq(T.titleInput(items), 'A: こんにちは\nB: Hello', 'input lines');
eq(T.titleInput([]), '', 'empty input');
const many = Array.from({ length: 500 }, () => ({ lang: 'ja-JP', original: 'あいうえおかきくけこ' }));
eq(T.titleInput(many).length <= T.TITLE_INPUT_MAX, true, 'input capped');

if (failures) { console.error(`${failures} failure(s)`); process.exit(1); }
console.log('convtitle-check: ok');
