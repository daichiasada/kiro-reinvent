/** Pure helpers for the memo list (Issue #37): where a memo inserted after an entry goes, and when the list scrolls. */

/** Timestamp for a text entry inserted right after `prevAt`; `nextAt` is the following entry, if any. Midpoint, or prev+1ms when there is no room. */
export function insertAt(prevAt: number, nextAt?: number): number {
  if (nextAt === undefined) return prevAt + 1;
  const mid = Math.floor((prevAt + nextAt) / 2);
  return mid > prevAt ? mid : prevAt + 1;
}

/** Scroll to the bottom only when an entry was appended at the end (not on delete, edit, or insert in the middle). */
export function shouldScrollToEnd(prevLastId: string | undefined, prevCount: number, lastId: string | undefined, count: number): boolean {
  return !!lastId && count > prevCount && lastId !== prevLastId;
}
