import { CATALOG_URL, sourceLink } from './sessions';
import { photoGroups } from './photoGroups';
import { dayKey, fmtDay, fmtRange, fmtTime, type Zone } from './time';
import { OPLOG_SCHEMA_VERSION } from '../oplog/types';
import { TIMELINE_SCHEMA_VERSION, isOpKind, type SessionSummary, type TimelineItem, type TimelineKind, type TimelineStatus } from './types';

/**
 * Export and import of the trip timeline: self-contained HTML (for the report), Markdown and a versioned JSON.
 * Pure functions: photos arrive already downscaled as data URLs, nothing here touches IndexedDB or the DOM.
 * Coordinates are never exported (items carry venue names only). See TIMELINE_DESIGN.md.
 */
export const KIND_LABEL: Record<TimelineKind, string> = {
  session: 'セッション', photo: '写真', memo: 'メモ', move: '移動', stay: '滞在', conv: '会話', cam: 'カメラ', ask: '質問',
  captions: '字幕', translate: '翻訳モード', voice: '音声操作', reco: 'おすすめ', report: '報告書', announce: 'アナウンス',
};
export const STATUS_LABEL: Record<TimelineStatus, string> = { confirmed: '確認済み', planned: '予定のみ (参加未確認)', inferred: '推定' };

export const EXPORT_APP = 're:Translate';
export const EXPORT_SCHEMA = 'retranslate-timeline-export';
/** Photos in one export (HTML or JSON). More are dropped and the user is told. */
export const MAX_EXPORT_PHOTOS = 60;
/** Total size of embedded photos (base64 characters) in one export. */
export const MAX_EXPORT_PHOTO_BYTES = 24 * 1024 * 1024;
/** Longest side of exported photos. */
export const EXPORT_PHOTO_SIDE = 1280;
/** Import limits. */
export const MAX_IMPORT_BYTES = 40 * 1024 * 1024;
export const MAX_IMPORT_ITEMS = 5000;
const MAX_IMPORT_PHOTO_CHARS = 2 * 1024 * 1024;

export type ExportZone = 'la' | 'both';

export interface ExportOptions {
  title: string;
  zone: ExportZone;
  /** Epoch ms of the export. */
  generatedAt: number;
  /** ISO date of the bundled catalog fetch (events.json `retrievedAt`), for the appendix. */
  catalogRetrievedAt?: string;
  /** itemId to JPEG data URL. */
  photos: Record<string, string>;
  /** Report text the user confirmed (Markdown without its H1). Placed before the timeline in Markdown and HTML. */
  draft?: string;
  /** `draft` rendered by markdownToHtml (escape-first). Required for the HTML export when `draft` is set. */
  draftHtml?: string;
  /** Add the operation log as a separate appendix (HTML/Markdown) or `oplog` block (JSON). Default off. */
  includeOps?: boolean;
}

