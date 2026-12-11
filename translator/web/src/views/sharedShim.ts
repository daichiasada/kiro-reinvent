import type { SharedTimeline } from '../lib/shareSync/readonlySource';
import type { TimelineData } from '../lib/timeline/load';

/** 共有の投影を、タイムライン画面が読む TimelineData の形にする。端末内の記録 (entries, blobs, 修正) は空。 */
export function makeShim(s: SharedTimeline): TimelineData {
  const summaries = new Map<string, string>();
  for (const [id, v] of s.summaries) summaries.set(id, v.overview);
  const excerpts = new Map<string, string>();
  for (const [id, lines] of s.captionText) if (lines.length > 0) excerpts.set(id, lines.slice(0, 2).map((l) => l.en).join(' '));
  return {
    items: s.items, events: [], fixes: [], overrides: [], gaps: [],
    entries: new Map(), blobs: new Map(), convs: new Map(), summaries, excerpts,
  };
}
