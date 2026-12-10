import { Sha256 } from '@aws-crypto/sha256-js';
import { SignatureV4 } from '@smithy/signature-v4';
import { fetchAuthSession } from 'aws-amplify/auth';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { getConfig } from '../config';
import { myIdentityId, s3 } from './aws';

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
  let res: Response;
  try {
    res = await fetch(url, { method: 'POST', headers, body, signal });
  } catch (e) {
    if ((e as { name?: string }).name === 'AbortError') throw e;
    throw new Error('通信できませんでした。ネットワークを確認して、もう一度お試しください。');
  }
  const j = (await res.json().catch(() => ({}))) as DedupeResult & { message?: string };
  if (res.status === 404 && j.status === 'no_backup') return j;
  if (!res.ok) throw new Error(res.status === 403 ? 'アクセスが拒否されました。サインインし直してください。' : `検出に失敗しました (HTTP ${res.status})。しばらくしてからもう一度お試しください。`);
  return j;
}

export interface DedupeMember { id: string; reportId: string; at: number; takenAt?: number; size: number; /** SHA-256 of the photo as backed up (newer reports). Lets the app see a same-size change. */ sha256?: string }
export interface DedupeGroup { kind: 'exact' | 'similar'; members: DedupeMember[]; keep: string }
export interface DedupeReport {
  version: number;
  createdAt: number;
  backupCreatedAt: number;
  groups: DedupeGroup[];
  nearCaption: { members: DedupeMember[] }[];
  stats: { rows: number; photos: number; hashed: number; unhashed: number; exactGroups: number; similarGroups: number; nearCaptionGroups: number; extraCopies: number };
}

/** Reads the report the Lambda wrote (backup/<my identity>/dedupe/report.json). Read only. */
export async function fetchDedupeReport(reportKey: string): Promise<DedupeReport> {
  const mine = `backup/${await myIdentityId()}/dedupe/`;
  if (!reportKey.startsWith(mine) || reportKey.includes('..')) throw new Error('報告の場所が正しくありません');
  const r = await s3().send(new GetObjectCommand({ Bucket: getConfig().backupBucket!, Key: reportKey }));
  const j = JSON.parse(await r.Body!.transformToString('utf8')) as DedupeReport;
  if (!j || !Array.isArray(j.groups) || !Array.isArray(j.nearCaption) || !j.stats) throw new Error('報告の形式が正しくありません');
  return j;
}