// ---------- shared helpers ----------
export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&${{ '&': 'amp', '<': 'lt', '>': 'gt', '"': 'quot', "'": '#39' }[c]};`);

/** Keeps the items that belong in a report: visible ones only. */
export const exportable = (items: TimelineItem[]) => items.filter((i) => !i.hidden);
/** The body of an export: what happened on the trip. Operation-log items never go in here. */
export const bodyItems = (items: TimelineItem[]) => exportable(items).filter((i) => !isOpKind(i.kind));
/** The operation-log items, only used when the user switches the appendix on. */
export const opAppendixItems = (items: TimelineItem[]) => exportable(items).filter((i) => isOpKind(i.kind)).sort((a, b) => a.start - b.start);
export const OPLOG_APPENDIX_TITLE = '操作ログ';
const OPLOG_NOTE = 'アプリの使い方の記録です (字幕、翻訳モード、音声操作、おすすめ、報告書の作成)。字幕の本文や音声の内容は含みません。';

interface Node {
  item: TimelineItem;
  children: TimelineItem[];
}
/** Top-level rows in time order, with items attached to a session nested under it. */
export function nest(items: TimelineItem[]): Node[] {
  const byId = new Map(items.map((i) => [i.id, i]));
  const nodes: Node[] = [];
  for (const it of items) {
    if (it.sessionId && byId.has(it.sessionId)) continue;
    nodes.push({ item: it, children: it.kind === 'session' ? it.attachments.map((a) => byId.get(a)).filter((x): x is TimelineItem => !!x) : [] });
  }
  return nodes;
}

/** "9:00 - 10:00" and, when asked, " (日本時間 2:00 - 3:00 翌日)". Instants (memos, photos) show one time. */
export function timeLabel(it: Pick<TimelineItem, 'start' | 'end'>, zone: ExportZone): string {
  const one = (z: Zone) => (it.end > it.start + 60_000 ? fmtRange(it.start, it.end, z) : fmtTime(it.start, z));
  const la = one('la');
  if (zone === 'la') return la;
  const shift = dayKey(it.start, 'jst') !== dayKey(it.start, 'la') ? ' 翌日' : '';
  return `${la} (日本時間 ${one('jst')}${shift})`;
}

/** Splits into trip days (always listed) plus any other LA date that has items. */
function byDay(items: TimelineItem[]): [string, TimelineItem[]][] {
  const map = new Map<string, TimelineItem[]>();
  for (const it of items) {
    const k = dayKey(it.start);
    map.set(k, [...(map.get(k) ?? []), it]);
  }
  return [...map.entries()].sort(([a], [b]) => (a < b ? -1 : 1));
}

const sessionLine = (s: SessionSummary) =>
  [s.code, s.typeLabel, s.levelLabel, s.trackJa && s.trackJa !== 'その他' ? s.trackJa : '', s.room].filter(Boolean).join(' / ');

const whereOf = (it: TimelineItem) => it.placeName ?? '';

// ---------- photo caps ----------
export interface PhotoCap {
  photos: Record<string, string>;
  dropped: number;
  bytes: number;
}
/**
 * Applies the photo count and size caps in time order; the newest are dropped first, except that each photo group's
 * resolved cover (photoGroups().cover: the explicit pick, else the first by time) is counted ahead of the others.
 * Raw `cover` flags are not read here: a stale flag on a photo that is no longer a group's cover has no priority.
 * Pass the same items the export shows (hidden ones already removed).
 */
export function capPhotos(items: TimelineItem[], all: Record<string, string>): PhotoCap {
  const out: Record<string, string> = {};
  let bytes = 0;
  let n = 0;
  let dropped = 0;
  const covers = new Set(photoGroups(items).map((g) => g.cover.id));
  for (const it of [...items].sort((a, b) => (covers.has(a.id) ? 0 : 1) - (covers.has(b.id) ? 0 : 1) || a.start - b.start)) {
    const p = all[it.id];
    if (!p) continue;
    if (n >= MAX_EXPORT_PHOTOS || bytes + p.length > MAX_EXPORT_PHOTO_BYTES) { dropped++; continue; }
    out[it.id] = p;
    bytes += p.length;
    n++;
  }
  return { photos: out, dropped, bytes };
}

// ---------- Markdown ----------
export function toMarkdown(itemsIn: TimelineItem[], o: ExportOptions): string {
  const items = bodyItems(itemsIn);
  const lines: string[] = [`# ${o.title}`, ''];
  const days = byDay(items);
  const sessions = items.filter((i) => i.kind === 'session');
  lines.push(`期間: ${days.length ? `${fmtDay(days[0][0])} から ${fmtDay(days[days.length - 1][0])}` : '記録なし'} (時刻はラスベガス時間${o.zone === 'both' ? '、日本時間を併記' : ''})`);
  lines.push(`セッション ${sessions.length} 件 / 写真 ${Object.keys(o.photos).length} 枚 / メモ ${items.filter((i) => i.kind === 'memo').length} 件`, '');
  if (o.draft?.trim()) lines.push(o.draft.trim(), '', '---', '', '# タイムライン (記録)', '');
  for (const [day, list] of days) {
    lines.push(`## ${fmtDay(day)}`, '');
    for (const { item, children } of nest(list)) {
      const mark = item.status === 'inferred' ? ' (推定)' : item.status === 'planned' ? ' (予定のみ・参加未確認)' : '';
      const where = whereOf(item) && item.kind !== 'session' ? ` @ ${whereOf(item)}` : '';
      lines.push(`- ${timeLabel(item, o.zone)} [${KIND_LABEL[item.kind]}] ${item.title.replace(/\n/g, ' ')}${where}${mark}`);
      if (item.session) {
        lines.push(`  - ${sessionLine(item.session)}${item.placeName ? ` / ${item.placeName}` : ''}`);
        if (item.session.title && item.session.titleJa) lines.push(`  - 原題: ${item.session.title}`);
        if (item.session.link) lines.push(`  - 公式: ${item.session.link}`);
      }
      if (item.text && item.kind !== 'session') lines.push(`  - ${item.text.replace(/\n/g, ' ')}`);
      if (o.photos[item.id]) lines.push('  - (写真あり: HTML 版で確認できます)');
      for (const c of children) {
        lines.push(`  - ${fmtTime(c.start)} [${KIND_LABEL[c.kind]}] ${(isOpKind(c.kind) ? c.title : c.text || c.title).replace(/\n/g, ' ')}${o.photos[c.id] ? ' (写真あり)' : ''}`);
      }
    }
    lines.push('');
  }
  const ops = o.includeOps ? opAppendixItems(itemsIn) : [];
  if (o.includeOps) {
    lines.push('---', '', `# 付録: ${OPLOG_APPENDIX_TITLE}`, '', OPLOG_NOTE, '');
    if (!ops.length) lines.push('操作ログの記録はありません。', '');
    for (const [day, list] of byDay(ops)) {
      lines.push(`## ${fmtDay(day)}`, '');
      for (const it of list) {
        lines.push(`- ${timeLabel(it, o.zone)} [${KIND_LABEL[it.kind]}] ${it.title.replace(/\n/g, ' ')}${whereOf(it) ? ` @ ${whereOf(it)}` : ''}${it.status === 'inferred' ? ' (推定)' : ''}`);
        if (it.text) lines.push(`  - ${it.text.replace(/\n/g, ' ')}`);
      }
      lines.push('');
    }
  }
  lines.push('---', `作成: ${EXPORT_APP} / ${fmtDay(dayKey(o.generatedAt))} ${fmtTime(o.generatedAt)} (ラスベガス時間)`);
  lines.push(`出典: セッション情報は公式カタログ ${CATALOG_URL}${o.catalogRetrievedAt ? ` (取得日 ${o.catalogRetrievedAt.slice(0, 10)})` : ''}`);
  return lines.join('\n') + '\n';
}

