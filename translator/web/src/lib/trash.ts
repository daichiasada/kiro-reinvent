import { run, runTx, type Entry, type Report } from './db';
import { planTrash, sameAsReport, type Fingerprint, purgeAtFor, purgeVerdict, tickClock, type ClockState, type PurgeVerdict } from './trashPlan';

/**
 * Trash for photos the owner removes as duplicates (Issue #39 step 8). A deleted entry is MOVED, whole, into the IndexedDB
 * store `trash` in one transaction (put into trash + delete from entries: both happen or neither). The trash row is the
 * entry row itself (same id, at, reportId, photo, photoOriginal, caption, takenAt/takenPos, hash, rev, rotation...) plus
 * `deletedAt` and `purgeAt`, so a restore puts back exactly what was removed.
 *
 * Restore: back into the original report (same reportId, so position by `at` is the same). If that report was deleted in
 * the meantime, a report with the SAME id is created again (title RESTORED_TITLE), so the row stays exactly as it was.
 * Purge: rows are removed only by `purgeExpired` (app start, and only when now >= purgeAt) or by the owner's own confirm.
 */
export interface TrashRow extends Entry { deletedAt: number; purgeAt: number; /** Observed-clock time of the delete (see trashPlan tickClock): a wrong device clock cannot fake 7 days of it. */ deletedV?: number }

const CLOCK_KEY = 'trashClock';
const BACKED_KEY = 'trashBackedUp';
const readClock = (): ClockState | null => {
  try { return JSON.parse(localStorage.getItem(CLOCK_KEY) ?? 'null'); } catch { return null; }
};
/** Moves the observed clock forward (called at app open and before a delete). Returns its value. */
export function tickTrashClock(now = Date.now()): number {
  const c = tickClock(readClock(), now);
  try { localStorage.setItem(CLOCK_KEY, JSON.stringify(c)); } catch { /* no storage: purge then never gets a verdict, rows stay */ }
  return c.virtual;
}
/** After a SUCCESSFUL backup: which trash rows (id -> deletedAt) it contained, blobs uploaded and data.json written. */
export function recordTrashBackedUp(rows: { id: string; deletedAt?: unknown }[]) {
  const m: Record<string, number> = {};
  for (const r of rows) if (typeof r.deletedAt === 'number') m[r.id] = r.deletedAt;
  try { localStorage.setItem(BACKED_KEY, JSON.stringify(m)); } catch { /* ignored: rows then count as not backed up */ }
}
const isBackedUp = (r: { id: string; deletedAt: number }) => {
  try { return (JSON.parse(localStorage.getItem(BACKED_KEY) ?? '{}') as Record<string, number>)[r.id] === r.deletedAt; } catch { return false; }
};
/** Why a row would not be purged automatically right now (for the screen). */
export function trashVerdict(row: TrashRow, now = Date.now()): PurgeVerdict {
  const c = readClock();
  return purgeVerdict(row, now, c ? c.virtual : 0, isBackedUp(row));
}
export const HOLD_REASON: Record<PurgeVerdict, string> = {
  purge: '',
  'not-yet': '',
  clock: '端末の時計が正しくない可能性があるため、自動では消しません',
  'not-backed-up': 'クラウドのバックアップにまだ入っていないため、自動では消しません。「今すぐバックアップ」を押してください',
};
export const RESTORED_TITLE = 'ごみ箱から戻した写真';

export interface MoveResult { moved: string[]; blockedGroups: number; changed: string[] }

/**
 * Moves the selected entries of the duplicate groups to the trash. Re-checks everything INSIDE the transaction, against the
 * rows as they are now: a group's last present copy is never moved, and a photo whose size is not the one the report
 * described (`expect`: size and, when the report has it, SHA-256) is left alone (changed since the report).
 */
