/**
 * Issue #39: keeps the `hash` field of photo entries (see photoHash.ts) in step with the stored photo.
 * The hash is only ever added or replaced. The photo bytes, `rev` and the report's updatedAt are never touched, so the
 * cloud backup (which re-uploads a photo only when `<size>:<rev>` changes) uploads only data.json afterwards.
 */
import { run, type Entry } from './db';
import { hasHash, hashPhoto, needsHash, type PhotoHash } from './photoHash';

/** Writes `hash` in ONE readwrite transaction, only if the entry still has the photo (same rev and size) the hash was made from. */
async function patchHash(id: string, rev: number, size: number, hash: PhotoHash): Promise<boolean> {
  let wrote = false;
  await run('entries', 'readwrite', (s) => {
    const g = s.get(id);
    g.onsuccess = () => {
      const cur = g.result as Entry | undefined;
      if (!cur || cur.kind !== 'photo' || !cur.photo || (cur.rev ?? 0) !== rev || cur.photo.size !== size) return;
      s.put({ ...cur, hash });
      wrote = true;
    };
  });
  return wrote;
}

/** Hashes the current photo of one entry and stores it (replacing an older hash). False when nothing was written. */
export async function hashEntry(id: string): Promise<boolean> {
  const e = await run<Entry | undefined>('entries', 'readonly', (s) => s.get(id));
  if (!e || e.kind !== 'photo' || !e.photo) return false;
  return patchHash(id, e.rev ?? 0, e.photo.size, await hashPhoto(e.photo));
}

// One at a time: a burst of imports must not decode many full photos at once.
let chain: Promise<unknown> = Promise.resolve();
/** After an import or a photo change: hash in the background. Never throws; a failure just leaves the photo unhashed (the backfill finds it). */
export function hashEntryLater(id: string): Promise<boolean> {
  const p = chain.then(() => hashEntry(id)).catch(() => false);
  chain = p;
  return p;
}

/** Ids of every photo entry without a usable hash, across all reports. Reads row by row so photos are not all held at once. */
export function unhashedIds(): Promise<string[]> {
  return run<string[]>('entries', 'readonly', (s) => {
    const ids: string[] = [];
    const req = s.openCursor();
    const done = { result: ids } as IDBRequest<string[]>;
    req.onsuccess = () => {
      const c = req.result;
      if (!c) return;
      ids.push(...needsHash([c.value as Entry]));
      c.continue();
    };
    return done;
  });
}

export interface BackfillResult { done: number; failed: number; remaining: number; cancelled: boolean }

/** 写真の照合データを作る: sequential, at most `limit` photos per call, stops between photos when `signal` aborts. */
export async function backfillHashes(
  ids: string[],
  opts: { limit?: number; signal?: AbortSignal; onProgress?: (done: number, total: number) => void } = {},
): Promise<BackfillResult> {
  const batch = ids.slice(0, opts.limit ?? ids.length);
  let done = 0, failed = 0, cancelled = false;
  for (const id of batch) {
    if (opts.signal?.aborted) { cancelled = true; break; }
    try {
      const e = await run<Entry | undefined>('entries', 'readonly', (s) => s.get(id));
      if (e && !hasHash(e.hash)) await hashEntry(id);
      done++;
    } catch { failed++; }
    opts.onProgress?.(done + failed, batch.length);
  }
  return { done, failed, remaining: ids.length - done - failed, cancelled };
}