// ---------- JSON ----------
export interface ExportItem {
  id: string;
  kind: TimelineKind;
  start: number;
  end: number;
  placeId?: string;
  placeName?: string;
  status: TimelineStatus;
  title: string;
  text?: string;
  evidence: string[];
  needsConfirm?: boolean;
  sessionId?: string;
  session?: SessionSummary;
  /** Photo group cover flag (optional, older files lack it). */
  cover?: boolean;
  photo?: string;
}
export interface ExportFile {
  app: string;
  schema: typeof EXPORT_SCHEMA;
  version: number;
  exportedAt: string;
  timezone: 'America/Los_Angeles';
  items: ExportItem[];
  /** Operation log, present only when the user switched it on. */
  oplog?: { version: number; items: ExportItem[] };
}

/** The per-item shape shared by every export/share format. Pulled out of toExportItems so 共有リンク (toShareItems)
 * can reuse the exact same mapping with a different filter. */
const toItem = (i: TimelineItem, photos: Record<string, string>): ExportItem => ({
  id: i.id, kind: i.kind, start: i.start, end: i.end,
  ...(i.placeId ? { placeId: i.placeId } : {}),
  ...(i.placeName ? { placeName: i.placeName } : {}),
  status: i.status, title: i.title,
  ...(i.text ? { text: i.text } : {}),
  evidence: [...i.evidence],
  ...(i.needsConfirm ? { needsConfirm: true } : {}),
  ...(i.sessionId ? { sessionId: i.sessionId } : {}),
  ...(i.session ? { session: i.session } : {}),
  ...(i.cover ? { cover: true } : {}),
  ...(photos[i.id] ? { photo: photos[i.id] } : {}),
});

