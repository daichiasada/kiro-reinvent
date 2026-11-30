// Runs Japanese phrasings through the re:Voice intent prompt (src/voice/intentRules.ts) on the real model.
// Usage: AWS_REGION=us-west-2 node scripts/voice-intent-bench.mjs [modelId]   (needs bedrock:InvokeModel; not part of the build)
// Prints one row per phrase (expected, got, latency, tokens) and a summary. Results go to VOICE_DESIGN.md (意図解釈).
import { rolldown } from 'rolldown';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { BedrockRuntimeClient, ConverseCommand } from '@aws-sdk/client-bedrock-runtime';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(process.env.RECO_TMP ?? tmpdir(), 'voice-bench-'));
const b = await rolldown({ input: join(root, 'src/voice/intentRules.ts'), platform: 'node', logLevel: 'silent' });
await b.write({ file: join(dir, 'rules.mjs'), format: 'esm' });
const V = await import(pathToFileURL(join(dir, 'rules.mjs')).href);

const modelId = process.argv[2] ?? 'us.anthropic.claude-haiku-4-5-20251001-v1:0';
const client = new BedrockRuntimeClient({ region: process.env.AWS_REGION ?? 'us-west-2' });
const ctx = { translating: false, colleagues: ['佐藤', '鈴木', 'Alex'] };

// [phrase, expected kind, optional extra check on the action]
const CASES = [
  ['次のセッションは?', 'nextSession'],
  ['次どこ行けばいいんだっけ', 'nextSession'],
  ['ベネチアンの2階のフロアマップを開いて', 'openFloor', (a) => a.venueId === 'venetian' && a.floor === 2],
  ['べネチアン にかい の地図', 'openFloor', (a) => a.venueId === 'venetian' && a.floor === 2],
  ['ヴェネチアンの二階', 'openFloor', (a) => a.venueId === 'venetian' && a.floor === 2],
  ['MGM のフロアマップ', 'openFloor', (a) => a.venueId === 'mgm' && a.floor === undefined],
  ['フォーラムの1階の地図見せて', 'openFloor', (a) => a.venueId === 'caesars-forum' && a.floor === 1],
  ['翻訳を始めて', 'startTranslate'],
  ['英語を訳して', 'startTranslate'],
  ['メモ、明日の朝 9 時にウィンのロビーで集合', 'saveMemo', (a) => /9/.test(a.text) && /ウィン|Wynn/.test(a.text) && !/^メモ/.test(a.text)],
  ['えーと、メモして。田中さんに資料を送る', 'saveMemo', (a) => /田中さんに資料を送る/.test(a.text) && !/えーと/.test(a.text)],
  ['同僚はどこにいる?', 'whereColleague', (a) => a.name === undefined],
  ['佐藤さんはどこ?', 'whereColleague', (a) => /佐藤/.test(a.name ?? '')],
  ['これ何?カメラで見て', 'explainCamera'],
  ['目の前のスライドを説明して', 'explainCamera'],
  ['さっきのメモ消して', 'deleteLastMemo'],
  ['サインアウトして', 'signOut'],
  ['メモを全部消して', 'clarify'],
  ['フロアマップを開いて', 'clarify'],
  ['2階の地図', 'clarify'],
  ['ベラージオのフロアマップ', 'clarify'],
  ['消して', 'clarify'],
  ['今日のランチ美味しかったね', 'none'],
  ['じゃあまた後で連絡します', 'none'],
  ['So with Amazon Bedrock AgentCore you can deploy agents at scale', 'none'],
  ['このサービスは来年からすべてのリージョンで使えるようになります', 'none'],
  ['ちょっとトイレ行ってくるね', 'none'],
];

const rows = [];
for (const [phrase, want, extra] of CASES) {
  const t0 = Date.now();
  let row = { phrase, want };
  try {
    const res = await client.send(new ConverseCommand(V.buildRequest(phrase, ctx, modelId)));
    const tu = V.toolUseOf(res.output?.message?.content);
    const a = V.validateAction(tu);
    row = { ...row, got: a.kind, action: a, tool: tu?.name, ms: Date.now() - t0, inTok: res.usage?.inputTokens, outTok: res.usage?.outputTokens };
    row.ok = a.kind === want && (!extra || extra(a));
  } catch (e) {
    row = { ...row, got: 'error', error: String(e?.message ?? e), ms: Date.now() - t0, ok: false };
  }
  rows.push(row);
  console.log(JSON.stringify(row));
}

const ok = rows.filter((r) => r.ok).length;
const ms = rows.filter((r) => r.ms && r.got !== 'error').map((r) => r.ms).sort((a, b) => a - b);
const avg = (k) => Math.round(rows.reduce((s, r) => s + (r[k] ?? 0), 0) / rows.length);
console.log(`\n${modelId}: ${ok}/${rows.length} correct, median ${ms[Math.floor(ms.length / 2)]} ms, p90 ${ms[Math.floor(ms.length * 0.9)]} ms, avg tokens in ${avg('inTok')} / out ${avg('outTok')}`);
for (const r of rows.filter((x) => !x.ok)) console.log(`MISS: ${r.phrase} -> ${JSON.stringify(r.action ?? r.error)}`);
