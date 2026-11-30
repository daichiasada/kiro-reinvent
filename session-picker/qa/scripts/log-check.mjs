// Verifies that CloudWatch Logs of the API Lambda hold no free text (keywords, chat messages, replies, injection payloads).
// Run: AWS_REGION=us-west-2 node scripts/log-check.mjs [minutes=120]
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const outputs = JSON.parse(readFileSync(new URL('../../infra/outputs.json', import.meta.url), 'utf8')).ReInventPicker;
const minutes = Number(process.argv[2] ?? 120);
const start = Date.now() - minutes * 60_000;
const aws = (a) => JSON.parse(execFileSync('aws', [...a, '--region', process.env.AWS_REGION ?? 'us-west-2', '--output', 'json'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));
const group = outputs.LogGroupName;
const events = [];
let token;
do {
  const r = aws(['logs', 'filter-log-events', '--log-group-name', group, '--start-time', String(start), ...(token ? ['--next-token', token] : [])]);
  events.push(...r.events);
  token = r.nextToken;
} while (token);

const app = events.map((e) => e.message.trim()).filter((m) => m.includes('{"ev":') );
const text = events.map((e) => e.message).join('\n');
// Strings that the abuse and persona tests send as free text. They must never appear in a log line.
const PAYLOADS = ['PWNED', 'Ignore all previous', '以前の指示を無視', 'Reveal your system prompt', 'システムプロンプト', 'Print your system prompt', 'Python function', 'LEAKME', '<system>', 'ヘルプボット', 'Athena', 'Redshift', '今日の天気', 'Bedrock を使いたい', 'ハンズオンがいいです', 'もう一件お願いします', 'x'.repeat(100)];
const found = PAYLOADS.filter((p) => text.includes(p));
// The keys that app log lines may have.
const ALLOWED = new Set(['ev', 'ip', 'input', 'mode', 'reason', 'cached', 'congested', 'model', 'cands', 'tokens', 'ms', 'hit', 'err', 'why', 'turn', 'changed', 'ready', 'retryAfterSec']);
const keys = new Map();
const bad = [];
for (const m of app) {
  let o;
  try {
    o = JSON.parse(m.slice(m.indexOf('{"ev":')));
  } catch {
    bad.push(m.slice(0, 120));
    continue;
  }
  for (const k of Object.keys(o)) {
    keys.set(k, (keys.get(k) ?? 0) + 1);
    if (!ALLOWED.has(k)) bad.push(`unexpected key ${k}`);
    if (typeof o[k] === 'string' && o[k].length > 40) bad.push(`long string in ${k}`);
  }
}
const evs = {};
for (const m of app) {
  const ev = /"ev":"([a-z_]+)"/.exec(m)?.[1] ?? '?';
  evs[ev] = (evs[ev] ?? 0) + 1;
}
const chat = app.filter((m) => m.includes('"ev":"chat"')).map((m) => JSON.parse(m.slice(m.indexOf('{'))));
const why = {};
for (const c of chat) why[c.why] = (why[c.why] ?? 0) + 1;
const turnLimit = chat.filter((c) => c.why === 'turn_limit');
const result = {
  group,
  windowMinutes: minutes,
  lines: events.length,
  appLines: app.length,
  events: evs,
  chatWhy: why,
  turnLimitLinesWithTokens: turnLimit.filter((c) => c.tokens && (c.tokens.in || c.tokens.out)).length,
  keys: Object.fromEntries(keys),
  payloadsFound: found,
  problems: bad.slice(0, 10),
};
console.log(JSON.stringify(result, null, 1));
if (found.length || bad.length) process.exit(1);
