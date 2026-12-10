import { Sha256 } from '@aws-crypto/sha256-js';
import { SignatureV4 } from '@smithy/signature-v4';
import { fetchAuthSession } from 'aws-amplify/auth';
import { getConfig } from '../config';

/**
 * 重複写真の検出 client (Issue #39). Signs a POST to the dedupe Lambda Function URL (SigV4, service "lambda") and sends the
 * Cognito ID token in x-id-token: the Lambda resolves the caller's identity from that token only (detection only, no deletes).
 */
export interface DedupeStats {
  [k: string]: number;
}
export interface DedupeResult {
  status: 'ok' | 'no_backup';
  message?: string;
  reportKey?: string;
  version?: number;
  createdAt?: number;
  backupCreatedAt?: number;
  stats?: DedupeStats;
}

export async function runDedupe(signal?: AbortSignal): Promise<DedupeResult> {
  const cfg = getConfig();
  if (!cfg.dedupeUrl) throw new Error('重複検出の設定がありません (dedupeUrl)');
  const url = new URL(cfg.dedupeUrl);
  const session = await fetchAuthSession();
  const idToken = session.tokens?.idToken?.toString();
  if (!session.credentials || !idToken) throw new Error('サインインが必要です');
  const body = '{}';
  const signer = new SignatureV4({ service: 'lambda', region: cfg.region, sha256: Sha256, credentials: session.credentials });
  const req = await signer.sign({
    method: 'POST',
    protocol: 'https:',
    hostname: url.hostname,
    path: url.pathname,
    headers: { host: url.hostname, 'content-type': 'application/json', 'x-id-token': idToken },
    body,
  });
  // The browser sets Host itself (it is a forbidden request header).
  const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => k.toLowerCase() !== 'host'));
  const res = await fetch(url, { method: 'POST', headers, body, signal });
  const j = (await res.json().catch(() => ({}))) as DedupeResult & { message?: string };
  if (res.status === 404 && j.status === 'no_backup') return j;
  if (!res.ok) throw new Error(res.status === 403 ? 'アクセスが拒否されました。サインインし直してください。' : j.message ?? `HTTP ${res.status}`);
  return j;
}
