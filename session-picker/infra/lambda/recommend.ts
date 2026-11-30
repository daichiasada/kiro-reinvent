import { createHash } from 'node:crypto';
import { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { CHAT_LIMITS, LIMITS, inputHash, validateInput, validatePlan } from '../../web/src/core';
import {
  RULE_SUMMARY,
  callModel,
  candidatesFor,
  embedQuery,
  embedText,
  mapShortIds,
  rulesOnly,
  toApiDays,
  type FallbackReason,
} from './engine';
import { handleChat } from './chat';

const REGION = process.env.AWS_REGION ?? 'us-west-2';
const TABLE = process.env.TABLE_NAME ?? '';
const MODEL_ID = process.env.MODEL_ID ?? 'us.amazon.nova-2-lite-v1:0';
const CHAT_MODEL_ID = process.env.CHAT_MODEL_ID ?? MODEL_ID;
const SALT = process.env.HASH_SALT ?? 'picker';
const DAILY_CAP = Number(process.env.DAILY_CAP ?? 1500);
const IP_LIMIT_10M = Number(process.env.IP_LIMIT_10M ?? 10);
const IP_LIMIT_DAY = Number(process.env.IP_LIMIT_DAY ?? 60);
const CACHE_TTL_S = 7 * 24 * 3600;

const bedrock = new BedrockRuntimeClient({ region: REGION, maxAttempts: 2 });
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({ region: REGION }), { marshallOptions: { removeUndefinedValues: true } });

interface FnUrlEvent {
  rawPath?: string;
  headers?: Record<string, string | undefined>;
  body?: string;
  isBase64Encoded?: boolean;
  requestContext?: { http?: { method?: string; sourceIp?: string } };
}
interface FnUrlResult {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
}

const HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'x-robots-tag': 'noindex, nofollow',
};
const reply = (statusCode: number, body: unknown, extra: Record<string, string> = {}): FnUrlResult => ({ statusCode, headers: { ...HEADERS, ...extra }, body: JSON.stringify(body) });

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

/** Viewer address set by CloudFront (cannot be spoofed by the client). IPv6 is reduced to its /64 prefix. */
export function clientKey(h: Record<string, string | undefined>, fallbackIp?: string): string {
  const raw = (h['cloudfront-viewer-address'] ?? fallbackIp ?? 'unknown').trim();
  const v6 = /^\[([0-9a-f:]+)\]:\d+$/i.exec(raw);
  if (v6) return v6[1].split(':').slice(0, 4).join(':');
  return raw.replace(/:\d+$/, '');
}

const utcDay = (d = new Date()) => d.toISOString().slice(0, 10);

/** Atomic counter. Returns the value after the increment. */
async function bump(pk: string, ttlS: number): Promise<number> {
  const r = await ddb.send(
    new UpdateCommand({
      TableName: TABLE,
      Key: { pk },
      UpdateExpression: 'ADD #n :one SET #ttl = if_not_exists(#ttl, :ttl)',
      ExpressionAttributeNames: { '#n': 'n', '#ttl': 'ttl' },
      ExpressionAttributeValues: { ':one': 1, ':ttl': Math.floor(Date.now() / 1000) + ttlS },
      ReturnValues: 'UPDATED_NEW',
    }),
  );
  return Number(r.Attributes?.n ?? 0);
}

const log = (o: Record<string, unknown>) => console.log(JSON.stringify(o));

