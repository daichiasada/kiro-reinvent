// Local stand-in for POST /api/recommend (no AWS calls): rules-only plan, mode "ai" so the UI shows the normal view.
// Run: cd infra && node scripts/run.mjs scripts/mock-api.ts   (port 8787; vite dev proxies /api to it)
import { createServer } from 'node:http';
import { inputHash, validateInput } from '../../web/src/core';
import { candidatesFor, rulesOnly, toApiDays } from '../lambda/engine';

const store = new Map<string, unknown>();
createServer((req, res) => {
  let b = '';
  req.on('data', (c) => (b += c));
  req.on('end', () => {
    const send = (code: number, o: unknown) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    const force = req.headers['x-picker-force'];
    let j: any = {};
    try { j = JSON.parse(b || '{}'); } catch { return send(400, { error: 'invalid_input', errors: ['json'] }); }
    if (j && 'lookup' in j) return store.has(j.lookup) ? send(200, { ...(store.get(j.lookup) as object), cached: true }) : send(404, { error: 'not_found', message: '共有された結果が見つかりません。保存期間 (7 日) を過ぎた可能性があります。' });
    if (force === 'rate') return send(429, { error: 'rate_limited', message: 'リクエストが多すぎます。しばらくしてからもう一度お試しください。', retryAfterSec: 372 });
    const v = validateInput(j);
    if (!v.ok || !v.value) return send(400, { error: 'invalid_input', errors: v.errors });
    const cands = candidatesFor(v.value);
    const plan = rulesOnly(v.value, cands);
    const fb = force === 'llm-fail' || force === 'daily-cap';
    const body = { ok: true, mode: fb ? 'fallback' : 'ai', fallbackReason: force === 'daily-cap' ? 'daily_cap' : force === 'llm-fail' ? 'llm_error' : null, congested: force === 'daily-cap', cached: false, summary: '条件に合うセッションを、時間と会場の移動を考慮して選びました (モック)。', days: toApiDays(plan.days, cands), dropped: 0, inputHash: inputHash(v.value).slice(0, 16) };
    if (!fb) store.set(body.inputHash, body);
    setTimeout(() => send(200, body), 600);
  });
}).listen(8787, () => console.log('mock api on 8787'));
