import type { CamShot, AskThread, ConvSession } from '../history';
import type { Entry, Report } from '../db';
import { type AppEvent, type Plan, endMs, startMs, venueMatches } from '../events';
import { placeById } from '../venues';
import { deriveStays } from './stays';
import { summarize, isResident } from './sessions';
import type { OpRecord } from '../oplog/types';
import { opItems, translateConvIds } from './opItems';
import { isOpKind, type Fix, type Override, type TimelineItem, type TimelineRef } from './types';

/**
 * Derives timeline items at read time from what the device already stores, so the
 * timeline never duplicates memos or photos and never goes stale. Pure: no IndexedDB access.
 */
export interface BuildInput {
  now: number;
  events: AppEvent[];
  plans: Plan[];
  reports?: Report[];
  entries: Entry[];
  convSessions: ConvSession[];
  camShots: Pick<CamShot, 'id' | 'at' | 'venue' | 'explain'>[];
  askThreads: AskThread[];
  fixes: Fix[];
  overrides: Override[];
  /** Operation log records (live and backfilled). */
  ops?: OpRecord[];
  titlesJa?: Record<string, string>;
}

/** A photo or memo belongs to a session when taken from this long before the start to this long after the end. */
export const ATTACH_MARGIN_MS = 15 * 60_000;
const PHOTO_SPAN_MS = 60_000;
/** A fix this close in time tells where an item happened. */
const FIX_NEAR_MS = 15 * 60_000;
const INFER_JOIN_MS = 30 * 60_000;

const placeName = (id?: string) => placeById(id)?.name;

function placeAtTime(ts: number, fixes: Fix[]): string | undefined {
  let best: Fix | undefined;
  for (const f of fixes) if (f.placeId && Math.abs(f.ts - ts) <= FIX_NEAR_MS && (!best || Math.abs(f.ts - ts) < Math.abs(best.ts - ts))) best = f;
  return best?.placeId;
}

/** Looks up a venue id from a printed name such as the camera's `venue` field. */
function placeIdByName(name?: string): string | undefined {
  if (!name) return undefined;
  for (const id of ['venetian', 'caesars-forum', 'caesars-palace', 'wynn', 'encore', 'mgm', 'luxor', 'excalibur', 'harrahs']) {
    if (placeById(id)?.name === name || placeById(id)?.short === name) return id;
  }
  return undefined;
}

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

