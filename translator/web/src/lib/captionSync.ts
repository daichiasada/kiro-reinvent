// Issue #38 item 6: pure time-sync helpers between the photos and the subtitle lines of one captions run.
// Lines are in time order (`at` = when the line was fixed). Photos are in time order (`at` = when the shutter was pressed).

/**
 * Index of the line a photo taken at `ts` belongs next to: the last line fixed at or before `ts` (what was on screen at the shutter).
 * Before the first line it is 0, after the last it is the last index. -1 for no lines. Equal times pick the last of them.
 */
export function lineIndexAt(lines: readonly { at: number }[], ts: number): number {
  if (lines.length === 0) return -1;
  let lo = 0;
  let hi = lines.length - 1;
  if (ts < lines[0].at) return 0;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lines[mid].at <= ts) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Index of the photo nearest in time to `ts` (a tie goes to the earlier photo). -1 for no photos. */
export function photoIndexAt(photos: readonly { at: number }[], ts: number): number {
  if (photos.length === 0) return -1;
  let best = 0;
  for (let i = 1; i < photos.length; i++) if (Math.abs(photos[i].at - ts) < Math.abs(photos[best].at - ts)) best = i;
  return best;
}

/** The lines to highlight for a photo at `ts`: the matched line and `around` lines on each side, clamped. null for no lines. */
export function nearbyRange(lines: readonly { at: number }[], ts: number, around = 2): { from: number; to: number } | null {
  const i = lineIndexAt(lines, ts);
  if (i < 0) return null;
  return { from: Math.max(0, i - around), to: Math.min(lines.length - 1, i + around) };
}
