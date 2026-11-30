import { STALE_MS, type OpRecord } from './types';

/** Voice commands closer than this to the previous command form one timeline item. */
export const VOICE_GROUP_MS = 5 * 60_000;

/** Pure: voice records grouped by gaps of at most VOICE_GROUP_MS between consecutive commands. */
export function groupVoice(recs: OpRecord[]): OpRecord[][] {
  const sorted = recs.filter((r) => r.kind === 'voice').sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
  const out: OpRecord[][] = [];
  for (const r of sorted) {
    const g = out[out.length - 1];
    if (g && r.at - g[g.length - 1].at <= VOICE_GROUP_MS) g.push(r);
    else out.push([r]);
  }
  return out;
}

/**
 * Pure: closes sessions that were never finished (tab killed, phone locked) at their last save.
 * `active` holds ids of sessions this tab is still running; those are left alone.
 */
export function closeUnfinished(recs: OpRecord[], now: number, active: ReadonlySet<string> = new Set()): OpRecord[] {
  return recs.map((r) => {
    if (r.done || active.has(r.id) || now - r.updatedAt < STALE_MS) return r;
    return { ...r, done: true, recovered: true, end: Math.max(r.at, r.updatedAt) };
  });
}

/** Whole minutes for labels, at least 1. */
export const minutesOf = (ms: number) => Math.max(1, Math.round(ms / 60_000));
