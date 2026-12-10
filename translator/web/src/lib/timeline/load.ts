import { listEntries, listReports, run, type Entry } from '../db';
import { backfillReco, backfillReports, type CachedPlanLike } from '../oplog/backfill';
import { listOps } from '../oplog/log';
import type { OpRecord } from '../oplog/types';
import { listPlans, listUserEvents, loadBundled, type AppEvent } from '../events';
import { listAskThreads, listCamShots, listConvSessions, type CamShot, type ConvSession } from '../history';
import { textMeta } from '../oplog/textMeta';
import { toJpeg, blobToDataUrl } from '../image';
import { buildTimeline } from './build';
import { listFixes, listOverrides } from './locLog';
import { loadTitlesJa } from './sessions';
import { EXPORT_PHOTO_SIDE } from './export';
import { timelineGaps } from './build';
import type { Fix, Override, TimelineItem } from './types';

/** Everything the screen needs: derived items plus the blobs behind photo items. */
export interface TimelineData {
  items: TimelineItem[];
  events: AppEvent[];
  fixes: Fix[];
  overrides: Override[];
  gaps: { start: number; end: number }[];
  entries: Map<string, Entry>;
  /** Blob for an item id (memo photos and camera shots). */
  blobs: Map<string, { full: Blob; thumb: Blob }>;
  /** Conversation sessions by id (already read for the timeline; the detail shows their utterances). */
  convs: Map<string, ConvSession>;
  /** Issue #38: a captions run's saved summary overview (Issue #30), by timeline item id. Only the overview is kept, not the text. */
  summaries: Map<string, string>;
  /** Captions op item id -> the first lines of the saved text (a short excerpt for the card). */
  excerpts: Map<string, string>;
  catalogRetrievedAt?: string;
}

export async function loadTimeline(now = Date.now()): Promise<TimelineData> {
  const [bundled, mine, plans, reports, convSessions, camShots, askThreads, fixes, overrides, titlesJa] = await Promise.all([
    loadBundled(), listUserEvents(), listPlans(), listReports(), listConvSessions(), listCamShots(), listAskThreads(), listFixes(), listOverrides(), loadTitlesJa(),
  ]);
  const entries: Entry[] = (await Promise.all(reports.map((r) => listEntries(r.id)))).flat();
  // The operation log never blocks the timeline: if its database cannot be read the rest still shows.
  const live: OpRecord[] = await listOps(now).catch(() => []);
  const plansCached = await run<CachedPlanLike[]>('recoAi', 'readonly', (s) => s.getAll()).catch(() => [] as CachedPlanLike[]);
  const photoCount = (id: string) => entries.filter((e) => e.reportId === id && e.kind === 'photo').length;
  const ops = [...live, ...backfillReco(plansCached, live), ...backfillReports(reports, live, photoCount)];
  const events = [...bundled.events, ...mine];
  const items = buildTimeline({ now, events, plans, reports, entries, convSessions, camShots, askThreads, fixes, overrides, ops, titlesJa });
  const blobs = new Map<string, { full: Blob; thumb: Blob }>();
  for (const e of entries) if (e.kind === 'photo' && e.photo) blobs.set(`entry:${e.id}`, { full: e.photo, thumb: e.photo });
  for (const c of camShots as CamShot[]) blobs.set(`cam:${c.id}`, { full: c.image, thumb: c.thumb ?? c.image });
  const summaries = new Map<string, string>();
  const excerpts = new Map<string, string>();
  await Promise.all(live.filter((o) => o.kind === 'captions').map(async (o) => {
    const m = await textMeta(o.id, o.updatedAt);
    if (m.overview) summaries.set(`op:${o.id}`, m.overview);
    if (m.excerpt) excerpts.set(`op:${o.id}`, m.excerpt);
  }));
  return { items, events, convs: new Map(convSessions.map((c) => [c.id, c])), summaries, excerpts, entries: new Map(entries.map((e) => [e.id, e])), fixes, overrides, gaps: timelineGaps(fixes), blobs, catalogRetrievedAt: bundled.retrievedAt };
}

/** Photos for the exporters: JPEG data URLs with the long side limited to EXPORT_PHOTO_SIDE. */
export async function exportPhotos(items: TimelineItem[], blobs: TimelineData['blobs']): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const it of items) {
    const b = blobs.get(it.id);
    if (b && !it.hidden) out[it.id] = await blobToDataUrl(await toJpeg(b.full, EXPORT_PHOTO_SIDE, 0.8));
  }
  return out;
}

/** Same as exportPhotos, but for a 共有リンク snapshot: skips `shareHidden` items too (lib/share.ts), independent
 * of the ordinary export's `hidden` check. A item hidden from the device view is also always excluded from a share. */
export async function sharePhotos(items: TimelineItem[], blobs: TimelineData['blobs'], shareHiddenIds: Set<string>): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const it of items) {
    if (it.hidden || shareHiddenIds.has(it.id)) continue;
    const b = blobs.get(it.id);
    if (b) out[it.id] = await blobToDataUrl(await toJpeg(b.full, EXPORT_PHOTO_SIDE, 0.8));
  }
  return out;
}