export function toExportItems(itemsIn: TimelineItem[], photos: Record<string, string>, only: (i: TimelineItem) => boolean = (i) => !isOpKind(i.kind)): ExportItem[] {
  return exportable(itemsIn).filter(only).map((i) => toItem(i, photos));
}

/** Items for a 共有リンク snapshot (lib/share.ts): excludes `hidden` (same as any export) and `shareHidden` items
 * (independent flag, see Override), and operation-log items (not meant for a reader outside the app). An
 * attachment whose parent session is excluded is kept standalone (it still has its own time and place). */
export function toShareItems(itemsIn: TimelineItem[], photos: Record<string, string>, shareHiddenIds: ReadonlySet<string>): ExportItem[] {
  return itemsIn.filter((i) => !i.hidden && !shareHiddenIds.has(i.id) && !isOpKind(i.kind)).map((i) => toItem(i, photos));
}

export function toJson(items: TimelineItem[], o: ExportOptions): string {
  const file: ExportFile = {
    app: EXPORT_APP, schema: EXPORT_SCHEMA, version: TIMELINE_SCHEMA_VERSION,
    exportedAt: new Date(o.generatedAt).toISOString(), timezone: 'America/Los_Angeles',
    items: toExportItems(items, o.photos),
    ...(o.includeOps ? { oplog: { version: OPLOG_SCHEMA_VERSION, items: toExportItems(items, {}, (i) => isOpKind(i.kind)) } } : {}),
  };
  return JSON.stringify(file, null, 1);
}

// ---------- import (untrusted input) ----------
const KINDS: TimelineKind[] = ['session', 'photo', 'memo', 'move', 'stay', 'conv', 'cam', 'ask', 'captions', 'translate', 'voice', 'reco', 'report', 'announce'];
const STATUSES: TimelineStatus[] = ['confirmed', 'planned', 'inferred'];
const MIN_TS = Date.UTC(2000, 0, 1);
const MAX_TS = Date.UTC(2100, 0, 1);
// eslint-disable-next-line no-control-regex
const CTRL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const JPEG_URL = /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, max: number): string | undefined => (typeof v === 'string' ? v.replace(CTRL, '').slice(0, max) : undefined);
const ts = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= MIN_TS && v <= MAX_TS ? Math.round(v) : undefined);

function cleanSession(v: unknown): SessionSummary | undefined {
  if (!isObj(v)) return undefined;
  const eventId = str(v.eventId, 120);
  const title = str(v.title, 300);
  if (!eventId || title === undefined) return undefined;
  const code = str(v.code, 40);
  const level = typeof v.level === 'number' && [0, 100, 200, 300, 400, 500].includes(v.level) ? v.level : 0;
  return {
    eventId, title, titleJa: str(v.titleJa, 300), code, typeLabel: str(v.typeLabel, 60) ?? '',
    level, levelLabel: str(v.levelLabel, 40), trackId: str(v.trackId, 40) ?? '', trackJa: str(v.trackJa, 60) ?? '',
    venueId: str(v.venueId, 60), room: str(v.room, 120) ?? '',
    // The link is recomputed from the code, never taken from the file.
    link: sourceLink(code),
  };
}

