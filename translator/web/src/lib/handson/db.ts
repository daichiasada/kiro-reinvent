import { assertWritable } from '../readonly';
/**
 * On-device storage for the ハンズオン tab. Lives in its own IndexedDB (`retranslate-handson`) so the
 * shared `retranslate` database (also opened by the /voice/ bundle) never needs a version bump.
 * Same pattern as lib/timeline/locLog.ts. See HANDSON_DESIGN.md.
 */
export interface Lab {
  id: string;
  title: string;
  startedAt: number;
  endedAt?: number;
  /** Id of an event (イベント tab) this lab belongs to; read-only link. */
  sessionItemId?: string;
  note?: string;
  updatedAt: number;
}

export interface Shot {
  id: string;
  labId: string;
  at: number;
  image: Blob;
  thumb: Blob;
  ocrText: string;
  note?: string;
  source: 'pc' | 'phone';
  stepNo?: number;
  /** Last Navigator answer for this shot (kind of question, masked question, grounded answer). Never written into `note` automatically. */
  navigator?: {
    kind: 'next' | 'error';
    question: string;
    answer: string;
    sources: Array<{ n: number; url: string; title: string }>;
    grounded: boolean;
    at: number;
  };
}

const DB_NAME = 'retranslate-handson';
const DB_VERSION = 1;

let dbPromise: Promise<IDBDatabase> | undefined;
function db(): Promise<IDBDatabase> {
  return (dbPromise ??= new Promise<IDBDatabase>((resolve, reject) => {
    assertWritable('handson/db');
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      // Create only what is missing, so a later version bump can never hit ConstraintError.
      const d = req.result;
      if (!d.objectStoreNames.contains('labs')) d.createObjectStore('labs', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('shots')) d.createObjectStore('shots', { keyPath: 'id' }).createIndex('labId', 'labId');
    };
    req.onsuccess = () => {
      const d = req.result;
      d.onversionchange = () => { d.close(); dbPromise = undefined; };
      resolve(d);
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('他のタブが古い版を開いています。閉じてから再読み込みしてください'));
  })).catch((e) => {
    dbPromise = undefined;
    throw e;
  });
}

type Store = 'labs' | 'shots';
function run<T>(store: Store, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  return db().then((d) => new Promise<T>((resolve, reject) => {
    const tx = d.transaction(store, mode);
    const req = fn(tx.objectStore(store));
    tx.oncomplete = () => resolve(req ? req.result : (undefined as T));
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('transaction aborted'));
  }));
}

export const newLabId = () => crypto.randomUUID();

export async function listLabs(): Promise<Lab[]> {
  return (await run<Lab[]>('labs', 'readonly', (s) => s.getAll())).sort((a, b) => b.startedAt - a.startedAt);
}
export const getLab = (id: string) => run<Lab | undefined>('labs', 'readonly', (s) => s.get(id));
export const saveLab = (l: Lab) => run('labs', 'readwrite', (s) => void s.put({ ...l, updatedAt: Date.now() }));

export async function listShots(labId: string): Promise<Shot[]> {
  const all = await run<Shot[]>('shots', 'readonly', (s) => s.index('labId').getAll(labId));
  return all.sort((a, b) => a.at - b.at);
}
export const saveShot = (s: Shot) => run('shots', 'readwrite', (st) => void st.put(s));
export const deleteShot = (id: string) => run('shots', 'readwrite', (s) => void s.delete(id));

/** Updates fields of a stored shot in one transaction (read, merge, write), so slow OCR never overwrites a newer edit. */
export function patchShot(id: string, patch: Partial<Pick<Shot, 'ocrText' | 'note' | 'stepNo' | 'navigator'>>): Promise<void> {
  return db().then((d) => new Promise<void>((resolve, reject) => {
    const tx = d.transaction('shots', 'readwrite');
    const st = tx.objectStore('shots');
    const g = st.get(id);
    g.onsuccess = () => { if (g.result) st.put({ ...g.result, ...patch }); };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('transaction aborted'));
  }));
}

/** Appends text to a shot's note inside one transaction, so a note typed meanwhile is never overwritten. */
export function appendShotNote(id: string, text: string): Promise<void> {
  return db().then((d) => new Promise<void>((resolve, reject) => {
    const tx = d.transaction('shots', 'readwrite');
    const st = tx.objectStore('shots');
    const g = st.get(id);
    g.onsuccess = () => {
      if (!g.result) return;
      const cur = (g.result.note as string | undefined) ?? '';
      st.put({ ...g.result, note: cur ? `${cur}\n${text}` : text });
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('transaction aborted'));
  }));
}

/** Deletes a lab and all of its shots. */
export async function deleteLab(id: string): Promise<void> {
  const shots = await listShots(id);
  const d = await db();
  await new Promise<void>((resolve, reject) => {
    const tx = d.transaction(['labs', 'shots'], 'readwrite');
    for (const s of shots) tx.objectStore('shots').delete(s.id);
    tx.objectStore('labs').delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('transaction aborted'));
  });
}

/** Adds a shot only when its id is not stored yet (never overwrites). Returns whether it was added. */
export function addShotIfMissing(s: Shot): Promise<boolean> {
  return db().then((d) => new Promise<boolean>((resolve, reject) => {
    const tx = d.transaction('shots', 'readwrite');
    let added = false;
    const req = tx.objectStore('shots').add(s);
    req.onsuccess = () => { added = true; };
    req.onerror = (e) => { if (req.error?.name === 'ConstraintError') e.preventDefault(); };
    tx.oncomplete = () => resolve(added);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('transaction aborted'));
  }));
}

/** Every lab and every shot (for the cloud backup). */
export async function dumpHandson(): Promise<{ labs: Lab[]; shots: Shot[] }> {
  const labs = await run<Lab[]>('labs', 'readonly', (s) => s.getAll());
  const shots = await run<Shot[]>('shots', 'readonly', (s) => s.getAll());
  return { labs, shots };
}

/** Ids already stored (for the cloud restore, so blobs are downloaded only for missing shots). */
export async function handsonIds(): Promise<{ labs: Set<string>; shots: Set<string> }> {
  const labs = await run<IDBValidKey[]>('labs', 'readonly', (s) => s.getAllKeys());
  const shots = await run<IDBValidKey[]>('shots', 'readonly', (s) => s.getAllKeys());
  return { labs: new Set(labs as string[]), shots: new Set(shots as string[]) };
}

/** Adds a lab only when its id is not stored yet (never overwrites, keeps updatedAt). Returns whether it was added. */
export function addLabIfMissing(l: Lab): Promise<boolean> {
  return db().then((d) => new Promise<boolean>((resolve, reject) => {
    const tx = d.transaction('labs', 'readwrite');
    let added = false;
    const req = tx.objectStore('labs').add(l);
    req.onsuccess = () => { added = true; };
    req.onerror = (e) => { if (req.error?.name === 'ConstraintError') e.preventDefault(); };
    tx.oncomplete = () => resolve(added);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('transaction aborted'));
  }));
}
