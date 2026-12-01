import { dayKey } from './time';
import type { TimelineItem } from './types';

/** Unattached photos taken within this gap of the previous one, at the same place, form one burst. */
export const BURST_GAP_MS = 10 * 60_000;

/** A burst never spans more than this from its first photo, so a steady stream is split into several groups. */
export const BURST_MAX_SPAN_MS = 60 * 60_000;

export interface PhotoGroup {
  /** `session:<id>` or `burst:<first photo id>`. */
  key: string;
  /** Photos and camera shots, in time order (at least 2). */
  members: TimelineItem[];
  /** The photo with `cover` set, else the first by time. */
  cover: TimelineItem;
}

const isPhoto = (i: TimelineItem) => (i.kind === 'photo' || i.kind === 'cam') && !i.hidden;
const pick = (members: TimelineItem[]) => members.find((m) => m.cover) ?? members[0];
const make = (key: string, members: TimelineItem[]): PhotoGroup => ({ key, members, cover: pick(members) });

/**
 * Photo groups of a timeline: (a) the photos attached to one session, (b) bursts of unattached photos at the same
 * place (or all without a place), each within BURST_GAP_MS of the previous one, spanning at most BURST_MAX_SPAN_MS and one Las Vegas day. Groups need at least 2 photos.
 * Hidden photos are not members. Pure: the cover comes from `item.cover`, which build.ts takes from Override.cover.
 */
export function photoGroups(items: TimelineItem[]): PhotoGroup[] {
  const byId = new Map(items.map((i) => [i.id, i]));
  const out: PhotoGroup[] = [];
  for (const s of items) {
    if (s.kind !== 'session') continue;
    const m = s.attachments.map((a) => byId.get(a)).filter((x): x is TimelineItem => !!x && isPhoto(x)).sort((a, b) => a.start - b.start);
    if (m.length >= 2) out.push(make(`session:${s.id}`, m));
  }
  const loose = items.filter((i) => isPhoto(i) && !(i.sessionId && byId.has(i.sessionId))).sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : 1));
  let run: TimelineItem[] = [];
  const flush = () => { if (run.length >= 2) out.push(make(`burst:${run[0].id}`, run)); run = []; };
  for (const it of loose) {
    const prev = run[run.length - 1];
    if (prev && (it.start - prev.start > BURST_GAP_MS || it.placeId !== prev.placeId
      || it.start - run[0].start > BURST_MAX_SPAN_MS || dayKey(it.start) !== dayKey(prev.start))) flush();
    run.push(it);
  }
  flush();
  return out;
}

/** photo id to its group, for every member. */
export function groupIndex(groups: PhotoGroup[]): Map<string, PhotoGroup> {
  const m = new Map<string, PhotoGroup>();
  for (const g of groups) for (const x of g.members) m.set(x.id, g);
  return m;
}
