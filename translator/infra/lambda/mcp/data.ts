// Loads backup/<identityId>/data.json (shape: web/src/lib/backup.ts) and derives a flat, searchable model.
// Read only. Photo bytes are never read: photos appear as metadata (id, time, caption).
import catalog from './catalog.json';

type Row = Record<string, any>;
export interface BackupFile {
  schema: string;
  version: number;
  createdAt: number;
  main: Record<string, Row[]>;
  timeline: { fixes?: Row[]; overrides?: Row[] };
  oplog: { ops?: Row[]; texts?: Row[] };
  local: Record<string, string>;
  blobs: Record<string, number>;
  handson?: unknown;
}

export interface BackupSource {
  /** undefined = no backup. `file` is absent when `knownEtag` still matches (nothing downloaded). */
  load(identityId: string, knownEtag?: string): Promise<{ etag: string; file?: BackupFile } | undefined>;
}

export const MAX_DATA_BYTES = 30_000_000;
export const CACHE_MS = 60_000;

// ---- Las Vegas day logic (same zone as web/src/lib/timeline/time.ts) ----
const LA = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
export function laParts(ms: number) {
  const g: Record<string, string> = {};
  for (const p of LA.formatToParts(new Date(ms))) g[p.type] = p.value;
  return { day: `${g.year}-${g.month}-${g.day}`, time: `${Number(g.hour)}:${g.minute}` };
}
export const dayKey = (ms: number) => laParts(ms).day;
export const laLabel = (ms: number) => { const p = laParts(ms); return `${p.day} ${p.time}`; };

export type Kind = 'session' | 'memo' | 'photo' | 'cam' | 'conv' | 'ask' | 'op' | 'manual';
export interface Item {
  id: string;
  kind: Kind;
  /** For op items: captions | translate | voice | reco | report | announce. */
  sub?: string;
  start: number;
  end: number;
  day: string;
  title: string;
  text?: string;
  placeId?: string;
  status?: string;
  hidden?: boolean;
  edited?: boolean;
  reportId?: string;
}
export interface Model {
  file: BackupFile;
  items: Item[];
  byId: Map<string, Item>;
  reports: Row[];
  entriesByReport: Map<string, Row[]>;
  convs: Map<string, Row>;
  ops: Map<string, Row>;
  texts: Map<string, Row>;
  cams: Map<string, Row>;
  asks: Map<string, Row>;
  fixes: Row[];
}

