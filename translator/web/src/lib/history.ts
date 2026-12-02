/**
 * On-device history for 会話, カメラ and 質問 (IndexedDB stores added in DB v4).
 * Nothing here is sent anywhere. What is stored, limits and the reasons are in
 * HISTORY_STORAGE.md at the repository root.
 */
import { run, type StoreName } from './db';
import { oplogUsage } from './oplog/db';
import { timelineUsage } from './timeline/locLog';
import type { Lang } from './transcribe';
import type { TextBox } from './vision';

export interface ConvItem {
  at: number;
  lang: Lang;
  original: string;
  translated: string;
}

/** One face-to-face conversation: final utterances only, text only (no audio). */
export interface ConvSession {
  id: string;
  startedAt: number;
  endedAt: number;
  title?: string;
  /** 'ai' = made from the summary and not edited. Missing means typed by the user (older sessions). */
  titleSource?: 'ai' | 'user';
  partner?: string;
  langs: Lang[];
  items: ConvItem[];
}

/** A camera photo saved by the shutter or by AI 解説 (LIVE scans are never saved). */
export interface CamShot {
  id: string;
  at: number;
  /** JPEG, longest side <= 1280 px. */
  image: Blob;
  /** JPEG, longest side <= 240 px, for the history list. */
  thumb: Blob;
  width: number;
  height: number;
  /** Detected English lines, their translation and geometry (ratios of the image). */
  boxes: TextBox[];
  explain?: { question: string; text: string };
  /** Venue name, only when location sharing was on. */
  venue?: string;
}

export interface AskSource {
  title?: string;
  url: string;
  /** Citation number used as [n] in the answer. */
  n?: number;
  origin?: 'docs' | 'jp-kb' | 'venue';
}
export interface AskTurn {
  at: number;
  question: string;
  /** Verified answer (only sentences with citations). */
  answer: string;
  sources?: AskSource[];
  /** Standalone search query the server rewrote from the question and memory. */
  query?: string;
  /** Sentences the server dropped for lacking a valid citation (missing in threads saved before this field). */
  removed?: number;
  /** True when the answer has cited sentences (false for 分かりません). */
  grounded?: boolean;
  /** Sources that could not be searched for this answer. */
  failed?: ('docs' | 'jp-kb' | 'venue')[];
}
/** A 質問 thread (filled by the 質問 tab). */
export interface AskThread {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  turns: AskTurn[];
}

// ---- retention (see HISTORY_STORAGE.md for the measurements behind the numbers) ----
export const CONV_MAX_SESSIONS = 300;
/** A new conversation starts after this much silence. */
export const CONV_SILENCE_MS = 10 * 60_000;
export const CAM_MAX_SHOTS = 100;
export const CAM_MAX_BYTES = 60 * 1024 * 1024;
export const ASK_MAX_THREADS = 200;

const byNewest = <T>(key: keyof T) => (a: T, b: T) => (b[key] as number) - (a[key] as number);
const getAll = <T>(store: StoreName) => run<T[]>(store, 'readonly', (s) => s.getAll());
const deleteIds = (store: StoreName, ids: string[]) =>
  ids.length ? run(store, 'readwrite', (s) => ids.forEach((id) => s.delete(id))) : Promise.resolve();
const clearStore = (store: StoreName) => run(store, 'readwrite', (s) => void s.clear());

const enc = new TextEncoder();
/** Approximate stored size: Blob bytes plus the UTF-8 length of the rest as JSON. */
function sizeOf(rec: object): number {
  let blobs = 0;
  const json = JSON.stringify(rec, (_k, v) => {
    if (v instanceof Blob) {
      blobs += v.size;
      return undefined;
    }
    return v;
  });
  return blobs + enc.encode(json).length;
}

// ---------- 会話 ----------
export async function listConvSessions(): Promise<ConvSession[]> {
  return (await getAll<ConvSession>('convSessions')).toSorted(byNewest('startedAt'));
}
export const getConvSession = (id: string) => run<ConvSession | undefined>('convSessions', 'readonly', (s) => s.get(id));
export const saveConvSession = (c: ConvSession) => run('convSessions', 'readwrite', (s) => void s.put(c));
export const deleteConvSession = (id: string) => run('convSessions', 'readwrite', (s) => void s.delete(id));
export const deleteAllConv = () => clearStore('convSessions');

/**
 * Appends one final utterance to session `id`, creating the session if needed.
 * Read and write happen in one transaction, so a rename made from the history
 * sheet meanwhile is kept. Returns how many old sessions were removed.
 */
export async function appendConvItem(id: string, item: ConvItem): Promise<number> {
  let created = false;
  await run('convSessions', 'readwrite', (s) => {
    const g = s.get(id);
    g.onsuccess = () => {
      const old = g.result as ConvSession | undefined;
      created = !old;
      const base: ConvSession = old ?? { id, startedAt: item.at, endedAt: item.at, langs: [], items: [] };
      s.put({
        ...base,
        endedAt: item.at,
        langs: base.langs.includes(item.lang) ? base.langs : [...base.langs, item.lang],
        items: [...base.items, item],
      });
    };
  });
  return created ? pruneConv() : 0;
}