export async function handler(event: FnUrlEvent): Promise<FnUrlResult> {
  const t0 = Date.now();
  const h = Object.fromEntries(Object.entries(event.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
  const method = event.requestContext?.http?.method ?? 'GET';
  const path = event.rawPath ?? '/';
  if (path !== '/api/recommend' && path !== '/api/chat') return reply(404, { error: 'not_found' });
  if (method !== 'POST') return reply(405, { error: 'method_not_allowed' }, { allow: 'POST' });
  if (h['sec-fetch-site'] === 'cross-site') return reply(403, { error: 'forbidden' });

  // Body size cap before any parsing.
  const rawBody = event.body ? (event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body) : '';
  const maxBody = path === '/api/chat' ? CHAT_LIMITS.maxBody : LIMITS.maxBody;
  if (Buffer.byteLength(rawBody, 'utf8') > maxBody) return reply(413, { error: 'too_large', message: '入力が大きすぎます。' });

  // Per-IP limits (hashed key, DynamoDB TTL). Every request counts, including invalid ones.
  const ip = sha(`${SALT}|${clientKey(h, event.requestContext?.http?.sourceIp)}`).slice(0, 24);
  const now = Math.floor(Date.now() / 1000);
  try {
    const win = Math.floor(now / 600);
    const n10 = await bump(`ip10#${ip}#${win}`, 900);
    const nDay = n10 > IP_LIMIT_10M ? 0 : await bump(`ipd#${ip}#${utcDay()}`, 2 * 86400);
    if (n10 > IP_LIMIT_10M || nDay > IP_LIMIT_DAY) {
      const retryAfterSec = n10 > IP_LIMIT_10M ? (win + 1) * 600 - now : 3600;
      log({ ev: 'rate_limited', ip: ip.slice(0, 8), ms: Date.now() - t0 });
      return reply(429, { error: 'rate_limited', message: 'リクエストが多すぎます。しばらくしてからもう一度お試しください。', retryAfterSec }, { 'retry-after': String(retryAfterSec) });
    }
  } catch (e) {
    // Fail closed: without counters we cannot protect the budget.
    log({ ev: 'counter_error', err: (e as Error).name });
    return reply(503, { error: 'unavailable', message: '混み合っています。しばらくしてからもう一度お試しください。' });
  }

  let parsed: unknown;
  try {
    parsed = rawBody ? JSON.parse(rawBody) : {};
  } catch {
    return reply(400, { error: 'invalid_input', errors: ['JSON として読み取れません'] });
  }
  if (path === '/api/chat') {
    const out = await handleChat(parsed, {
      bedrock,
      modelId: CHAT_MODEL_ID,
      force: h['x-picker-force'],
      // Chat model calls count against the same global daily cap as recommendations.
      takeCap: async () => (await bump(`cap#${utcDay()}`, 3 * 86400)) <= DAILY_CAP,
      log: (o) => log({ ...o, ip: ip.slice(0, 8), ms: Date.now() - t0 }),
    });
    return reply(out.status, out.body);
  }
  // Share link: {"lookup":"<16 hex>"} returns the cached AI result for that input hash. No model call, no input stored.
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && 'lookup' in parsed) {
    const k = (parsed as { lookup: unknown }).lookup;
    if (typeof k !== 'string' || !/^[0-9a-f]{16}$/.test(k)) return reply(400, { error: 'invalid_input', errors: ['lookup: 16 桁の 16 進数で指定してください'] });
    try {
      const c = await ddb.send(new GetCommand({ TableName: TABLE, Key: { pk: `s#${k}` } }));
      if (c.Item?.body && Number(c.Item.ttl) > now) {
        log({ ev: 'lookup', ip: ip.slice(0, 8), input: k.slice(0, 12), hit: true, ms: Date.now() - t0 });
        return reply(200, { ...JSON.parse(String(c.Item.body)), cached: true });
      }
    } catch (e) {
      log({ ev: 'lookup_error', err: (e as Error).name });
      return reply(503, { error: 'unavailable', message: '混み合っています。しばらくしてからもう一度お試しください。' });
    }
    log({ ev: 'lookup', ip: ip.slice(0, 8), input: k.slice(0, 12), hit: false, ms: Date.now() - t0 });
    return reply(404, { error: 'not_found', message: '共有された結果が見つかりません。保存期間 (7 日) を過ぎた可能性があります。' });
  }
  const v = validateInput(parsed);
  if (!v.ok || !v.value) return reply(400, { error: 'invalid_input', errors: v.errors.slice(0, 10) });
  const input = v.value;
  const hash = inputHash(input);
  const force = h['x-picker-force']; // 'llm-fail' | 'daily-cap': only ever makes a request cheaper

  // Cache of AI results by normalized input.
  if (!force) {
    try {
      const c = await ddb.send(new GetCommand({ TableName: TABLE, Key: { pk: `c#${hash}` } }));
      if (c.Item?.body && Number(c.Item.ttl) > now) {
        log({ ev: 'recommend', ip: ip.slice(0, 8), input: hash.slice(0, 12), mode: 'ai', cached: true, ms: Date.now() - t0 });
        return reply(200, { ...JSON.parse(String(c.Item.body)), cached: true });
      }
    } catch (e) {
      log({ ev: 'cache_read_error', err: (e as Error).name });
    }
  }

  // Global daily cap on model calls.
  let reason: FallbackReason | null = null;
  let congested = false;
  try {
    const used = await bump(`cap#${utcDay()}`, 3 * 86400);
    if (used > DAILY_CAP || force === 'daily-cap') {
      reason = 'daily_cap';
      congested = true;
    }
  } catch (e) {
    log({ ev: 'cap_error', err: (e as Error).name });
    reason = 'daily_cap';
    congested = true;
  }

  let queryVec: number[] | undefined;
  let tokens = { in: 0, out: 0, embed: 0 };
  if (!reason) {
    try {
      const q = await embedQuery(bedrock, embedText(input));
      queryVec = q.vec;
      tokens.embed = q.tokens;
    } catch (e) {
      log({ ev: 'embed_error', err: (e as Error).name });
      reason = 'embed_error';
    }
  }
  const cands = candidatesFor(input, queryVec);

  let summary = RULE_SUMMARY;
  let plan = rulesOnly(input, cands);
  let model: string | null = null;
  if (!reason) {
    try {
      if (force === 'llm-fail') throw new Error('forced');
      const r = await callModel(bedrock, MODEL_ID, input, cands);
      tokens = { ...tokens, in: r.inputTokens, out: r.outputTokens };
      const vp = validatePlan(mapShortIds(r.raw, cands), cands, input, true);
      if (vp.days.some((d) => d.items.some((i) => i.source === 'ai'))) {
        plan = vp;
        summary = vp.summary || summary;
        model = MODEL_ID;
      } else {
        reason = 'llm_invalid';
      }
    } catch (e) {
      log({ ev: 'llm_error', err: (e as Error).name });
      reason = 'llm_error';
    }
  }

  const body = {
    ok: true,
    mode: reason ? 'fallback' : 'ai',
    fallbackReason: reason,
    congested,
    cached: false,
    summary,
    days: toApiDays(plan.days, cands),
    dropped: plan.dropped.length,
    inputHash: hash.slice(0, 16),
  };
  if (!reason) {
    try {
      const json = JSON.stringify(body);
      await ddb.send(new PutCommand({ TableName: TABLE, Item: { pk: `c#${hash}`, body: json, ttl: now + CACHE_TTL_S } }));
      // Short alias for share links (first 16 hex chars of the hash). Holds the same result, never the input.
      await ddb.send(new PutCommand({ TableName: TABLE, Item: { pk: `s#${hash.slice(0, 16)}`, body: json, ttl: now + CACHE_TTL_S } }));
    } catch (e) {
      log({ ev: 'cache_write_error', err: (e as Error).name });
    }
  }
  log({ ev: 'recommend', ip: ip.slice(0, 8), input: hash.slice(0, 12), mode: body.mode, reason, congested, model, cands: cands.length, tokens, ms: Date.now() - t0 });
  return reply(200, body);
}
