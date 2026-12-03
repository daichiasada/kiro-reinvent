import { sha256Hex, validateInput, type ChatReply, type ChatRequest, type PickerInput } from './core';

export interface ApiItem {
  id: string;
  code: string;
  title: string;
  titleJa: string;
  start: string;
  end: string;
  room: string;
  venueId: string;
  track: string;
  level: number;
  format: string;
  reason: string;
  source: 'ai' | 'rule';
  /** Second candidate for the same time slot. */
  alt?: Omit<ApiItem, 'alt'>;
}
export interface ApiDay {
  date: string;
  items: ApiItem[];
}
export type FallbackReason = 'daily_cap' | 'embed_error' | 'llm_error' | 'llm_invalid' | 'llm_disabled';
export interface RecommendResult {
  ok: true;
  mode: 'ai' | 'fallback';
  fallbackReason: FallbackReason | null;
  congested: boolean;
  cached: boolean;
  summary: string;
  days: ApiDay[];
  dropped: number;
  inputHash: string;
  /** Which model made the plan. Absent in old servers and old results (treated as default). */
  model?: 'default' | 'ergo';
  /** Present when ERGO was requested. notice is set when the server fell back to the default model. */
  ergo?: ErgoInfo;
}
export interface ErgoInfo {
  requested: boolean;
  used: boolean;
  capLeft?: number;
  notice?: string;
  /** The result is rules-only (no model made it); the notice says so. Absent in older servers. */
  rulesOnly?: boolean;
}
/** Per-request model choice. 'ergo' adds the top-level field mode; the default request carries no extra field. */
export interface CallOptions {
  mode?: 'default' | 'ergo';
  signal?: AbortSignal;
}
/**
 * Client ceilings for ERGO requests (ms). The default requests keep no extra timeout.
 * Chain: server handler budget 58 s < Lambda / CloudFront origin read timeout 60 s < ERGO_CHAT_TIMEOUT_MS 62 s < ERGO_TIMEOUT_MS 65 s.
 * The client must not give up before the server's last possible answer (the server may legitimately answer after about
 * 55 s: ERGO 40 s, then a Nova fallback; if CloudFront cuts at 60 s the client sees that 504 first, which is still an error).
 */
export const ERGO_TIMEOUT_MS = 65_000;
export const ERGO_CHAT_TIMEOUT_MS = 62_000;

export type ErrorKind = 'timeout' | 'invalid' | 'too_large' | 'rate_limited' | 'not_found' | 'busy' | 'network' | 'server';
export class ApiError extends Error {
  constructor(
    public kind: ErrorKind,
    message: string,
    public retryAfterSec?: number,
  ) {
    super(message);
  }
}


/**
 * POST JSON to the API. CloudFront signs the body for the Lambda Function URL (OAC), which needs the body's SHA-256
 * in x-amz-content-sha256, so the exact string that is sent is hashed here.
 */
async function send(path: string, body: unknown, signal?: AbortSignal, timeoutMs?: number): Promise<{ res: Response; j: Record<string, unknown> | null }> {
  const text = JSON.stringify(body);
  let res: Response;
  // ERGO only: a ceiling of its own. The caller's signal (cancel) still wins; a timeout is reported as ApiError('timeout').
  const own = timeoutMs ? new AbortController() : null;
  let timedOut = false;
  const timer = own ? setTimeout(() => { timedOut = true; own.abort(); }, timeoutMs) : null;
  const onCancel = () => own?.abort();
  if (own && signal) {
    if (signal.aborted) own.abort();
    else signal.addEventListener('abort', onCancel, { once: true });
  }
  try {
    res = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-amz-content-sha256': sha256Hex(text) },
      body: text,
      signal: own ? own.signal : signal,
    });
  } catch (e) {
    if (timedOut) throw new ApiError('timeout', 'ERGOの応答に時間がかかりすぎました。通常モードでもう一度お試しください。');
    if ((e as Error).name === 'AbortError') throw e;
    throw new ApiError('network', '通信できませんでした。ネットワークを確認して、もう一度お試しください。');
  } finally {
    if (timer) clearTimeout(timer);
    signal?.removeEventListener('abort', onCancel);
  }
  let j: Record<string, unknown> | null = null;
  try {
    j = (await res.json()) as Record<string, unknown>;
  } catch {
    j = null;
  }
  return { res, j };
}

function fail(res: Response, j: Record<string, unknown> | null): never {
  const msg = typeof j?.message === 'string' ? j.message : '';
  if (res.status === 429) {
    const sec = typeof j?.retryAfterSec === 'number' ? j.retryAfterSec : Number(res.headers.get('retry-after')) || undefined;
    throw new ApiError('rate_limited', msg || 'リクエストが多すぎます。しばらくしてからもう一度お試しください。', sec);
  }
  if (res.status === 400) throw new ApiError('invalid', '入力内容を確認してください。' + (Array.isArray(j?.errors) ? ` (${(j!.errors as string[]).slice(0, 3).join(' / ')})` : ''));
  if (res.status === 413) throw new ApiError('too_large', '入力が長すぎます。短くしてください。');
  if (res.status === 404) throw new ApiError('not_found', msg || '共有された結果が見つかりません。');
  if (res.status === 503) throw new ApiError('busy', msg || '混み合っています。しばらくしてからもう一度お試しください。');
  throw new ApiError('server', 'サーバーでエラーが起きました。しばらくしてからもう一度お試しください。');
}

async function post(body: unknown, signal?: AbortSignal, timeoutMs?: number): Promise<RecommendResult> {
  const { res, j } = await send('/api/recommend', body, signal, timeoutMs);
  if (res.ok && j && j.ok === true && Array.isArray(j.days)) return j as unknown as RecommendResult;
  return fail(res, j);
}

/** One chat turn. The server is stateless: the request carries the whole memory (state). */
export async function chat(req: ChatRequest, o: CallOptions = {}): Promise<ChatReply> {
  const ergo = o.mode === 'ergo';
  const { res, j } = await send('/api/chat', ergo ? { ...req, mode: 'ergo' } : req, o.signal, ergo ? ERGO_CHAT_TIMEOUT_MS : undefined);
  if (res.ok && j && j.ok === true && typeof j.reply === 'string' && j.input && typeof j.input === 'object') {
    // An older server (or a test double) may answer with scalar experience/goal: read it through the same validator.
    const v = validateInput(j.input);
    return (v.ok && v.value ? { ...j, input: v.value } : j) as unknown as ChatReply;
  }
  return fail(res, j);
}

export const recommend = (input: PickerInput, o: CallOptions = {}) =>
  o.mode === 'ergo' ? post({ ...input, mode: 'ergo' }, o.signal, ERGO_TIMEOUT_MS) : post(input, o.signal);
/** Share link: returns the cached AI result for a 16-hex input hash. Never sends or stores the input. */
export const lookup = (hash: string, signal?: AbortSignal) => post({ lookup: hash }, signal);