/** Stores an AI title only while the session has no title (a title typed by the user is never replaced). */
export async function setAutoTitle(id: string, title: string): Promise<void> {
  await run('convSessions', 'readwrite', (s) => {
    const g = s.get(id);
    g.onsuccess = () => {
      const c = g.result as ConvSession | undefined;
      if (c && !c.title) s.put({ ...c, title, titleSource: 'ai' });
    };
  });
}

async function pruneConv(): Promise<number> {
  const all = await listConvSessions();
  const old = all.slice(CONV_MAX_SESSIONS).map((c) => c.id);
  await deleteIds('convSessions', old);
  return old.length;
}

/** Case-insensitive substring search over title, partner, original and translated text. */
export async function searchConv(q: string): Promise<ConvSession[]> {
  const all = await listConvSessions();
  const n = q.trim().toLowerCase();
  if (!n) return all;
  const has = (t?: string) => !!t && t.toLowerCase().includes(n);
  return all.filter((c) => has(c.title) || has(c.partner) || c.items.some((i) => has(i.original) || has(i.translated)));
}

// ---------- カメラ ----------
export async function listCamShots(): Promise<CamShot[]> {
  return (await getAll<CamShot>('camShots')).toSorted(byNewest('at'));
}
export const getCamShot = (id: string) => run<CamShot | undefined>('camShots', 'readonly', (s) => s.get(id));
export const deleteCamShot = (id: string) => run('camShots', 'readwrite', (s) => void s.delete(id));
export const deleteAllCam = () => clearStore('camShots');

/** Saves a shot, then removes the oldest ones beyond the count/size limits. Returns how many were removed. */
export async function saveCamShot(c: CamShot): Promise<number> {
  await run('camShots', 'readwrite', (s) => void s.put(c));
  const all = await listCamShots();
  let bytes = 0;
  const old: string[] = [];
  all.forEach((x, i) => {
    bytes += sizeOf(x);
    // The newest shot (the one just saved) is always kept.
    if (i > 0 && (i >= CAM_MAX_SHOTS || bytes > CAM_MAX_BYTES)) old.push(x.id);
  });
  await deleteIds('camShots', old);
  return old.length;
}

/** Adds the AI explanation to an existing shot. */
export async function attachExplain(id: string, explain: { question: string; text: string }) {
  await run('camShots', 'readwrite', (s) => {
    const g = s.get(id);
    g.onsuccess = () => g.result && s.put({ ...(g.result as CamShot), explain });
  });
}

// ---------- 質問 ----------
export async function listAskThreads(): Promise<AskThread[]> {
  return (await getAll<AskThread>('askThreads')).toSorted(byNewest('updatedAt'));
}
export const getAskThread = (id: string) => run<AskThread | undefined>('askThreads', 'readonly', (s) => s.get(id));
export async function saveAskThread(t: AskThread): Promise<number> {
  await run('askThreads', 'readwrite', (s) => void s.put(t));
  const old = (await listAskThreads()).slice(ASK_MAX_THREADS).map((x) => x.id);
  await deleteIds('askThreads', old);
  return old.length;
}
export const deleteAskThread = (id: string) => run('askThreads', 'readwrite', (s) => void s.delete(id));
export const deleteAllAsk = () => clearStore('askThreads');

// ---------- usage ----------
export type UsageKind = 'conv' | 'cam' | 'ask' | 'memo' | 'timeline' | 'oplog' | 'captions';
export interface KindUsage {
  count: number;
  bytes: number;
}
export interface Usage {
  kinds: Record<UsageKind, KindUsage>;
  /** Whole origin, from navigator.storage.estimate() (includes caches and the app itself). */
  estimate?: { usage: number; quota: number };
  persisted?: boolean;
}

const sum = (recs: object[]): KindUsage => ({ count: recs.length, bytes: recs.reduce((n, r) => n + sizeOf(r), 0) });

export async function usage(): Promise<Usage> {
  const [conv, cam, ask, reports, entries, tl, op] = await Promise.all([
    getAll<object>('convSessions'),
    getAll<object>('camShots'),
    getAll<object>('askThreads'),
    getAll<object>('reports'),
    getAll<object>('entries'),
    timelineUsage().catch(() => ({ fixes: 0, overrides: 0, bytes: 0 })),
    oplogUsage().catch(() => ({ ops: { count: 0, bytes: 0 }, texts: { count: 0, bytes: 0 } })),
  ]);
  const memoBytes = sum(reports).bytes + sum(entries).bytes;
  const est = await navigator.storage?.estimate?.().catch(() => undefined);
  const persisted = await navigator.storage?.persisted?.().catch(() => undefined);
  return {
    kinds: { conv: sum(conv), cam: sum(cam), ask: sum(ask), memo: { count: reports.length, bytes: memoBytes }, timeline: { count: tl.fixes + tl.overrides, bytes: tl.bytes }, oplog: op.ops, captions: op.texts },
    estimate: est ? { usage: est.usage ?? 0, quota: est.quota ?? 0 } : undefined,
    persisted,
  };
}

/** "1.2 MB" style size for the UI. */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(1)} GB`;
}

/** Date and time in Japanese style, e.g. "11/22 10:05". */
export const when = (ms: number) =>
  new Date(ms).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