export function buildTimeline(inp: BuildInput): TimelineItem[] {
  const ov = new Map(inp.overrides.map((o) => [o.id, o]));
  const plans = new Map(inp.plans.map((p) => [p.eventId, p]));
  const { stays, moves } = deriveStays(inp.fixes);
  const items: TimelineItem[] = [];

  // ---- stays and moves ----
  const stayItems: TimelineItem[] = stays.map((s) => ({
    id: `stay:${s.start}`, kind: 'stay', start: s.start, end: s.end, placeId: s.placeId, placeName: placeName(s.placeId),
    status: 'confirmed', title: placeName(s.placeId) ?? '会場外', refs: [{ type: 'fix', id: String(s.start) }], attachments: [], evidence: ['location'],
  }));
  const moveItems: TimelineItem[] = moves.map((m) => ({
    id: `move:${m.start}`, kind: 'move', start: m.start, end: m.end, placeId: m.toPlaceId, placeName: placeName(m.toPlaceId),
    status: 'confirmed', title: `${placeName(m.fromPlaceId) ?? '会場外'} から ${placeName(m.toPlaceId) ?? '会場外'} へ移動`,
    refs: [{ type: 'fix', id: String(m.start) }], attachments: [], evidence: ['location'],
  }));

  // ---- sessions ----
  const sessions: TimelineItem[] = [];
  const residentIds = new Set<string>();
  const keynoteIds = new Set(inp.events.filter((e) => e.type === 'keynote').map((e) => `session:${e.id}`));
  for (const e of inp.events) {
    const p = plans.get(e.id);
    if (!p || p.status === 'skipped') continue;
    const s = startMs(e);
    const en = endMs(e);
    const stamped = p.status === 'attended' || p.stampedAt !== undefined;
    if (isResident(e)) {
      // Resident listing: no span. Planned only: hidden. Stamped: a single point at the stamp time.
      if (!stamped) continue;
      const at = p.stampedAt ?? s;
      residentIds.add(`session:${e.id}`);
      sessions.push({
        id: `session:${e.id}`, kind: 'session', start: at, end: at, placeId: e.venueId, placeName: placeName(e.venueId),
        status: 'confirmed', title: e.titleJa ?? inp.titlesJa?.[e.id] ?? e.title,
        refs: [{ type: 'event', id: e.id }], attachments: [], evidence: ['stamp'], session: summarize(e, inp.titlesJa), needsConfirm: false,
      });
      continue;
    }
    const evidence: string[] = [];
    if (stamped) evidence.push('stamp');
    const hasStay = e.venueId ? stays.some((st) => venueMatches(e.venueId, st.placeId) && st.start < en && st.end > s) : false;
    if (hasStay) evidence.push('stay');
    sessions.push({
      id: `session:${e.id}`, kind: 'session', start: s, end: en, placeId: e.venueId, placeName: placeName(e.venueId),
      status: stamped ? 'confirmed' : 'planned', title: e.titleJa ?? inp.titlesJa?.[e.id] ?? e.title,
      refs: [{ type: 'event', id: e.id }], attachments: [], evidence, session: summarize(e, inp.titlesJa),
      needsConfirm: !stamped && en < inp.now,
    });
  }

  // ---- loose items (memo, photo, cam, conv, ask) ----
  const loose: TimelineItem[] = [];
  for (const e of inp.entries) {
    const photo = e.kind === 'photo';
    const refs: TimelineRef[] = [{ type: 'entry', id: e.id }, { type: 'report', id: e.reportId }];
    const pid = placeAtTime(e.at, inp.fixes);
    loose.push({
      id: `entry:${e.id}`, kind: photo ? 'photo' : 'memo', start: e.at, end: e.at + (photo ? PHOTO_SPAN_MS : 0), placeId: pid, placeName: placeName(pid),
      status: 'confirmed', title: photo ? (e.caption || '写真') : (e.text ?? '').split('\n')[0].slice(0, 60) || 'メモ',
      text: photo ? e.caption : e.text, refs, attachments: [], evidence: [photo ? 'photo' : 'memo'],
    });
  }
  for (const c of inp.camShots) {
    const pid = placeIdByName(c.venue) ?? placeAtTime(c.at, inp.fixes);
    loose.push({
      id: `cam:${c.id}`, kind: 'cam', start: c.at, end: c.at + PHOTO_SPAN_MS, placeId: pid, placeName: c.venue ?? placeName(pid),
      status: 'confirmed', title: c.explain ? 'カメラで解説' : 'カメラで撮影', text: c.explain?.question, refs: [{ type: 'cam', id: c.id }], attachments: [], evidence: ['photo'],
    });
  }
  // A translate-mode session is shown once, as its own item: its conversation sessions are folded into it.
  const ops = inp.ops ?? [];
  const folded = translateConvIds(ops);
  for (const c of inp.convSessions) {
    if (folded.has(c.id)) continue;
    const pid = placeAtTime(c.startedAt, inp.fixes);
    loose.push({
      id: `conv:${c.id}`, kind: 'conv', start: c.startedAt, end: Math.max(c.endedAt, c.startedAt), placeId: pid, placeName: placeName(pid),
      status: 'confirmed', title: c.title || (c.partner ? `${c.partner} と会話` : '会話'), refs: [{ type: 'conv', id: c.id }], attachments: [], evidence: ['conversation'],
    });
  }
  for (const t of inp.askThreads) {
    const pid = placeAtTime(t.createdAt, inp.fixes);
    loose.push({
      id: `ask:${t.id}`, kind: 'ask', start: t.createdAt, end: Math.max(t.updatedAt, t.createdAt), placeId: pid, placeName: placeName(pid),
      status: 'confirmed', title: t.title || '質問', refs: [{ type: 'ask', id: t.id }], attachments: [], evidence: ['ask'],
    });
  }

  loose.push(...opItems(ops, inp.entries, (ts) => placeAtTime(ts, inp.fixes), placeName));

  // ---- apply edits to every item that exists so far ----
  const apply = (it: TimelineItem): TimelineItem => {
    const o = ov.get(it.id);
    if (!o) return it;
    const out = { ...it };
    if (o.hidden) out.hidden = true;
    if (o.cover && (it.kind === 'photo' || it.kind === 'cam')) out.cover = true;
    if (o.start !== undefined || o.end !== undefined) {
      out.start = o.start ?? it.start;
      out.end = Math.max(o.end ?? it.end, out.start);
      out.edited = true;
    }
    return out;
  };
  const allSessions = sessions.map(apply);
  const looseEdited = loose.map(apply);

  // ---- attach loose items to sessions ----
  const attachable = allSessions.filter((s) => !s.hidden && !residentIds.has(s.id));
  for (const it of looseEdited) {
    const o = ov.get(it.id);
    if (o?.attachTo === null) continue; // detached by the user
    let target: TimelineItem | undefined;
    if (o?.attachTo) target = attachable.find((s) => s.id === o.attachTo);
    else {
      const cands = attachable.map((s) => ({ id: s.id, start: s.start, end: s.end, placeId: s.placeId, keynote: keynoteIds.has(s.id) }));
      const id = pickSession({ start: it.start, end: it.end, placeId: it.placeId, span: isOpKind(it.kind) }, cands);
      target = attachable.find((s) => s.id === id);
    }
    if (target) {
      it.sessionId = target.id;
      target.attachments.push(it.id);
    }
  }

  // ---- manual "I was here" entries ----
  const manual: TimelineItem[] = [];
  for (const o of inp.overrides) {
    if (!o.manual) continue;
    manual.push(apply({
      id: o.id, kind: 'stay', start: o.manual.start, end: o.manual.end, placeId: o.manual.placeId, placeName: placeName(o.manual.placeId),
      status: 'confirmed', title: o.manual.title, text: o.manual.text, refs: [{ type: 'manual', id: o.id }], attachments: [], evidence: ['manual'],
    }));
  }

  const stayEdited = stayItems.map(apply);
  const moveEdited = moveItems.map(apply);

  // ---- inferred stays: unattached items at a known place where no recorded stay covers them ----
  const covered = (t: number) => [...stayEdited, ...manual].some((s) => t >= s.start && t <= s.end);
  const inferred: TimelineItem[] = [];
  const cand = [...looseEdited.filter((i) => !i.sessionId && !i.hidden && !isOpKind(i.kind) && i.placeName && !covered(i.start))].sort((a, b) => a.start - b.start);
  for (const it of cand) {
    const prev = inferred[inferred.length - 1];
    if (prev && prev.placeName === it.placeName && it.start - prev.end <= INFER_JOIN_MS) {
      prev.end = Math.max(prev.end, it.end);
      prev.refs.push(...it.refs.filter((r) => r.type !== 'report'));
      if (!prev.evidence.includes(it.evidence[0])) prev.evidence.push(it.evidence[0]);
    } else {
      inferred.push({
        id: `inferred:${it.start}`, kind: 'stay', start: it.start, end: it.end, placeId: it.placeId, placeName: it.placeName, status: 'inferred',
        title: it.placeName ?? '', refs: it.refs.filter((r) => r.type !== 'report'), attachments: [], evidence: [it.evidence[0]],
      });
    }
  }
  // a stamp at a venue outside any session is already a session item; check-ins need nothing more

  items.push(...allSessions, ...looseEdited, ...stayEdited, ...moveEdited, ...manual, ...inferred.map(apply));
  const rank: Record<string, number> = { session: 0, stay: 1, move: 2 };
  return items.sort((a, b) => a.start - b.start || (rank[a.kind] ?? 3) - (rank[b.kind] ?? 3) || (a.id < b.id ? -1 : 1));
}

/** Spans where no location sample exists (phone asleep or app closed). The UI shows these as "unknown", not as a stay. */
export const timelineGaps = (fixes: Fix[]) => deriveStays(fixes).gaps;
