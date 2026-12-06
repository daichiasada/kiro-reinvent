// Asserts the pure 会話 settings logic (src/lib/convSettings.ts). No AWS calls; runs from npm run build.
import { rolldown } from 'rolldown';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(process.env.RECO_TMP ?? tmpdir(), 'conv-'));
const b = await rolldown({ input: join(root, 'src/lib/convSettings.ts'), platform: 'node', logLevel: 'silent' });
await b.write({ file: join(dir, 'convSettings.mjs'), format: 'esm' });
const C = await import(pathToFileURL(join(dir, 'convSettings.mjs')).href);

let failures = 0;
let total = 0;
const check = (ok, msg) => { total++; if (!ok) { failures++; console.log(`  FAIL: ${msg}`); } };
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const mem = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), m }; };

// ---- defaults and persistence ----
{
  const s = mem();
  check(eq(C.loadConvSettings(s), { layout: 'solo', replyStyle: 'speak', readPartnerJa: false, alwaysListen: false }), 'defaults: solo / speak / partner Japanese off / always-on off');
  check(eq(C.loadConvSettings(null), C.CONV_DEFAULTS), 'no storage: defaults');
  const n = C.saveConvSettings({ layout: 'facing' }, s);
  check(n.layout === 'facing' && n.replyStyle === 'speak', 'save merges one field');
  C.saveConvSettings({ replyStyle: 'self', readPartnerJa: true }, s);
  check(eq(C.loadConvSettings(s), { layout: 'facing', replyStyle: 'self', readPartnerJa: true, alwaysListen: false }), 'saved values persist');
  s.setItem(C.CONV_SETTINGS_KEY, '{broken');
  check(eq(C.loadConvSettings(s), C.CONV_DEFAULTS), 'broken JSON: defaults');
  s.setItem(C.CONV_SETTINGS_KEY, JSON.stringify({ layout: 'sideways', replyStyle: 'self', readPartnerJa: 'yes' }));
  check(eq(C.loadConvSettings(s), { layout: 'solo', replyStyle: 'self', readPartnerJa: false, alwaysListen: false }), 'invalid fields fall back one by one');
  const throwing = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
  check(eq(C.loadConvSettings(throwing), C.CONV_DEFAULTS), 'throwing storage: defaults');
  check(C.saveConvSettings({ layout: 'facing' }, throwing).layout === 'facing', 'throwing storage: save still returns the value');
}

{
  const s = mem();
  C.saveConvSettings({ alwaysListen: true }, s);
  check(C.loadConvSettings(s).alwaysListen === true, 'alwaysListen persists');
  s.setItem(C.CONV_SETTINGS_KEY, JSON.stringify({ alwaysListen: 'yes' }));
  check(C.loadConvSettings(s).alwaysListen === false, 'invalid alwaysListen falls back to off');
}

// ---- buttons ----
check(C.buttonLang('partner') === 'en-US', '相手が話す listens for English');
check(C.buttonLang('me') === 'ja-JP', '自分が話す listens for Japanese');

// ---- what is spoken automatically ----
{
  const me = { lang: 'ja-JP', translated: 'Where is the keynote?' };
  const them = { lang: 'en-US', translated: '基調講演はどこですか' };
  const S = (replyStyle, readPartnerJa) => ({ replyStyle, readPartnerJa });
  check(eq(C.autoSpeech(me, S('speak', false), true), { text: 'Where is the keynote?', lang: 'en-US' }), 'speak: own words read in English');
  check(C.autoSpeech(me, S('speak', false), false) === null, 'speak + 英語読み上げ OFF: silent');
  check(C.autoSpeech(me, S('self', false), true) === null, 'self: own English is not spoken');
  check(C.autoSpeech(them, S('speak', false), true) === null, 'partner Japanese off by default');
  check(eq(C.autoSpeech(them, S('self', true), false), { text: '基調講演はどこですか', lang: 'ja-JP' }), 'readPartnerJa on: Japanese read (independent of the English toggle)');
  check(C.autoSpeech({ ...me, failed: true }, S('speak', true), true) === null, 'failed translation: nothing spoken');
  check(C.autoSpeech({ ...them, translated: ' ' }, S('speak', true), true) === null, 'empty translation: nothing spoken');
}

// ---- katakana ----
{
  const me = { lang: 'ja-JP', translated: 'Hello' };
  const solo = (replyStyle) => ({ layout: 'solo', replyStyle, readPartnerJa: false, alwaysListen: false });
  check(C.wantsKatakana(me, solo('self')), 'self + solo: katakana');
  check(!C.wantsKatakana(me, solo('speak')), 'speak: no katakana');
  check(!C.wantsKatakana(me, { ...solo('self'), layout: 'facing' }), 'facing: no katakana');
  check(!C.wantsKatakana({ lang: 'en-US', translated: 'こんにちは' }, solo('self')), 'partner words: no katakana');
  check(!C.wantsKatakana({ ...me, failed: true }, solo('self')), 'failed: no katakana');
}

console.log(`conv-check: ${total - failures}/${total} passed`);
if (failures) process.exit(1);