export async function moveToTrash(groups: string[][], selected: string[], expect: Record<string, Fingerprint>, now = Date.now()): Promise<MoveResult> {
  const ids = [...new Set(groups.flat())];
  const out: MoveResult = { moved: [], blockedGroups: 0, changed: [] };
  await runTx(['entries', 'trash'], 'readwrite', (tx) => {
    const entries = tx.objectStore('entries');
    const trash = tx.objectStore('trash');
    const found = new Map<string, Entry>();
    const deletedV = tickTrashClock(now);
    let left = ids.length;
    const decide = () => {
      const present = new Set(found.keys());
      const deletable = new Set([...found].filter(([id, e]) => e.kind === 'photo' && !!e.photo && sameAsReport(expect[id], { size: e.photo.size, sha256: e.hash?.sha256 })).map(([id]) => id));
      const plan = planTrash(groups, present, deletable, new Set(selected));
      out.blockedGroups = plan.blocked.length;
      out.changed = plan.changed;
      for (const id of plan.move) {
        const e = found.get(id)!;
        const row: TrashRow = { ...e, deletedAt: now, purgeAt: purgeAtFor(now), deletedV };
        trash.put(row);
        entries.delete(id);
        out.moved.push(id);
      }
    };
    if (!left) return;
    for (const id of ids) {
      const g = entries.get(id);
      g.onsuccess = () => {
        if (g.result) found.set(id, g.result as Entry);
        if (--left === 0) decide();
      };
    }
  });
  return out;
}

export async function listTrash(): Promise<TrashRow[]> {
  const all = await run<TrashRow[]>('trash', 'readonly', (s) => s.getAll());
  return all.sort((a, b) => b.deletedAt - a.deletedAt || a.at - b.at);
}

export type RestoreOutcome = 'restored' | 'exists' | 'missing';

/** Puts a trashed entry back exactly as it was (see the file comment for a deleted report). Never overwrites an entry with the same id. */
export async function restoreFromTrash(id: string, now = Date.now()): Promise<RestoreOutcome> {
  let outcome: RestoreOutcome = 'missing';
  await runTx(['trash', 'entries', 'reports'], 'readwrite', (tx) => {
    const trash = tx.objectStore('trash');
    const entries = tx.objectStore('entries');
    const reports = tx.objectStore('reports');
    const g = trash.get(id);
    g.onsuccess = () => {
      const row = g.result as TrashRow | undefined;
      if (!row) return;
      const cur = entries.get(id);
      cur.onsuccess = () => {
        if (cur.result) { outcome = 'exists'; return; } // keep it in the trash: nothing is overwritten or lost
        const { deletedAt: _d, purgeAt: _p, deletedV: _v, ...entry } = row;
        const rep = reports.get(entry.reportId);
        rep.onsuccess = () => {
          if (!rep.result) {
            const r: Report = { id: entry.reportId, title: RESTORED_TITLE, createdAt: entry.at, updatedAt: now };
            reports.put(r);
          }
          entries.put(entry as Entry);
          trash.delete(id);
          outcome = 'restored';
        };
      };
    };
  });
  return outcome;
}

/** The owner's own "今すぐ完全に削除". */
export const purgeTrashRow = (id: string) => run('trash', 'readwrite', (s) => void s.delete(id));

/**
 * Automatic purge, called when the app opens; never throws. A row goes only if the wall clock AND the observed clock say 7 days
 * passed AND its blob is in the last successful backup (see purgeVerdict). Others stay; `held` counts those that look expired.
 */
export async function purgeExpired(now = Date.now()): Promise<{ purged: number; held: number }> {
  try {
    const virtualNow = tickTrashClock(now);
    let purged = 0;
    let held = 0;
    await run('trash', 'readwrite', (s) => {
      const g = s.getAll();
      g.onsuccess = () => {
        for (const r of g.result as TrashRow[]) {
          const v = purgeVerdict(r, now, virtualNow, isBackedUp(r));
          if (v === 'purge') { s.delete(r.id); purged++; } else if (v !== 'not-yet') held++;
        }
      };
    });
    return { purged, held };
  } catch {
    return { purged: 0, held: 0 };
  }
}
