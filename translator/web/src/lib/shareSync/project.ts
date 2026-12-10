import { dayKey } from '../timeline/time';
import type { TimelineItem } from '../timeline/types';
import {
  MAX_DAY_CHARS, MAX_SYNC_DAYS, MAX_SYNC_ITEMS, SHARE_SYNC_SCHEMA, SHARE_SYNC_VERSION, dayFilePath,
  type ProjCaptionLine, type ProjConv, type ProjDay, type ProjItem, type ProjSummary, type Projection,
} from './schema';

/** 同期時点にすでに読み込んである端末内のデータ。純粋関数なので IndexedDB / AWS には触れない。 */
export interface ProjectInput {
  syncId: string;
  /** ISO 8601 */
  syncedAt: string;
  /** buildTimeline の結果。非表示は Override.hidden の結果として item.hidden に入っている。 */
  items: TimelineItem[];
  /** ごみ箱にある項目の timeline item id (`entry:<id>`)。ごみ箱の行は読まず、id だけ渡す。 */
  trashIds?: ReadonlySet<string>;
  /** 字幕の要約: 項目 id -> 要約 */
  summaries?: ReadonlyMap<string, ProjSummary>;
  /** 会話: 会話 id (`conv:` の後ろ) -> 会話 */
  convs?: ReadonlyMap<string, ProjConv>;
  /** 字幕の全文: 項目 id -> 行 */
  captionText?: ReadonlyMap<string, ProjCaptionLine[]>;
  /** 写真: 項目 id -> 内容ハッシュ (リサイズ済み JPEG のもの) */
  photos?: ReadonlyMap<string, string>;
}

/**
 * 共有から外す項目 id の集合を求める。
 * - 非表示 (Override.hidden)、ごみ箱。shareHidden は見ない。
 * - 非表示の親セッションに紐づく子、非表示セッションに紐づく字幕。
 * - 外す字幕の写真 (op の photoIds)。
 */
export function excludedIds(items: readonly TimelineItem[], trashIds: ReadonlySet<string> = new Set()): Set<string> {
  const byId = new Map(items.map((i) => [i.id, i]));
  const out = new Set<string>();
  for (const i of items) if (i.hidden || trashIds.has(i.id)) out.add(i.id);
  for (const id of trashIds) out.add(id);
  for (const i of items) {
    if (i.sessionId && (byId.get(i.sessionId)?.hidden || out.has(i.sessionId))) out.add(i.id);
    const ls = i.linked?.session.eventId;
    if (ls && (byId.get(`session:${ls}`)?.hidden || out.has(`session:${ls}`))) out.add(i.id);
  }
  for (const i of items) {
    if (i.kind !== 'captions' || !out.has(i.id)) continue;
    for (const op of i.ops ?? []) {
      const ids = (op.data as { photoIds?: unknown }).photoIds;
      if (Array.isArray(ids)) for (const p of ids) if (typeof p === 'string') out.add(`entry:${p}`);
    }
  }
  return out;
}

const size = (v: unknown) => JSON.stringify(v).length;

/** 共有用データを作る。同じ入力なら同じ出力 (日付順、項目は時刻順)。 */
export function buildProjection(inp: ProjectInput): Projection {
  const out = excludedIds(inp.items, inp.trashIds);
  const visible = inp.items.filter((i) => !out.has(i.id));
  const vis = new Set(visible.map((i) => i.id));
  const byDay = new Map<string, TimelineItem[]>();
  for (const i of visible) {
    const k = dayKey(i.start);
    byDay.set(k, [...(byDay.get(k) ?? []), i]);
  }
  const dates = [...byDay.keys()].sort();
  const keepDates = dates.slice(0, MAX_SYNC_DAYS);
  const days: Record<string, ProjDay> = {};
  const photos = new Set<string>();
  let itemTotal = 0;
  let droppedItems = 0;
  for (const date of keepDates) {
    const room = Math.max(0, MAX_SYNC_ITEMS - itemTotal);
    const list = byDay.get(date)!.slice(0, room);
    droppedItems += byDay.get(date)!.length - list.length;
    if (!list.length) continue;
    const day: ProjDay = { schema: SHARE_SYNC_SCHEMA, v: SHARE_SYNC_VERSION, syncId: inp.syncId, date, items: [], summaries: {}, conversations: {}, captionText: {} };
    for (const i of list) {
      const p: ProjItem = {
        id: i.id, kind: i.kind, start: i.start, end: i.end, status: i.status, title: i.title,
        attachments: i.attachments.filter((a) => vis.has(a)), evidence: [...i.evidence],
      };
      if (i.placeName) p.placeName = i.placeName;
      if (i.text) p.text = i.text;
      if (i.sessionId && vis.has(i.sessionId)) p.sessionId = i.sessionId;
      if (i.session) p.session = i.session;
      if (i.edited) p.edited = true;
      if (i.cover) p.cover = true;
      if (i.linked) p.linked = i.linked;
      const links = i.links?.filter((l) => vis.has(l));
      if (links?.length) p.links = links;
      const ph = inp.photos?.get(i.id);
      if (ph) { p.photo = ph; photos.add(ph); }
      day.items.push(p);
      const sm = inp.summaries?.get(i.id);
      if (sm) day.summaries[i.id] = sm;
      if (i.kind === 'conv') {
        const c = inp.convs?.get(i.id.slice('conv:'.length));
        if (c) day.conversations[i.id] = c;
      }
      const ct = inp.captionText?.get(i.id);
      if (ct) day.captionText[i.id] = ct;
    }
    itemTotal += day.items.length;
    // 上限: 字幕の全文、会話の本文の順に落とす。落としたら truncated を明示する。
    if (size(day) > MAX_DAY_CHARS) {
      day.truncated = true;
      for (const k of Object.keys(day.captionText)) { delete day.captionText[k]; if (size(day) <= MAX_DAY_CHARS) break; }
      if (size(day) > MAX_DAY_CHARS) for (const c of Object.values(day.conversations)) { c.items = []; if (size(day) <= MAX_DAY_CHARS) break; }
    }
    days[date] = day;
  }
  const used = Object.keys(days).sort();
  const manifest = {
    schema: SHARE_SYNC_SCHEMA, v: SHARE_SYNC_VERSION, syncId: inp.syncId, syncedAt: inp.syncedAt,
    period: used.length ? { from: used[0], to: used[used.length - 1] } : null,
    counts: { days: used.length, items: itemTotal, photos: photos.size },
    days: used.map((d) => ({ date: d, file: dayFilePath(d), items: days[d].items.length, chars: size(days[d]), ...(days[d].truncated ? { truncated: true as const } : {}) })),
    photos: [...photos].sort(),
    limits: { maxDayChars: MAX_DAY_CHARS, maxDays: MAX_SYNC_DAYS, maxItems: MAX_SYNC_ITEMS },
    dropped: { days: dates.length - keepDates.length, items: droppedItems },
  } as Projection['manifest'];
  return { manifest, days };
}
