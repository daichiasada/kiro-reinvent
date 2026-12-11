import { assertWritable } from './readonly';
/**
 * On-device storage for memos and photos (IndexedDB). Nothing here leaves the
 * phone unless the user shares or exports a report.
 */
export interface Report {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  /** Last AI-generated report (Markdown). */
  output?: string;
}

export interface Entry {
  id: string;
  reportId: string;
  at: number;
  kind: 'text' | 'photo';
  text?: string;
  photo?: Blob;
  caption?: string;
  /** Issue #25 fix round: the photo as it was before the FIRST crop (kept so a crop can be undone or widened). Never in exports/shares. */
  photoOriginal?: Blob;
  /** Counts how often `photo` was replaced (crop / restore). Lets the backup tell a same-size change from no change. */
  rev?: number;
  /** Issue #37: net clockwise rotation (0/90/180/270) of `photo` relative to `photoOriginal`. Missing = 0. Lets a later crop start from the rotated original. */
  rotation?: number;
  /** Issue #39: EXIF DateTimeOriginal (UTC ms), read from the picked file before re-encoding. `at` is never changed. Absent on old photos. */
  takenAt?: number;
  /** Issue #39: EXIF GPS position. Stays on the device and in the backup: never in shares, AI Markdown or MCP output. */
  takenPos?: { lat: number; lng: number };
  /** Issue #39: fingerprints of the CURRENT `photo` (exact SHA-256 and a 64-bit look-alike hash) for finding duplicates. Added after the save, never changes the photo or `rev`; dropped when the photo changes and made again. Absent on old photos until the backfill. */
  hash?: { sha256: string; dhash: string; v: 1 };
}

const DB_NAME = 'retranslate';
let dbPromise: Promise<IDBDatabase> | undefined;

export const RELOAD_MESSAGE = 'アプリが更新されました。再読み込みしてください';
let staleApp = false;
function announceReload() {
  try { window.dispatchEvent(new CustomEvent('db-reload-needed')); } catch { /* no window */ }
}

function db(): Promise<IDBDatabase> {
  if (staleApp) return Promise.reject(new Error(RELOAD_MESSAGE)); // an upgraded tab took over the DB: nothing here may touch it
  return (dbPromise ??= new Promise((resolve, reject) => {
    assertWritable('db');
    const req = indexedDB.open(DB_NAME, 5);
    // Handles a fresh DB (oldVersion 0) and every older version; each branch only adds stores.
    req.onupgradeneeded = (ev) => {
      const d = req.result;
      if (ev.oldVersion < 1) {
        d.createObjectStore('reports', { keyPath: 'id' });
        d.createObjectStore('entries', { keyPath: 'id' }).createIndex('reportId', 'reportId');
      }
      if (ev.oldVersion < 2) {
        d.createObjectStore('events', { keyPath: 'id' }); // user-added / imported events
        d.createObjectStore('plans', { keyPath: 'eventId' }); // attend / skip / stamp state
      }
      if (ev.oldVersion < 3) {
        d.createObjectStore('prefs', { keyPath: 'key' }); // recommendation preferences (on device only)
      }
      if (ev.oldVersion < 4) {
        // On-device history (see HISTORY_STORAGE.md) and cached AI recommendations.
        d.createObjectStore('convSessions', { keyPath: 'id' }).createIndex('startedAt', 'startedAt');
        d.createObjectStore('camShots', { keyPath: 'id' }).createIndex('at', 'at');
        d.createObjectStore('askThreads', { keyPath: 'id' }).createIndex('updatedAt', 'updatedAt');
        d.createObjectStore('recoAi', { keyPath: 'key' });
      }
      if (ev.oldVersion < 5) {
        // Issue #39: trash for photos removed as duplicates (lib/trash.ts). Only ADDS a store; every other store and row is untouched.
        d.createObjectStore('trash', { keyPath: 'id' });
      }
    };
    req.onsuccess = () => {
      const d = req.result;
      d.onversionchange = () => { d.close(); dbPromise = undefined; staleApp = true; announceReload(); }; // let a newer tab upgrade; this tab must reload
      resolve(d);
    };
    req.onerror = () => { if (req.error?.name === 'VersionError') { staleApp = true; announceReload(); reject(new Error(RELOAD_MESSAGE)); } else reject(req.error); };
    req.onblocked = () => reject(new Error('他のタブが古い版を開いています。閉じてから再読み込みしてください'));
    // Ask the browser not to evict our data under storage pressure.
    void navigator.storage?.persist?.();
  })).catch((e) => {
    dbPromise = undefined; // do not cache a failure; the next call retries
    throw e;
  });
}

export type StoreName = 'reports' | 'entries' | 'events' | 'plans' | 'prefs' | 'convSessions' | 'camShots' | 'askThreads' | 'recoAi' | 'trash';

export function run<T>(store: StoreName, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  return db().then(
    (d) =>
      new Promise<T>((resolve, reject) => {
        const tx = d.transaction(store, mode);
        const req = fn(tx.objectStore(store));
        tx.oncomplete = () => resolve(req ? req.result : (undefined as T));
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error ?? new Error('transaction aborted'));
      }),
  );
}

