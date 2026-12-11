import { MAX_OPS, MAX_TEXT_BYTES, type CaptionSummary, type CaptionText, type OpRecord } from './types';
import { putMissingIn } from '../idbUtil';
import { dropTextMeta } from './textMeta';
import { assertWritable } from '../readonly';

/**
 * Own IndexedDB for the operation log. Not a store in the shared `retranslate` (v4): the main app and the /voice/
 * bundle are cached separately and can run different builds, so a version bump there could make one bundle fail
 * to open the database. A new database cannot break either. A later version of this one may add stores only
 * (create what is missing), as locLog.ts does.
 */
const DB_NAME = 'retranslate-oplog';
const DB_VERSION = 1;

let dbPromise: Promise<IDBDatabase> | undefined;
function db(): Promise<IDBDatabase> {
  return (dbPromise ??= new Promise<IDBDatabase>((resolve, reject) => {
    assertWritable('oplog/db');
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains('ops')) d.createObjectStore('ops', { keyPath: 'id' }).createIndex('at', 'at');
      if (!d.objectStoreNames.contains('texts')) d.createObjectStore('texts', { keyPath: 'id' });
    };
    req.onsuccess = () => {
      const d = req.result;
      // Another tab (main app or re:Voice) opens a newer version: let go so it is not blocked.
      d.onversionchange = () => { d.close(); dbPromise = undefined; };
      d.onclose = () => { dbPromise = undefined; };
      resolve(d);
    };
    req.onerror = () => reject(req.error);
    // An older tab keeps a previous version open: give up for now, the next call retries.
    req.onblocked = () => reject(new Error('oplog database blocked'));
  })).catch((e) => {
    dbPromise = undefined;
    throw e;
  });
}

type Store = 'ops' | 'texts';
function run<T>(store: Store, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  return db().then((d) => new Promise<T>((resolve, reject) => {
    const tx = d.transaction(store, mode);
    const req = fn(tx.objectStore(store));
    tx.oncomplete = () => resolve(req ? req.result : (undefined as T));
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('transaction aborted'));
  }));
}

export const putOp = (r: OpRecord) => run('ops', 'readwrite', (s) => void s.put(r));
export const listOpRecords = () => run<OpRecord[]>('ops', 'readonly', (s) => s.getAll());
export const getText = (id: string) => run<CaptionText | undefined>('texts', 'readonly', (s) => s.get(id));
/** Saves the text. In the same transaction, a summary already stored for this id is kept (the 30 s save must not erase it). */
export const putText = (t: CaptionText) => run('texts', 'readwrite', (s) => {
  const g = s.get(t.id);
  g.onsuccess = () => {
    const old = g.result as CaptionText | undefined;
    s.put(old?.summary && !t.summary ? { ...t, summary: old.summary } : t);
  };
}).finally(() => dropTextMeta([t.id]));
/** Issue #30: adds or replaces the summary of one run (creates the text row, with no lines yet, when the run has none). */
export const putSummary = (id: string, at: number, summary: CaptionSummary) => run('texts', 'readwrite', (s) => {
  const g = s.get(id);
  g.onsuccess = () => {
    const old = g.result as CaptionText | undefined;
    s.put({ id, at: old?.at ?? at, lines: old?.lines ?? [], bytes: old?.bytes ?? 0, summary });
  };
}).finally(() => dropTextMeta([id]));

/** Deletes records and their caption text. */
export async function deleteOpIds(ids: string[]) {
  if (!ids.length) return;
  await run('ops', 'readwrite', (s) => ids.forEach((id) => s.delete(id)));
  await run('texts', 'readwrite', (s) => ids.forEach((id) => s.delete(id)));
  dropTextMeta(ids);
}

export async function deleteAllOps() {
  await run('ops', 'readwrite', (s) => void s.clear());
  await run('texts', 'readwrite', (s) => void s.clear());
  dropTextMeta();
}
export const deleteAllTexts = () => run('texts', 'readwrite', (s) => void s.clear()).finally(() => dropTextMeta());

/** Keeps the newest MAX_OPS records and MAX_TEXT_BYTES of caption text. Oldest go first. */
export async function prune() {
  const n = await run<number>('ops', 'readonly', (s) => s.count());
  if (n > MAX_OPS) {
    const drop: string[] = [];
    await run('ops', 'readonly', (s) => {
      const c = s.index('at').openCursor();
      c.onsuccess = () => {
        const cur = c.result;
        if (cur && drop.length < n - MAX_OPS) { drop.push((cur.value as OpRecord).id); cur.continue(); }
      };
    });
    await deleteOpIds(drop);
  }
  const texts = await run<CaptionText[]>('texts', 'readonly', (s) => s.getAll());
  let total = texts.reduce((a, t) => a + t.bytes, 0);
  if (total <= MAX_TEXT_BYTES) return;
  const old: string[] = [];
  for (const t of texts.sort((a, b) => a.at - b.at)) {
    if (total <= MAX_TEXT_BYTES) break;
    total -= t.bytes;
    old.push(t.id);
  }
  await run('texts', 'readwrite', (s) => old.forEach((id) => s.delete(id)));
  dropTextMeta(old);
}

export interface OplogUsage {
  ops: { count: number; bytes: number };
  texts: { count: number; bytes: number };
}
export async function oplogUsage(): Promise<OplogUsage> {
  const [ops, texts] = await Promise.all([listOpRecords(), run<CaptionText[]>('texts', 'readonly', (s) => s.getAll())]);
  return {
    ops: { count: ops.length, bytes: new Blob([JSON.stringify(ops)]).size },
    texts: { count: texts.length, bytes: texts.reduce((a, t) => a + t.bytes, 0) },
  };
}

// ---- backup / restore (see lib/backup.ts) ----
export const dumpOplogDb = async () => ({
  ops: await listOpRecords(),
  texts: await run<CaptionText[]>('texts', 'readonly', (s) => s.getAll()),
});
/** Adds rows that are missing on this device; never overwrites. Returns how many were added. */
export async function restoreOplogDb(d: { ops?: OpRecord[]; texts?: CaptionText[] }): Promise<number> {
  let added = 0;
  for (const [store, rows] of [['ops', d.ops], ['texts', d.texts]] as const) {
    if (!rows?.length) continue;
    let c: { added: number } = { added: 0 };
    await run(store, 'readwrite', (s) => void (c = putMissingIn(s, rows, 'id')));
    added += c.added;
  }
  dropTextMeta();
  return added;
}
