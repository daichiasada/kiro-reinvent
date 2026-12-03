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
import {
  DEFAULT_REC_TIMEOUT_MS,
  ERGO_EMBED_TIMEOUT_MS,
  ERGO_NOTICE,
  ERGO_REC_TIMEOUT_MS,
  HANDLER_BUDGET_MS,
  fallbackTimeoutMs,
  gateErgo,
  withRulesOnly,
  parseMode,
  type ErgoInfo,
  type ErgoLimits,
  type ErgoReason,
  type ErgoStore,
} from './mode';

const REGION = process.env.AWS_REGION ?? 'us-west-2';
const TABLE = process.env.TABLE_NAME ?? '';
const MODEL_ID = process.env.MODEL_ID ?? 'us.amazon.nova-2-lite-v1:0';
const CHAT_MODEL_ID = process.env.CHAT_MODEL_ID ?? MODEL_ID;
const ERGO_MODEL_ID = process.env.ERGO_MODEL_ID ?? 'us.amazon.ergo-1.0';
const ERGO_CHAT_MODEL_ID = process.env.ERGO_CHAT_MODEL_ID ?? ERGO_MODEL_ID;
const SALT = process.env.HASH_SALT ?? 'picker';
const DAILY_CAP = Number(process.env.DAILY_CAP ?? 1500);
const IP_LIMIT_10M = Number(process.env.IP_LIMIT_10M ?? 10);
const IP_LIMIT_DAY = Number(process.env.IP_LIMIT_DAY ?? 60);
/** ERGO limits (PICKER_DESIGN.md "ERGO モード"). Worst case per call ~US$0.062 (8k in, 16k out); 150 calls/day ~US$9.3 ~1,400 yen. */
const ERGO_LIMITS: ErgoLimits = {
  dailyCap: Number(process.env.ERGO_DAILY_CAP ?? 150),
  maxConcurrent: Number(process.env.ERGO_MAX_CONCURRENT ?? 2),
  ip10m: Number(process.env.IP_LIMIT_ERGO_10M ?? 2),
  ipDay: Number(process.env.IP_LIMIT_ERGO_DAY ?? 5),
  chatIp10m: Number(process.env.IP_LIMIT_ERGO_CHAT_10M ?? 6),
  chatIpDay: Number(process.env.IP_LIMIT_ERGO_CHAT_DAY ?? 20),
};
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

/** DynamoDB-backed store for the ERGO gate. A slot is an item with `exp` (epoch s); it is free when absent or expired, so a
 * crashed Lambda cannot leave it stuck for longer than SLOT_TTL_S. Release sets exp to 0 (UpdateItem, no new IAM action). */