const cat = catalog as unknown as Record<string, [string, string, number, number, string, string]>;
const num = (v: unknown, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const str = (v: unknown) => (typeof v === 'string' ? v : '');

function sessionInfo(eventId: string, userEvents: Map<string, Row>) {
  const c = cat[eventId];
  if (c) return { title: c[1] ? `${c[0]} / ${c[1]}` : c[0], start: c[2], end: c[3], venue: c[4], room: c[5] };
  const u = userEvents.get(eventId);
  if (u) return { title: str(u.titleJa) ? `${str(u.title)} / ${str(u.titleJa)}` : str(u.title), start: Date.parse(str(u.start)), end: Date.parse(str(u.end)), venue: str(u.venueId), room: str(u.room) };
  return undefined;
}

const opTitle = (o: Row): string => {
  const d: Row = o.data ?? {};
  switch (o.kind) {
    case 'captions': return `字幕 (${num(d.lines)}行)`;
    case 'translate': return `会話翻訳 (相手${num(d.heard)}件)`;
    case 'voice': return `音声コマンド: ${str(d.actionLabel) || str(d.action)}`;
    case 'reco': return `おすすめ (${str(d.day)})`;
    case 'report': return `報告書: ${str(d.title)}`;
    case 'announce': return '館内放送';
    default: return str(o.kind);
  }
};

export function buildModel(file: BackupFile): Model {
  const main = file.main ?? {};
  const ov = new Map<string, Row>();
  for (const o of file.timeline?.overrides ?? []) if (o?.id) ov.set(String(o.id), o);
  const userEvents = new Map<string, Row>();
  for (const e of main.events ?? []) userEvents.set(String(e.id), e);

  const items: Item[] = [];
  const add = (it: Omit<Item, 'day' | 'hidden' | 'edited'>) => {
    const o = ov.get(it.id);
    const start = typeof o?.start === 'number' ? o.start : it.start;
    const end = typeof o?.end === 'number' ? o.end : it.end;
    items.push({ ...it, start, end: Math.max(start, end), day: dayKey(start), hidden: o?.hidden ? true : undefined, edited: o && (typeof o.start === 'number' || typeof o.end === 'number') ? true : undefined });
  };

  for (const p of main.plans ?? []) {
    if (p.status !== 'attended' && p.status !== 'planned') continue;
    const s = sessionInfo(String(p.eventId), userEvents);
    if (!s || !Number.isFinite(s.start)) continue;
    add({ id: `session:${p.eventId}`, kind: 'session', start: s.start, end: s.end, title: s.title, text: str(p.note) || undefined, placeId: s.venue || undefined, status: p.status === 'attended' ? 'attended' : 'planned' });
  }
  const entriesByReport = new Map<string, Row[]>();
  for (const e of main.entries ?? []) {
    const list = entriesByReport.get(String(e.reportId)) ?? [];
    list.push(e);
    entriesByReport.set(String(e.reportId), list);
    const photo = e.kind === 'photo';
    add({ id: `entry:${e.id}`, kind: photo ? 'photo' : 'memo', start: photo && typeof e.takenAt === 'number' ? e.takenAt : num(e.at), end: photo && typeof e.takenAt === 'number' ? e.takenAt : num(e.at), title: photo ? (str(e.caption) || '写真') : str(e.text).slice(0, 60), text: photo ? str(e.caption) || undefined : str(e.text), reportId: String(e.reportId) });
  }
  for (const l of entriesByReport.values()) l.sort((a, b) => num(a.at) - num(b.at));
  const cams = new Map<string, Row>();
  for (const c of main.camShots ?? []) {
    cams.set(String(c.id), c);
    add({ id: `cam:${c.id}`, kind: 'cam', start: num(c.at), end: num(c.at), title: str(c.explain?.text).slice(0, 60) || 'カメラ写真', placeId: str(c.venue) || undefined });
  }
  const convs = new Map<string, Row>();
  for (const c of main.convSessions ?? []) {
    convs.set(String(c.id), c);
    add({ id: `conv:${c.id}`, kind: 'conv', start: num(c.startedAt), end: num(c.endedAt), title: str(c.title) || '会話', text: str(c.partner) || undefined });
  }
  const asks = new Map<string, Row>();
  for (const t of main.askThreads ?? []) {
    asks.set(String(t.id), t);
    add({ id: `ask:${t.id}`, kind: 'ask', start: num(t.createdAt), end: num(t.updatedAt), title: str(t.title) });
  }
  const ops = new Map<string, Row>();
  for (const o of file.oplog?.ops ?? []) {
    ops.set(String(o.id), o);
    add({ id: `op:${o.id}`, kind: 'op', sub: str(o.kind), start: num(o.at), end: num(o.end ?? o.updatedAt, num(o.at)), title: opTitle(o) });
  }
  for (const o of ov.values()) {
    const m = o.manual;
    if (m && String(o.id).startsWith('manual:')) add({ id: String(o.id), kind: 'manual', start: num(m.start), end: num(m.end), title: str(m.title), text: str(m.text) || undefined, placeId: str(m.placeId) || undefined });
  }
  items.sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : 1));
  const texts = new Map<string, Row>();
  for (const t of file.oplog?.texts ?? []) texts.set(String(t.id), t);
  return {
    file, items, byId: new Map(items.map((i) => [i.id, i])),
    reports: [...(main.reports ?? [])].sort((a, b) => num(b.updatedAt) - num(a.updatedAt)),
    entriesByReport, convs, ops, texts, cams, asks,
    fixes: [...(file.timeline?.fixes ?? [])].sort((a, b) => num(a.ts) - num(b.ts)),
  };
}

// ---- cache: one parsed model per identity, revalidated by the source after CACHE_MS ----
const cache = new Map<string, { at: number; etag: string; model: Model }>();
export const clearCache = () => cache.clear();

export async function getModel(identityId: string, src: BackupSource, now: number): Promise<Model | undefined> {
  const c = cache.get(identityId);
  if (c && now - c.at < CACHE_MS) return c.model;
  const r = await src.load(identityId, c?.etag);
  if (!r) { cache.delete(identityId); return undefined; }
  if (c && (!r.file || c.etag === r.etag)) { c.at = now; return c.model; }
  if (!r.file) return undefined;
  if (cache.size >= 3) cache.clear();
  const model = buildModel(r.file);
  cache.set(identityId, { at: now, etag: r.etag, model });
  return model;
}
