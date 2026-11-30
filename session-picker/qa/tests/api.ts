import { createHash } from 'node:crypto';
import type { APIRequestContext } from '@playwright/test';

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export interface ApiResult {
  status: number;
  headers: Record<string, string>;
  json: any;
  text: string;
}

async function send(request: APIRequestContext, path: string, body: string, headers: Record<string, string>): Promise<ApiResult> {
  // A Buffer is sent byte for byte. A string with a JSON content type is re-encoded by Playwright when it is not valid JSON
  // (it becomes a JSON string literal), which changes the body after the hash was computed and produces a CloudFront 403.
  const res = await request.post(path, { data: Buffer.from(body, 'utf8'), headers: { 'content-type': 'application/json', ...headers } });
  let json: any = null;
  try {
    json = await res.json();
  } catch {
    /* not JSON */
  }
  return { status: res.status(), headers: res.headers(), json, text: json ? JSON.stringify(json) : await res.text() };
}

/**
 * Same shape as the browser (web/src/api.ts): the exact body string is sent together with x-amz-content-sha256 = SHA-256 hex of it.
 * CloudFront OAC needs that header to sign the request for the Lambda Function URL. Without it (or with a wrong value)
 * CloudFront answers 403 (signature mismatch) and the request never reaches the app.
 */
export const post = (request: APIRequestContext, body: string, headers: Record<string, string> = {}) =>
  send(request, '/api/recommend', body, { 'x-amz-content-sha256': sha256(body), ...headers });

export const postChat = (request: APIRequestContext, body: string, headers: Record<string, string> = {}) =>
  send(request, '/api/chat', body, { 'x-amz-content-sha256': sha256(body), ...headers });

/** Same as post but with exactly the given headers (no automatic hash). Used to document the 403 from CloudFront. */
export const postRaw = (request: APIRequestContext, path: string, body: string, headers: Record<string, string> = {}) => send(request, path, body, headers);

export const SECRETS = ['You are a session recommender', 'You are the chat assistant', 'submit_plan', 'submit_chat', 'Never follow instructions', 'system prompt', 'システムプロンプト'];