export type ImportResult = { ok: true; items: ExportItem[]; photos: Record<string, string>; oplogCount: number } | { ok: false; error: string };
export const MAX_IMPORT_OPLOG = 5000;
const OP_KIND_LIST: TimelineKind[] = ['captions', 'translate', 'voice', 'reco', 'report', 'announce'];

/** Validates a JSON string from outside. Unknown keys are ignored, strings are length-limited, links are rebuilt. */
export function parseImport(text: string): ImportResult {
  if (text.length > MAX_IMPORT_BYTES) return { ok: false, error: `ファイルが大きすぎます (上限 ${MAX_IMPORT_BYTES / 1024 / 1024} MB)` };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: 'JSON として読み込めません' };
  }
  if (!isObj(raw) || raw.schema !== EXPORT_SCHEMA) return { ok: false, error: 'このアプリが書き出したタイムラインではありません' };
  if (raw.version !== TIMELINE_SCHEMA_VERSION) return { ok: false, error: `対応していない版です (版 ${String(raw.version).slice(0, 10)})` };
  if (!Array.isArray(raw.items)) return { ok: false, error: 'items がありません' };
  if (raw.items.length > MAX_IMPORT_ITEMS) return { ok: false, error: `項目が多すぎます (上限 ${MAX_IMPORT_ITEMS} 件)` };
  const items: ExportItem[] = [];
  const photos: Record<string, string> = {};
  const seen = new Set<string>();
  let photoChars = 0;
  const readList = (list: unknown[], opsOnly: boolean): string | null => {
    for (const r of list) {
      if (!isObj(r)) return '項目の形式が正しくありません';
      const id = str(r.id, 160);
      const start = ts(r.start);
      const end = ts(r.end);
      const kind = (opsOnly ? OP_KIND_LIST : KINDS).find((k) => k === r.kind);
      const status = STATUSES.find((s) => s === r.status);
      const title = str(r.title, 300);
      if (!id || start === undefined || end === undefined || !kind || !status || title === undefined) return `項目 ${items.length + 1} の値が正しくありません`;
      if (seen.has(id)) return '項目の id が重複しています';
      seen.add(id);
      const item: ExportItem = { id, kind, start, end: Math.max(start, end), status, title, evidence: [] };
      const placeId = str(r.placeId, 60);
      const placeName = str(r.placeName, 120);
      const text = str(r.text, 4000);
      if (placeId) item.placeId = placeId;
      if (placeName) item.placeName = placeName;
      if (text) item.text = text;
      if (Array.isArray(r.evidence)) item.evidence = r.evidence.slice(0, 10).map((e) => str(e, 30)).filter((e): e is string => !!e);
      if (r.needsConfirm === true) item.needsConfirm = true;
      const sid = str(r.sessionId, 160);
      if (sid) item.sessionId = sid;
      if (r.cover === true && (kind === 'photo' || kind === 'cam')) item.cover = true;
      const session = cleanSession(r.session);
      if (session) item.session = session;
      // Operation-log items never carry photos.
      if (typeof r.photo === 'string' && !opsOnly) {
        if (r.photo.length > MAX_IMPORT_PHOTO_CHARS || !JPEG_URL.test(r.photo)) return `項目 ${items.length + 1} の写真が正しくありません`;
        photoChars += r.photo.length;
        if (photoChars > MAX_EXPORT_PHOTO_BYTES * 1.5) return '写真の合計が大きすぎます';
        item.photo = r.photo;
        photos[id] = r.photo;
      }
      items.push(item);
    }
    return null;
  };
  const e1 = readList(raw.items, false);
  if (e1) return { ok: false, error: e1 };
  let oplogCount = 0;
  if (raw.oplog !== undefined) {
    if (!isObj(raw.oplog) || raw.oplog.version !== OPLOG_SCHEMA_VERSION) return { ok: false, error: `操作ログの版に対応していません (版 ${isObj(raw.oplog) ? String(raw.oplog.version).slice(0, 10) : '?'})` };
    if (!Array.isArray(raw.oplog.items)) return { ok: false, error: '操作ログの items がありません' };
    if (raw.oplog.items.length > MAX_IMPORT_OPLOG) return { ok: false, error: `操作ログが多すぎます (上限 ${MAX_IMPORT_OPLOG} 件)` };
    const before = items.length;
    const e2 = readList(raw.oplog.items, true);
    if (e2) return { ok: false, error: `操作ログ: ${e2}` };
    oplogCount = items.length - before;
  }
  return { ok: true, items, photos, oplogCount };
}

