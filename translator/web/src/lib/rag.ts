import { Sha256 } from '@aws-crypto/sha256-js';
import { SignatureV4 } from '@smithy/signature-v4';
import { fetchAuthSession } from 'aws-amplify/auth';
import { getConfig } from '../config';
import venueSources from '../data/venueSources.json';

/**
 * 質問 client. The grounded pipeline (query rewrite, AWS Knowledge MCP + Bedrock KB retrieval,
 * cited answer, citation check) runs in the ask Lambda; this file signs the request with the
 * user's Cognito credentials (SigV4, service "lambda") and parses the NDJSON event stream.
 * Protocol: ASK_ARCHITECTURE.md.
 */

export type Origin = 'docs' | 'jp-kb' | 'venue';
export interface Source {
  n: number;
  url: string;
  title: string;
  origin: Origin;
}
export interface HistoryTurn {
  q: string;
  a: string;
}
export type Step = 'rewrite' | 'search' | 'answer' | 'verify';
export type AskEvent =
  | { type: 'status'; step: Step }
  | { type: 'rewrite'; query: string; en: string }
  | { type: 'sources'; items: Source[]; used: Origin[]; failed: Origin[] }
  | { type: 'delta'; text: string }
  | { type: 'final'; answer: string; sources: Source[]; removed: number; grounded: boolean; clarify?: boolean }
  | { type: 'error'; message: string };

export const NO_ANSWER = '分かりません';
/** Turns of memory sent with each question (the Lambda rejects more). */
export const MEMORY_TURNS = 6;
export const ORIGIN_LABEL: Record<Origin, string> = { docs: 'AWS ドキュメント', 'jp-kb': 'AWS 日本語サイト', venue: 're:Invent 会場情報' };

const VENUE_URLS: ReadonlySet<string> = new Set(venueSources);

/**
 * Only AWS documentation and aws.amazon.com pages are ever linked (the Lambda filters too). Venue sources must
 * additionally be the exact URL of an ingested venue doc (data/venueSources.json, written by infra/scripts/venue-pack).
 */
export function safeSourceUrl(url: string, origin?: Origin): boolean {
  if (origin === 'venue') return VENUE_URLS.has(url);
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && (u.hostname === 'docs.aws.amazon.com' || u.hostname === 'aws.amazon.com');
  } catch {
    return false;
  }
}

async function signedInit(url: URL, body: string): Promise<RequestInit> {
  const { credentials } = await fetchAuthSession();
  if (!credentials) throw new Error('サインインが必要です');
  const signer = new SignatureV4({ service: 'lambda', region: getConfig().region, sha256: Sha256, credentials });
  const req = await signer.sign({
    method: 'POST',
    protocol: 'https:',
    hostname: url.hostname,
    path: url.pathname,
    headers: { host: url.hostname, 'content-type': 'application/json' },
    body,
  });
  // The browser sets Host itself (it is a forbidden request header).
  const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => k.toLowerCase() !== 'host'));
  return { method: 'POST', headers, body };
}

/** Asks one question with conversation memory and reports every streamed event. */
export async function ask(question: string, history: HistoryTurn[], onEvent: (e: AskEvent) => void, signal?: AbortSignal): Promise<void> {
  const cfg = getConfig();
  if (!cfg.askUrl) throw new Error('質問機能の設定がありません (askUrl)');
  const url = new URL(cfg.askUrl);
  const body = JSON.stringify({ question, history: history.slice(-MEMORY_TURNS) });
  const res = await fetch(url, { ...(await signedInit(url, body)), signal });
  if (!res.ok || !res.body) {
    let message = `HTTP ${res.status}`;
    try {
      const j = (await res.json()) as { message?: string };
      if (j.message) message = j.message;
    } catch {
      // Lambda URL auth errors are not NDJSON events.
    }
    if (res.status === 403) message = 'アクセスが拒否されました。サインインし直してください。';
    throw new Error(message);
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '';
  const flush = (line: string) => {
    if (!line.trim()) return;
    const e = JSON.parse(line) as AskEvent;
    if (e.type === 'error') throw new Error(e.message);
    onEvent(e);
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += value;
    let i: number;
    while ((i = buf.indexOf('\n')) >= 0) {
      flush(buf.slice(0, i));
      buf = buf.slice(i + 1);
    }
  }
  flush(buf);
}
