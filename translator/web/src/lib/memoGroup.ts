/** Automatic visual grouping of consecutive photo entries in the memo list (Issue #37). Display only: stored entries are never changed. */
export const GROUP_MIN = 3; // a run of fewer photos stays as ordinary cards
export const GROUP_GAP_MS = 30 * 60 * 1000;

export type Seg<T> = { kind: 'single'; item: T; idx: number } | { kind: 'group'; items: T[]; start: number };

export function segments<T extends { kind: string; at: number }>(entries: T[]): Seg<T>[] {
  const out: Seg<T>[] = [];
  let i = 0;
  while (i < entries.length) {
    let j = i;
    if (entries[i].kind === 'photo') {
      while (j + 1 < entries.length && entries[j + 1].kind === 'photo' && Math.abs(entries[j + 1].at - entries[j].at) <= GROUP_GAP_MS) j++;
    }
    if (j - i + 1 >= GROUP_MIN) {
      out.push({ kind: 'group', items: entries.slice(i, j + 1), start: i });
      i = j + 1;
    } else {
      out.push({ kind: 'single', item: entries[i], idx: i });
      i++;
    }
  }
  return out;
}

const key = (reportId: string) => `memoGroupOpen:${reportId}`;
/** Ids of groups (first photo id) the user expanded, remembered per report on this device. */
export function loadOpen(reportId: string): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem(key(reportId)) ?? '[]') as string[]); } catch { return new Set(); }
}
export function saveOpen(reportId: string, s: Set<string>) {
  try { localStorage.setItem(key(reportId), JSON.stringify([...s])); } catch { /* storage unavailable: not remembered */ }
}