/** One readwrite/readonly transaction over several stores (used where a move must be all-or-nothing). Resolves when the transaction commits. */
export function runTx(stores: StoreName[], mode: IDBTransactionMode, fn: (tx: IDBTransaction) => void): Promise<void> {
  return db().then(
    (d) =>
      new Promise<void>((resolve, reject) => {
        const tx = d.transaction(stores, mode);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error ?? new Error('transaction aborted'));
        try { fn(tx); } catch (e) { try { tx.abort(); } catch { /* already finished */ } reject(e); }
      }),
  );
}

export const newId = () => crypto.randomUUID();

export async function listReports(): Promise<Report[]> {
  const all = await run<Report[]>('reports', 'readonly', (s) => s.getAll());
  return all.sort((a, b) => b.updatedAt - a.updatedAt);
}

export const getReport = (id: string) => run<Report | undefined>('reports', 'readonly', (s) => s.get(id));
export const saveReport = (r: Report) => run('reports', 'readwrite', (s) => void s.put(r));

export async function deleteReport(id: string) {
  const entries = await listEntries(id);
  await run('entries', 'readwrite', (s) => entries.forEach((e) => s.delete(e.id)));
  await run('reports', 'readwrite', (s) => void s.delete(id));
}

export async function listEntries(reportId: string): Promise<Entry[]> {
  const all = await run<Entry[]>('entries', 'readonly', (s) => s.index('reportId').getAll(reportId));
  return all.sort((a, b) => a.at - b.at);
}

export async function saveEntry(e: Entry) {
  await run('entries', 'readwrite', (s) => void s.put(e));
  const r = await getReport(e.reportId);
  if (r) await saveReport({ ...r, updatedAt: Date.now() });
}

/**
 * Read-modify-write of one entry in a SINGLE readwrite transaction (the entry is re-read inside it), so a concurrent
 * edit or delete is never overwritten with an older copy. `fn` returns the entry to store; if it throws, nothing is
 * written and the error is rethrown. Returns false (and writes nothing) when the entry no longer exists.
 */
export async function updateEntry(id: string, fn: (current: Entry) => Entry): Promise<boolean> {
  let found: Entry | undefined;
  let failure: unknown;
  try {
    await run('entries', 'readwrite', (s) => {
      const g = s.get(id);
      g.onsuccess = () => {
        const cur = g.result as Entry | undefined;
        if (!cur) return;
        try {
          s.put(fn(cur));
          found = cur;
        } catch (err) {
          failure = err;
          s.transaction.abort();
        }
      };
    });
  } catch (err) {
    throw failure ?? err;
  }
  if (!found) return false;
  try {
    const r = await getReport(found.reportId);
    if (r) await saveReport({ ...r, updatedAt: Date.now() });
  } catch { /* the entry itself is saved; only the report's "updated" time is stale */ }
  return true;
}

export const deleteEntry = (id: string) => run('entries', 'readwrite', (s) => void s.delete(id));

// ---- "current report": where the camera tab saves photos ----
const CURRENT_KEY = 'currentReportId';
export const getCurrentReportId = () => localStorage.getItem(CURRENT_KEY);
export const setCurrentReportId = (id: string | null) =>
  id ? localStorage.setItem(CURRENT_KEY, id) : localStorage.removeItem(CURRENT_KEY);

/**
 * 話してメモ (voice dictation) draft, kept outside IndexedDB in localStorage so a back navigation or a reload while
 * recording (or right after, before tapping メモに追加) never loses what was said (GitHub Issue #2). Written on every
 * change rather than only on stop; cleared once the text is committed as an entry, or on an empty draft.
 */
const draftKey = (reportId: string) => `memoDraft:${reportId}`;
export interface MemoDraft { text: string; partial: string; at: number }
export function getMemoDraft(reportId: string): MemoDraft | null {
  try {
    return JSON.parse(localStorage.getItem(draftKey(reportId)) ?? 'null');
  } catch {
    return null; // a corrupt value is treated as "nothing to recover", not a crash
  }
}
export function setMemoDraft(reportId: string, draft: MemoDraft | null) {
  try {
    if (draft && (draft.text || draft.partial)) localStorage.setItem(draftKey(reportId), JSON.stringify(draft));
    else localStorage.removeItem(draftKey(reportId));
  } catch { /* storage unavailable (e.g. private mode quota): the draft just is not recoverable, nothing else breaks */ }
}

export function defaultTitle(d = new Date()) {
  return `re:Invent メモ ${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export async function createReport(title = defaultTitle()): Promise<Report> {
  const now = Date.now();
  const r: Report = { id: newId(), title, createdAt: now, updatedAt: now };
  await saveReport(r);
  setCurrentReportId(r.id);
  return r;
}

/** Returns the current report, creating one if needed (used by the camera tab). */
export async function ensureCurrentReport(): Promise<Report> {
  const id = getCurrentReportId();
  const r = id ? await getReport(id) : undefined;
  return r ?? createReport();
}