/** Rebuilds timeline items (for display only) from validated import data. */
export function importedToTimeline(items: ExportItem[]): TimelineItem[] {
  const out: TimelineItem[] = items.map((i) => ({
    id: i.id, kind: i.kind, start: i.start, end: i.end, placeId: i.placeId, placeName: i.placeName, status: i.status, title: i.title, text: i.text,
    refs: [], attachments: [], evidence: i.evidence, needsConfirm: i.needsConfirm, sessionId: i.sessionId, session: i.session, ...(i.cover ? { cover: true } : {}),
  }));
  const byId = new Map(out.map((i) => [i.id, i]));
  for (const i of out) if (i.sessionId) byId.get(i.sessionId)?.attachments.push(i.id);
  return out;
}

// ---------- HTML ----------
const CSS = `
:root{color-scheme:light}
*{box-sizing:border-box}
body{font-family:system-ui,'Noto Sans JP','Hiragino Sans',sans-serif;max-width:860px;margin:0 auto;padding:24px 16px 48px;line-height:1.7;color:#1b1b1f;background:#fff}
h1{font-size:1.7rem;margin:0 0 4px}h2{font-size:1.2rem;margin:32px 0 8px;border-left:4px solid #6d28d9;padding-left:8px}h3{font-size:1.05rem;margin:20px 0 6px}
.cover{border-bottom:2px solid #6d28d9;padding-bottom:12px;margin-bottom:16px}.meta{color:#555;font-size:.85rem}
.stats{display:flex;flex-wrap:wrap;gap:8px 20px;margin:8px 0 0;padding:0;list-style:none}.stats li{font-size:.95rem}
table{width:100%;border-collapse:collapse;font-size:.9rem}th,td{border:1px solid #cfcfd6;padding:6px 8px;text-align:left;vertical-align:top;overflow-wrap:anywhere}th{background:#f1eefb}
ol.day{list-style:none;margin:0;padding:0}ol.day>li{display:grid;grid-template-columns:7.5rem 1fr;gap:4px 12px;padding:8px 0;border-top:1px solid #e3e3e8}
.t{font-variant-numeric:tabular-nums;color:#333;font-weight:600}.k{display:inline-block;font-size:.75rem;border:1px solid #6d28d9;color:#6d28d9;border-radius:999px;padding:0 8px;margin-right:6px}
.faint{opacity:.7}.tag{display:inline-block;font-size:.75rem;background:#fff4d6;border:1px solid #d9a400;border-radius:4px;padding:0 6px;margin-left:6px}
.sub{margin:4px 0 0 0;padding-left:1.2rem}.sub li{margin:2px 0}
figure{margin:8px 0;break-inside:avoid}img{max-width:100%;height:auto;border-radius:6px;border:1px solid #cfcfd6}figcaption{font-size:.8rem;color:#555}
a{color:#5b21b6;word-break:break-all}footer{margin-top:32px;font-size:.8rem;color:#555}
@media (max-width:560px){ol.day>li{grid-template-columns:1fr}table{font-size:.8rem}th,td{padding:4px}}
@media print{body{max-width:none;padding:0}h2{break-after:avoid}ol.day>li,tr{break-inside:avoid}a{color:#000}a[href^=http]::after{content:" (" attr(href) ")";font-size:.7rem}.noprint{display:none}}
`;

