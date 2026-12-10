import { venueMatches } from '../events';

/** A photo or memo belongs to a session when taken from this long before the start to this long after the end. */
export const ATTACH_MARGIN_MS = 15 * 60_000;

export interface PickItem { start: number; end: number; placeId?: string; /** Operation items (captions etc.) have a real run; match by overlap. */ span?: boolean }
export interface PickCand { id: string; start: number; end: number; placeId?: string; keynote?: boolean }

/**
 * Chooses the session an unattached item belongs to, or undefined. Candidates: the item's start falls within
 * ATTACH_MARGIN_MS of the session (or, for a run such as captions, the run overlaps it). Ranking: longest overlap,
 * keynote first, shorter session, same venue, nearest start. Operation items are not filtered by venue (stay
 * locations can be coarse); photos and memos still are. Resident sessions must be removed from `cands` by the caller.
 */
export function pickSession(it: PickItem, cands: PickCand[]): string | undefined {
  const itEnd = it.span ? Math.max(it.end, it.start) : it.start;
  const overlap = (s: PickCand) => {
    const ov = Math.min(itEnd, s.end) - Math.max(it.start, s.start);
    if (ov > 0) return ov;
    return it.start >= s.start && it.start <= s.end ? 1 : 0; // a point inside counts as a tiny overlap
  };
  const near = (s: PickCand) => overlap(s) > 0 || (it.start >= s.start - ATTACH_MARGIN_MS && it.start <= s.end + ATTACH_MARGIN_MS);
  const venueOk = (s: PickCand) => it.span || !it.placeId || !s.placeId || venueMatches(s.placeId, it.placeId);
  const list = cands.filter((s) => near(s) && venueOk(s));
  const same = (s: PickCand) => (it.placeId && s.placeId && venueMatches(s.placeId, it.placeId) ? 0 : 1);
  list.sort((a, b) =>
    overlap(b) - overlap(a) || (b.keynote ? 1 : 0) - (a.keynote ? 1 : 0) || (a.end - a.start) - (b.end - b.start) ||
    same(a) - same(b) || Math.abs(a.start - it.start) - Math.abs(b.start - it.start));
  return list[0]?.id;
}
