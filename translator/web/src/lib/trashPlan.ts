/**
 * Pure rules for the duplicate-photo trash (Issue #39 step 8). No browser or IndexedDB code here, so scripts/trash-check.mjs
 * can test them. The IndexedDB side is lib/trash.ts.
 */
export const TRASH_DAYS = 7;
export const TRASH_MS = TRASH_DAYS * 86_400_000;

/** When a row deleted at `deletedAt` may be removed for good. */
export const purgeAtFor = (deletedAt: number) => deletedAt + TRASH_MS;

/**
 * Which of the `selected` entries may move to the trash.
 * - `groups`: the duplicate groups (entry ids) the owner was shown.
 * - `present`: ids that exist in `entries` right now. `deletable`: the subset that still matches what the report described.
 * A group never loses its last copy: if the selected deletable members would leave no present member of that group, the whole
 * group is skipped (`blocked` has its index). Ids that are in no group are never moved. Changed rows (present, not deletable)
 * count as remaining copies and are never moved.
 */
export function planTrash(groups: string[][], present: Set<string>, deletable: Set<string>, selected: Set<string>): { move: string[]; blocked: number[]; changed: string[] } {
  const uniq = groups.map((g) => [...new Set(g)]);
  const inGroup = new Set(uniq.flat());
  const changed = new Set<string>();
  const cand = new Set<string>();
  for (const id of inGroup) {
    if (!selected.has(id) || !present.has(id)) continue;
    if (deletable.has(id)) cand.add(id);
    else changed.add(id);
  }
  // Last-copy rule over ALL groups at once (an id may sit in several): while some group would have no present member left
  // after removing every candidate, drop that group's candidates from the move set. Dropping only shrinks the set, so this ends.
  const blocked = new Set<number>();
  for (let again = true; again;) {
    again = false;
    uniq.forEach((members, gi) => {
      const here = members.filter((id) => present.has(id));
      const doomed = here.filter((id) => cand.has(id));
      if (doomed.length && here.length - doomed.length < 1) {
        blocked.add(gi);
        for (const id of doomed) cand.delete(id);
        again = true;
      }
    });
  }
  const move = [...inGroup].filter((id) => cand.has(id));
  return { move, blocked: [...blocked].sort((x, y) => x - y), changed: [...changed] };
}

export interface Fingerprint { size: number; sha256?: string }
/** Is the local photo still the one the report described? Size must match; when the report carries the SHA-256, so must it (a same-size crop changes it). A local photo without a hash cannot confirm a report that has one. */
export function sameAsReport(report: Fingerprint | undefined, local: Fingerprint | undefined): boolean {
  if (!report || !local || report.size !== local.size) return false;
  return report.sha256 === undefined || report.sha256 === local.sha256;
}

/** Ids whose purge time has passed. A row without a finite purgeAt is never purged. */
export function expiredIds(rows: { id: string; purgeAt?: unknown }[], now: number): string[] {
  return rows.filter((r) => typeof r.purgeAt === 'number' && Number.isFinite(r.purgeAt) && r.purgeAt <= now).map((r) => r.id);
}

// ---- clock safety (the device clock may be wrong) ----
/** Largest step the observed ("virtual") clock takes per app open. A forward clock jump cannot skip the 7 days. */
export const MAX_TICK_MS = 2 * 86_400_000;
export interface ClockState { wall: number; virtual: number }
/** Advances the monotonic observed clock. A clock that went backwards adds nothing; a long gap adds at most MAX_TICK_MS. */
export function tickClock(prev: ClockState | null, now: number): ClockState {
  if (!prev || !Number.isFinite(prev.wall) || !Number.isFinite(prev.virtual)) return { wall: now, virtual: 0 };
  const step = Math.min(Math.max(now - prev.wall, 0), MAX_TICK_MS);
  return { wall: now, virtual: prev.virtual + step };
}

export type PurgeVerdict = 'purge' | 'not-yet' | 'clock' | 'not-backed-up';
export interface PurgeRow { id: string; deletedAt?: unknown; purgeAt?: unknown; deletedV?: unknown }
/**
 * Automatic purge needs ALL of: the wall clock is past purgeAt; the observed clock has advanced 7 days since the delete
 * (clock jumps cannot fake that); the row's blob is in the last successful backup (`backedUp`). A row missing a field is kept.
 * 'clock' = the wall clock says expired but the observed clock does not agree (wrong clock): kept, shown as pending.
 */
export function purgeVerdict(row: PurgeRow, now: number, virtualNow: number, backedUp: boolean): PurgeVerdict {
  const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  if (!num(row.purgeAt) || !num(row.deletedAt) || !num(row.deletedV)) return 'clock';
  if (now < row.purgeAt && virtualNow - row.deletedV < TRASH_MS) return 'not-yet';
  if (now < row.purgeAt || now < row.deletedAt + TRASH_MS || virtualNow - row.deletedV < TRASH_MS) return 'clock';
  return backedUp ? 'purge' : 'not-backed-up';
}