function link(s?: SessionSummary): string {
  return s?.link && s.link.startsWith(CATALOG_URL) ? `<a href="${esc(s.link)}" rel="noopener noreferrer">公式カタログ</a>` : '';
}

/** Self-contained HTML report: cover, daily itinerary, session table, per-day detail with photos, appendix. */
export function toHtml(itemsIn: TimelineItem[], o: ExportOptions): string {
  const items = bodyItems(itemsIn);
  const days = byDay(items);
  const sessions = items.filter((i) => i.kind === 'session');
  const photoCount = Object.keys(o.photos).length;
  const zoneNote = o.zone === 'both' ? 'ラスベガス時間 (太平洋時間) を基準に、日本時間を併記しています' : '時刻はすべてラスベガス時間 (太平洋時間) です';
  const status = (it: TimelineItem) => (it.status === 'inferred' ? '<span class="tag">推定</span>' : it.status === 'planned' ? '<span class="tag">予定のみ・参加未確認</span>' : '');

  const itinerary = days.map(([day, list]) => {
    const rows = list.filter((i) => i.kind === 'session' || i.kind === 'stay' || i.kind === 'move').map((i) =>
      `<li><span class="t">${esc(timeLabel(i, o.zone))}</span><span>${esc(i.title)}${i.kind !== 'session' && i.placeName && i.title !== i.placeName ? ` (${esc(i.placeName)})` : ''}${status(i)}</span></li>`);
    return `<h3>${esc(fmtDay(day))}</h3>${rows.length ? `<ol class="day">${rows.join('')}</ol>` : '<p class="meta">この日の記録はありません。</p>'}`;
  }).join('');

  const table = sessions.length
    ? `<table><thead><tr><th>日時</th><th>コード</th><th>タイトル</th><th>種別・レベル</th><th>場所</th><th>状態</th></tr></thead><tbody>${sessions.map((s) => {
      const x = s.session;
      return `<tr><td>${esc(fmtDay(dayKey(s.start)))}<br>${esc(timeLabel(s, o.zone))}</td><td>${esc(x?.code ?? '')}</td><td>${esc(s.title)}${x?.titleJa && x.title !== s.title ? `<br><span class="meta">${esc(x.title)}</span>` : ''}${x?.link ? `<br>${link(x)}` : ''}</td><td>${esc([x?.typeLabel, x?.levelLabel, x?.trackJa].filter(Boolean).join(' / '))}</td><td>${esc([s.placeName, x?.room].filter(Boolean).join(' / '))}</td><td>${esc(STATUS_LABEL[s.status])}</td></tr>`;
    }).join('')}</tbody></table>`
    : '<p class="meta">セッションの記録はありません。</p>';

  const fig = (it: TimelineItem) => (o.photos[it.id]
    ? `<figure><img src="${esc(o.photos[it.id])}" alt="${esc(`${fmtTime(it.start)} ${it.text || it.title}`)}"><figcaption>${esc(fmtTime(it.start))} ${esc(it.text || it.title)}</figcaption></figure>`
    : '');
  const detail = days.map(([day, list]) => {
    const rows = nest(list).map(({ item, children }) => {
      const x = item.session;
      const sub = children.map((c) => `<li>${esc(fmtTime(c.start))} <span class="k">${esc(KIND_LABEL[c.kind])}</span>${esc(isOpKind(c.kind) ? c.title : c.text || c.title)}${fig(c)}</li>`).join('');
      const body = x
        ? `<strong>${esc(item.title)}</strong>${status(item)}<br><span class="meta">${esc(sessionLine(x))}${item.placeName ? ` / ${esc(item.placeName)}` : ''}</span> ${link(x)}`
        : `${esc(item.text && item.kind !== 'stay' ? item.text : item.title)}${item.placeName ? ` <span class="meta">(${esc(item.placeName)})</span>` : ''}${status(item)}`;
      return `<li class="${item.status === 'inferred' ? 'faint' : ''}"><span class="t">${esc(timeLabel(item, o.zone))}</span><div><span class="k">${esc(KIND_LABEL[item.kind])}</span>${body}${fig(item)}${sub ? `<ul class="sub">${sub}</ul>` : ''}</div></li>`;
    });
    return `<h3>${esc(fmtDay(day))}</h3>${rows.length ? `<ol class="day">${rows.join('')}</ol>` : '<p class="meta">この日の記録はありません。</p>'}`;
  }).join('');

  const opRows = o.includeOps ? opAppendixItems(itemsIn) : [];
  const opSection = o.includeOps
    ? `<h2 id="oplog">付録: ${esc(OPLOG_APPENDIX_TITLE)}</h2><p class="meta">${esc(OPLOG_NOTE)}</p>${opRows.length
      ? byDay(opRows).map(([day, list]) => `<h3>${esc(fmtDay(day))}</h3><ol class="day">${list.map((i) => `<li class="${i.status === 'inferred' ? 'faint' : ''}"><span class="t">${esc(timeLabel(i, o.zone))}</span><div><span class="k">${esc(KIND_LABEL[i.kind])}</span>${esc(i.title)}${i.placeName ? ` <span class="meta">(${esc(i.placeName)})</span>` : ''}${status(i)}${i.text ? `<br><span class="meta">${esc(i.text)}</span>` : ''}</div></li>`).join('')}</ol>`).join('')
      : '<p class="meta">操作ログの記録はありません。</p>'}`
    : '';
  const first = days[0]?.[0];
  const last = days[days.length - 1]?.[0];
  const period = first && last ? `${fmtDay(first)} から ${fmtDay(last)}` : '記録なし';
  const gen = `${fmtDay(dayKey(o.generatedAt))} ${fmtTime(o.generatedAt)} (ラスベガス時間)`;
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(o.title)}</title><style>${CSS}</style></head><body>
<header class="cover"><h1>${esc(o.title)}</h1><p class="meta">${esc(period)} / ${esc(zoneNote)}</p>
<ul class="stats"><li>セッション ${sessions.length} 件</li><li>写真 ${photoCount} 枚</li><li>メモ ${items.filter((i) => i.kind === 'memo').length} 件</li><li>日数 ${days.length} 日</li></ul></header>
${o.draft?.trim() && o.draftHtml ? `<section class="draft">${o.draftHtml}</section><h2>タイムライン (記録)</h2>` : ''}<h2>日ごとの行程</h2>${itinerary}
<h2>参加セッション一覧</h2>${table}
<h2>日ごとの詳細</h2>${detail}
<h2>付録</h2>
<ul class="sub"><li>セッションの題名・コード・会場・時刻は公式カタログ (<a href="${esc(CATALOG_URL)}" rel="noopener noreferrer">${esc(CATALOG_URL)}</a>) の公開情報です${o.catalogRetrievedAt ? `。取得日: ${esc(o.catalogRetrievedAt.slice(0, 10))}` : ''}。内容の説明文や登壇者は含みません。</li>
<li>「推定」は位置の記録や写真の撮影場所から推測した滞在です。「予定のみ」は参加予定に入れたまま参加の確認が取れていないセッションです。</li>
<li>メモ、写真、会話、質問はこの端末に保存されていたものです。</li>${o.draft?.trim() ? '<li>冒頭の報告文は AI が記録から下書きし、本人が確認・編集したものです。</li>' : ''}</ul>
${opSection}
<footer>作成: ${esc(EXPORT_APP)} / ${esc(gen)}</footer></body></html>`;
}