const ergoStore: ErgoStore = {
  bump,
  async acquire(pk, nowS, ttlS) {
    try {
      await ddb.send(
        new PutCommand({
          TableName: TABLE,
          Item: { pk, exp: nowS + ttlS, ttl: nowS + ttlS + 3600 },
          ConditionExpression: 'attribute_not_exists(pk) OR #exp < :now',
          ExpressionAttributeNames: { '#exp': 'exp' },
          ExpressionAttributeValues: { ':now': nowS },
        }),
      );
      return true;
    } catch (e) {
      if ((e as Error).name === 'ConditionalCheckFailedException') return false;
      throw e;
    }
  },
  async release(pk) {
    await ddb.send(new UpdateCommand({ TableName: TABLE, Key: { pk }, UpdateExpression: 'SET #exp = :z', ExpressionAttributeNames: { '#exp': 'exp' }, ExpressionAttributeValues: { ':z': 0 } }));
  },
};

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
  // Opt-in ERGO mode. Only the two allowlisted words are accepted; model ids never come from the client.
  const pm = parseMode(parsed);
  if (!pm.ok) return reply(400, { error: 'invalid_input', errors: pm.errors });
  const ergoMode = pm.mode === 'ergo';
  const deadline = t0 + HANDLER_BUDGET_MS;
  if (path === '/api/chat') {
    const out = await handleChat(parsed, {
      bedrock,
      modelId: CHAT_MODEL_ID,
      force: h['x-picker-force'],
      ergo: ergoMode ? { modelId: ERGO_CHAT_MODEL_ID, gate: () => gateErgo(ergoStore, ERGO_LIMITS, 'chat', ip, Math.floor(Date.now() / 1000), h['x-picker-force']), remainingMs: () => deadline - Date.now() } : undefined,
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
  const force = h['x-picker-force']; // 'llm-fail' | 'daily-cap' | 'ergo-cap': only ever makes a request cheaper

  // Cache of AI results by normalized input. ERGO results live under their own key (ce#) and never touch c#.
  const cacheKey = (ergo: boolean) => `${ergo ? 'ce' : 'c'}#${hash}`;
  const ergoOnly = (info: ErgoInfo): { ergo: ErgoInfo } => ({ ergo: info });
  if (!force) {
    try {
      const c = await ddb.send(new GetCommand({ TableName: TABLE, Key: { pk: cacheKey(ergoMode) } }));
      if (c.Item?.body && Number(c.Item.ttl) > now) {
        log({ ev: 'recommend', ip: ip.slice(0, 8), input: hash.slice(0, 12), mode: 'ai', cached: true, ergo: ergoMode, ms: Date.now() - t0 });
        return reply(200, { ...JSON.parse(String(c.Item.body)), cached: true, ...(ergoMode ? ergoOnly({ requested: true, used: true }) : {}) });
      }
    } catch (e) {
      log({ ev: 'cache_read_error', err: (e as Error).name });
    }
  }

  // ERGO attempt gate: per-IP ERGO limits -> in-flight slot -> ERGO daily cap (counted before the call).
  let ergoInfo: ErgoInfo | undefined = ergoMode ? { requested: true, used: false } : undefined;
  let ergoGate: Awaited<ReturnType<typeof gateErgo>> | undefined;
  if (ergoMode) {
    ergoGate = await gateErgo(ergoStore, ERGO_LIMITS, 'recommend', ip, now, force);
    if (!ergoGate.ok) ergoInfo = { requested: true, used: false, notice: ERGO_NOTICE[ergoGate.reason] };
  }
  const ergoLive = ergoGate?.ok === true;
  const ergoFail = (r: ErgoReason) => {
    ergoInfo = { requested: true, used: false, notice: ERGO_NOTICE[r] };
  };

  let reason: FallbackReason | null = null;
  let congested = false;
  /** Global daily cap on default-model calls (Nova). Not used by a successful ERGO call, which has its own cap. */
  const takeDefaultCap = async () => {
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
  };
  if (!ergoLive) await takeDefaultCap();

  let queryVec: number[] | undefined;
  let tokens = { in: 0, out: 0, embed: 0 };
  if (!reason) {
    try {
      const q = await embedQuery(bedrock, embedText(input), ergoLive ? ERGO_EMBED_TIMEOUT_MS : undefined);
      queryVec = q.vec;
      tokens.embed = q.tokens;
    } catch (e) {
      log({ ev: 'embed_error', err: (e as Error).name });
      reason = 'embed_error';
      if (ergoGate?.ok) {
        await ergoGate.release();
        ergoFail('error');
      }
    }
  }
  const cands = candidatesFor(input, queryVec);

  let summary = RULE_SUMMARY;
  let plan = rulesOnly(input, cands);
  let model: string | null = null;
  let usedErgo = false;
  /** One model attempt. Returns the failure reason instead of throwing. */
  const attempt = async (modelId: string, timeoutMs: number): Promise<FallbackReason | null> => {
    try {
      if (force === 'llm-fail') throw new Error('forced');
      const r = await callModel(bedrock, modelId, input, cands, timeoutMs);
      tokens = { ...tokens, in: r.inputTokens, out: r.outputTokens };
      const vp = validatePlan(mapShortIds(r.raw, cands), cands, input, true);
      if (!vp.days.some((d) => d.items.some((i) => i.source === 'ai'))) return 'llm_invalid';
      plan = vp;
      summary = vp.summary || summary;
      model = modelId;
      return null;
    } catch (e) {
      log({ ev: 'llm_error', err: (e as Error).name, ergo: modelId === ERGO_MODEL_ID });
      return 'llm_error';
    }
  };
  if (!reason && ergoGate?.ok) {
    const capUsed = ergoGate.capUsed;
    try {
      reason = await attempt(ERGO_MODEL_ID, ERGO_REC_TIMEOUT_MS);
    } finally {
      await ergoGate.release();
    }
    if (!reason) {
      usedErgo = true;
      ergoInfo = { requested: true, used: true, capLeft: Math.max(0, ERGO_LIMITS.dailyCap - capUsed) };
    } else {
      // ERGO failed (a timed-out call may still be billed). Fall back to the default model if time is left.
      ergoFail('error');
      reason = null;
      const t = fallbackTimeoutMs(deadline - Date.now(), DEFAULT_REC_TIMEOUT_MS);
      if (t === null) reason = 'llm_error';
      else {
        await takeDefaultCap();
        if (!reason) reason = await attempt(MODEL_ID, t);
      }
    }
  } else if (!reason) {
    reason = await attempt(MODEL_ID, DEFAULT_REC_TIMEOUT_MS);
  }

  const base = {
    ok: true,
    mode: reason ? 'fallback' : 'ai',
    fallbackReason: reason,
    congested,
    cached: false,
    summary,
    days: toApiDays(plan.days, cands),
    dropped: plan.dropped.length,
    inputHash: hash.slice(0, 16),
    model: usedErgo ? 'ergo' : 'default',
  };
  if (!reason) {
    try {
      const json = JSON.stringify(base);
      await ddb.send(new PutCommand({ TableName: TABLE, Item: { pk: cacheKey(usedErgo), body: json, ttl: now + CACHE_TTL_S } }));
      // Short alias for share links (first 16 hex chars of the hash). Holds the same result, never the input.
      // An ERGO result only takes the alias when none is live, so it never replaces the plan behind an existing link.
      await ddb
        .send(
          new PutCommand({
            TableName: TABLE,
            Item: { pk: `s#${hash.slice(0, 16)}`, body: json, ttl: now + CACHE_TTL_S },
            ...(usedErgo ? { ConditionExpression: 'attribute_not_exists(pk) OR #ttl < :now', ExpressionAttributeNames: { '#ttl': 'ttl' }, ExpressionAttributeValues: { ':now': now } } : {}),
          }),
        )
        .catch((e: Error) => {
          if (!(usedErgo && e.name === 'ConditionalCheckFailedException')) throw e;
        });
    } catch (e) {
      log({ ev: 'cache_write_error', err: (e as Error).name });
    }
  }
  // A rules-only result (no model output at all) must not claim "通常モードで作りました".
  const finalErgo: ErgoInfo | undefined = ergoInfo && reason ? withRulesOnly(ergoInfo, ergoLive) : ergoInfo;
  const body = finalErgo ? { ...base, ergo: finalErgo } : base;
  log({ ev: 'recommend', ip: ip.slice(0, 8), input: hash.slice(0, 12), mode: base.mode, reason, congested, model, cands: cands.length, tokens, ergo: ergoInfo ? (usedErgo ? 'used' : 'fallback') : undefined, ms: Date.now() - t0 });
  return reply(200, body);
}
