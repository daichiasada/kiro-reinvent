import { type AppEvent, endMs, startMs } from '../events';
import { ATTACH_MARGIN_MS, pickSession } from './pick';
import { isResident } from './sessions';
import { dayKey } from './time';

/** Issue #38 item 5b: the session a captions run belongs to. Pure; the owner's choice (Override.linkEvent) wins over a guess. */
export interface RunSpan { start: number; end: number }
export interface ResolvedLink {
  event?: AppEvent;
  /** True when the event is only the app's guess (nothing chosen by the owner). */
  guess: boolean;
}

/** Events a run can be linked to: catalog and own events, never the resident (all-day) listings. */
const linkable = (events: AppEvent[]) => events.filter((e) => !isResident(e));

/** The automatic guess: best overlap with the run, keynote first (same ranking as buildTimeline). `hiddenIds` are event ids the owner hid. */
export function guessEvent(run: RunSpan, events: AppEvent[], hiddenIds?: ReadonlySet<string>): AppEvent | undefined {
  const cands = linkable(events).filter((e) => !hiddenIds?.has(e.id));
  const id = pickSession({ start: run.start, end: run.end, span: true }, cands.map((e) => ({ id: e.id, start: startMs(e), end: endMs(e), keynote: e.type === 'keynote' })));
  return cands.find((e) => e.id === id);
}

/**
 * linkEvent: an event id = the owner's choice. null = the owner chose "no session". undefined, or an id that is no
 * longer in the catalog = no choice, fall back to the guess.
 */
export function resolveLink(run: RunSpan, linkEvent: string | null | undefined, events: AppEvent[], hiddenIds?: ReadonlySet<string>): ResolvedLink {
  if (linkEvent === null) return { guess: false };
  if (typeof linkEvent === 'string') {
    const e = events.find((x) => x.id === linkEvent);
    if (e) return { event: e, guess: false };
  }
  const g = guessEvent(run, events, hiddenIds);
  return g ? { event: g, guess: true } : { guess: true };
}

const norm = (s: string) => s.toLowerCase().normalize('NFKC');

/**
 * Candidates for 「セッションを選ぶ」. Without a query: sessions overlapping or within 15 minutes of the run first
 * (best overlap, keynote first), then the rest of that day by distance. With a query: that day's sessions whose title,
 * Japanese title or code contain it, nearest first.
 */
export function suggestEvents(run: RunSpan, events: AppEvent[], query = '', titlesJa?: Record<string, string>, limit = 8): AppEvent[] {
  const day = dayKey(run.start);
  const end = Math.max(run.end, run.start);
  const cands = linkable(events).filter((e) => dayKey(startMs(e)) === day);
  const ov = (e: AppEvent) => Math.min(end, endMs(e)) - Math.max(run.start, startMs(e));
  const near = (e: AppEvent) => ov(e) > 0 || (run.start >= startMs(e) - ATTACH_MARGIN_MS && run.start <= endMs(e) + ATTACH_MARGIN_MS);
  const dist = (e: AppEvent) => Math.abs(startMs(e) - run.start);
  const q = norm(query.trim());
  const pool = q ? cands.filter((e) => norm([e.title, e.titleJa ?? titlesJa?.[e.id] ?? '', e.code ?? ''].join(' ')).includes(q)) : cands;
  const rank = (a: AppEvent, b: AppEvent) =>
    (near(b) ? 1 : 0) - (near(a) ? 1 : 0) || Math.max(0, ov(b)) - Math.max(0, ov(a)) || (b.type === 'keynote' ? 1 : 0) - (a.type === 'keynote' ? 1 : 0) || dist(a) - dist(b) || (a.id < b.id ? -1 : 1);
  return pool.toSorted(q ? (a, b) => dist(a) - dist(b) || (a.id < b.id ? -1 : 1) : rank).slice(0, limit);
}
