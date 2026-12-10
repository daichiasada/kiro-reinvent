// Read-only MCP tools over the parsed backup. Every result carries backupCreatedAt. Output is capped (~200 KB) with cursors.
import { laLabel, laParts, dayKey, type Item, type Model } from './data';

export const MAX_RESPONSE_BYTES = 200_000;
const PAGE_BUDGET = 150_000;
const MAX_FIELD = 20_000;

export class ArgError extends Error {}

type Schema = { type: 'object'; properties: Record<string, unknown>; required?: string[]; additionalProperties: false };
export interface Tool {
  name: string;
  description: string;
  inputSchema: Schema;
  run(args: Record<string, unknown>, m: Model, now: number): Record<string, unknown>;
}

// ---- argument helpers ----
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const ID_RE = /^[\w:.@-]{1,200}$/;
function optStr(a: Record<string, unknown>, k: string, max: number): string | undefined {
  const v = a[k];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string' || v.length > max) throw new ArgError(`${k}: string up to ${max} chars expected`);
  return v;
}
function optDay(a: Record<string, unknown>, k: string): string | undefined {
  const v = optStr(a, k, 10);
  if (v !== undefined && (!DAY_RE.test(v) || Number.isNaN(Date.parse(v)))) throw new ArgError(`${k}: YYYY-MM-DD expected`);
  return v;
}
function optId(a: Record<string, unknown>, k: string): string | undefined {
  const v = optStr(a, k, 200);
  if (v !== undefined && !ID_RE.test(v)) throw new ArgError(`${k}: invalid id`);
  return v;
}
function optInt(a: Record<string, unknown>, k: string, min: number, max: number, d: number): number {
  const v = a[k];
  if (v === undefined || v === null) return d;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw new ArgError(`${k}: integer ${min}..${max} expected`);
  return v;
}
function optBool(a: Record<string, unknown>, k: string, d: boolean): boolean {
  const v = a[k];
  if (v === undefined || v === null) return d;
  if (typeof v !== 'boolean') throw new ArgError(`${k}: boolean expected`);
  return v;
}
function optKinds(a: Record<string, unknown>): string[] | undefined {
  const v = a.kinds;
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || v.length > 20 || v.some((x) => typeof x !== 'string' || x.length > 20)) throw new ArgError('kinds: array of short strings expected');
  return v as string[];
}
const offsetOf = (a: Record<string, unknown>): number => {
  const c = optStr(a, 'cursor', 100);
  if (!c) return 0;
  try {
    const o = JSON.parse(Buffer.from(c, 'base64url').toString('utf8')) as { o?: unknown };
    if (typeof o.o === 'number' && Number.isInteger(o.o) && o.o >= 0) return o.o;
  } catch { /* fall through */ }
  throw new ArgError('cursor: invalid');
};
const cursorFor = (o: number) => Buffer.from(JSON.stringify({ o })).toString('base64url');

const clip = (s: unknown, n = MAX_FIELD) => { const t = typeof s === 'string' ? s : ''; return t.length > n ? `${t.slice(0, n)}…(切り詰め)` : t; };
const iso = (ms: number) => (Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** Take rows from `offset` while the JSON stays under the budget (always at least one). */
function page<T>(rows: T[], offset: number, maxRows: number): { rows: T[]; nextCursor?: string } {
  const out: T[] = [];
  let bytes = 0;
  let i = offset;
  for (; i < rows.length && out.length < maxRows; i++) {
    bytes += Buffer.byteLength(JSON.stringify(rows[i]));
    if (out.length > 0 && bytes > PAGE_BUDGET) break;
    out.push(rows[i]);
  }
  return { rows: out, nextCursor: i < rows.length ? cursorFor(i) : undefined };
}

const timeFields = (ms: number) => ({ at: ms, atIso: iso(ms), atLV: laLabel(ms) });
const itemView = (i: Item) => ({
  id: i.id, kind: i.kind, sub: i.sub, status: i.status, day: i.day, start: i.start, end: i.end, startLV: laLabel(i.start),
  title: clip(i.title, 200), text: i.text ? clip(i.text, 400) : undefined, placeId: i.placeId, hidden: i.hidden, edited: i.edited,
});

const tool = (name: string, description: string, properties: Record<string, unknown>, run: Tool['run']): Tool => ({
  name, description, inputSchema: { type: 'object', properties, additionalProperties: false }, run,
});
const CURSOR = { type: 'string', description: '前回の nextCursor' };
const DAYP = { type: 'string', description: 'ラスベガスの日付 YYYY-MM-DD' };

const searchables = (m: Model) => {
  const rows: { kind: string; id: string; at: number; text: string }[] = [];
  for (const i of m.items) {
    if (i.kind === 'memo' || i.kind === 'photo' || i.kind === 'session' || i.kind === 'manual') rows.push({ kind: i.kind, id: i.id, at: i.start, text: `${i.title}\n${i.text ?? ''}` });
  }
  for (const r of m.reports) if (r.output) rows.push({ kind: 'report', id: `report:${r.id}`, at: num(r.updatedAt), text: `${r.title ?? ''}\n${r.output}` });
  for (const c of m.convs.values()) rows.push({ kind: 'conv', id: `conv:${c.id}`, at: num(c.startedAt), text: (c.items ?? []).map((x: { original?: string; translated?: string }) => `${x.original ?? ''} ${x.translated ?? ''}`).join('\n') });
  for (const [id, t] of m.texts) rows.push({ kind: 'captions', id: `op:${id}`, at: num(t.at), text: (t.lines ?? []).map((x: { en?: string; ja?: string }) => `${x.en ?? ''} ${x.ja ?? ''}`).join('\n') });
  for (const c of m.cams.values()) rows.push({ kind: 'cam', id: `cam:${c.id}`, at: num(c.at), text: `${(c.boxes ?? []).map((b: { text?: string; translated?: string }) => `${b.text ?? ''} ${b.translated ?? ''}`).join('\n')}\n${c.explain?.question ?? ''} ${c.explain?.text ?? ''}` });
  for (const t of m.asks.values()) rows.push({ kind: 'ask', id: `ask:${t.id}`, at: num(t.createdAt), text: (t.turns ?? []).map((x: { question?: string; answer?: string }) => `${x.question ?? ''} ${x.answer ?? ''}`).join('\n') });
  return rows;
};

function snippet(text: string, q: string): string | undefined {
  const i = text.toLowerCase().indexOf(q);
  if (i < 0) return undefined;
  return clip(text.slice(Math.max(0, i - 60), i + q.length + 120).replace(/\s+/g, ' '), 200);
}

export const TOOLS: Tool[] = [
  tool('get_backup_status', 'クラウドバックアップの最終時刻、件数、含まれない情報を返す。最初に呼んで鮮度を確認する。', {}, (_a, m, now) => {
    const main = m.file.main ?? {};
    const counts = Object.fromEntries(Object.entries(main).map(([k, v]) => [k, v.length]));
    return {
      counts: { ...counts, fixes: m.fixes.length, overrides: m.file.timeline?.overrides?.length ?? 0, ops: m.ops.size, captionTexts: m.texts.size },
      photos: Object.keys(m.file.blobs ?? {}).filter((k) => !k.endsWith('/photoOriginal') && !k.includes('/blobs/handson/')).length,
      hiddenItems: m.items.filter((i) => i.hidden).length,
      hasHandson: m.file.handson !== undefined,
      notIncluded: ['最後のバックアップ以降の記録', 'ハンズオンの記録 (バックアップには入るが、この AI 連携では読めない)', '話してメモの未確定の下書き', '写真の画像データ (メタデータと説明文のみ)'],
      ageHours: Math.round(((now - num(m.file.createdAt)) / 3_600_000) * 10) / 10,
    };
  }),

  tool('list_days', '記録がある日 (ラスベガス時間) と、日ごとの種別ごとの件数。', {}, (_a, m) => {
    const days = new Map<string, Record<string, number>>();
    for (const i of m.items) {
      const d = days.get(i.day) ?? {};
      const k = i.kind === 'op' ? `op:${i.sub}` : i.kind;
      d[k] = (d[k] ?? 0) + 1;
      days.set(i.day, d);
    }
    return { days: [...days.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([day, counts]) => ({ day, counts })) };
  }),

  tool('get_day', 'その日 (ラスベガス時間) の時刻表。セッション、メモ、写真、カメラ、会話、字幕、質問、操作の項目を時刻順に。非表示にした項目も hidden:true の印付きで含む。', {
    day: DAYP, kinds: { type: 'array', items: { type: 'string' }, description: 'session memo photo cam conv ask op manual' }, includeHidden: { type: 'boolean' }, cursor: CURSOR,
  }, (a, m) => {
    const day = optDay(a, 'day');
    if (!day) throw new ArgError('day: required');
    const kinds = optKinds(a);
    const hid = optBool(a, 'includeHidden', true);
    const list = m.items.filter((i) => i.day === day && (hid || !i.hidden) && (!kinds || kinds.includes(i.kind) || (i.kind === 'op' && kinds.includes(`op:${i.sub}`))));
    const p = page(list.map(itemView), offsetOf(a), 100);
    const stays = new Map<string, { placeId: string; first: number; last: number; fixes: number }>();
    for (const f of m.fixes) {
      if (dayKey(num(f.ts)) !== day || !f.placeId) continue;
      const s = stays.get(f.placeId) ?? { placeId: f.placeId, first: num(f.ts), last: num(f.ts), fixes: 0 };
      s.last = num(f.ts); s.fixes++;
      stays.set(f.placeId, s);
    }
    return { day, total: list.length, items: p.rows, nextCursor: p.nextCursor, places: [...stays.values()].map((s) => ({ placeId: s.placeId, firstLV: laParts(s.first).time, lastLV: laParts(s.last).time, fixes: s.fixes })) };
  }),

  tool('search', 'メモ、写真の説明文、会話、字幕、カメラのOCR、質問履歴、報告書の本文を部分一致で検索する (大文字小文字は区別しない)。', {
    query: { type: 'string', maxLength: 200 }, kinds: { type: 'array', items: { type: 'string' }, description: 'memo photo session manual report conv captions cam ask' },
    from: DAYP, to: DAYP, limit: { type: 'integer', minimum: 1, maximum: 50 }, cursor: CURSOR,
  }, (a, m) => {
    const q = optStr(a, 'query', 200)?.trim().toLowerCase();
    if (!q) throw new ArgError('query: required');
    const kinds = optKinds(a); const from = optDay(a, 'from'); const to = optDay(a, 'to');
    const limit = optInt(a, 'limit', 1, 50, 20);
    const hits: Record<string, unknown>[] = [];
    for (const r of searchables(m)) {
      if (kinds && !kinds.includes(r.kind)) continue;
      const d = dayKey(r.at);
      if ((from && d < from) || (to && d > to)) continue;
      const s = snippet(r.text, q);
      if (s) hits.push({ kind: r.kind, id: r.id, day: d, ...timeFields(r.at), snippet: s });
    }
    hits.sort((x, y) => num(x.at) - num(y.at));
    const p = page(hits, offsetOf(a), limit);
    return { total: hits.length, hits: p.rows, nextCursor: p.nextCursor };
  }),

  tool('get_memo_report', 'メモ (報告書) の一覧、または id を指定してその本文と写真の説明文を時刻順に返す。AI報告書 output を含む。', {
    id: { type: 'string', description: '省略すると一覧' }, cursor: CURSOR,
  }, (a, m) => {
    const id = optId(a, 'id');
    if (!id) {
      const p = page(m.reports.map((r) => ({ id: r.id, title: clip(r.title, 200), createdAt: r.createdAt, updatedAt: r.updatedAt, entries: m.entriesByReport.get(String(r.id))?.length ?? 0, hasOutput: !!r.output })), offsetOf(a), 100);
      return { reports: p.rows, nextCursor: p.nextCursor };
    }
    const r = m.reports.find((x) => x.id === id);
    if (!r) throw new ArgError('report not found');
    const hidden = new Set(m.items.filter((i) => i.hidden).map((i) => i.id));
    const entries = (m.entriesByReport.get(id) ?? []).map((e) => ({
      id: e.id, kind: e.kind, ...timeFields(num(e.at)), text: e.text ? clip(e.text) : undefined, caption: e.caption ? clip(e.caption, 2000) : undefined,
      hasPhoto: e.kind === 'photo', hidden: hidden.has(`entry:${e.id}`) || undefined,
    }));
    const off = offsetOf(a);
    const p = page(entries, off, 200);
    return { id, title: clip(r.title, 200), createdAt: r.createdAt, updatedAt: r.updatedAt, output: off === 0 && r.output ? clip(r.output, 60_000) : undefined, entries: p.rows, nextCursor: p.nextCursor };
  }),

  tool('get_caption_run', '字幕セッションの一覧、または id を指定して英語と日本語の行を返す。本文は保存設定がONだったものだけ。', {
    id: { type: 'string', description: '操作ログの id (op:xxx の xxx または op:xxx)。省略すると一覧' }, cursor: CURSOR,
  }, (a, m) => {
    const raw = optId(a, 'id');
    if (!raw) {
      const runs = [...m.ops.values()].filter((o) => o.kind === 'captions').sort((x, y) => num(x.at) - num(y.at))
        .map((o) => ({ id: o.id, ...timeFields(num(o.at)), endLV: o.end ? laLabel(num(o.end)) : undefined, lines: o.data?.lines, hasText: m.texts.has(String(o.id)) }));
      const p = page(runs, offsetOf(a), 100);
      return { runs: p.rows, nextCursor: p.nextCursor };
    }
    const id = raw.replace(/^op:/, '');
    const op = m.ops.get(id); const t = m.texts.get(id);
    if (!op && !t) throw new ArgError('caption run not found');
    const lines = (t?.lines ?? []).map((l: { at?: number; en?: string; ja?: string }) => ({ atLV: laLabel(num(l.at)), en: clip(l.en, 2000), ja: clip(l.ja, 2000) }));
    const off = offsetOf(a);
    const p = page(lines, off, 500);
    return { id, ...timeFields(num(op?.at ?? t?.at)), hasText: !!t, summary: off === 0 ? t?.summary : undefined, lines: p.rows, totalLines: lines.length, nextCursor: p.nextCursor };
  }),

  tool('get_conversation', '会話履歴の一覧、または id を指定して原文と訳を時刻順に返す。', {
    id: { type: 'string', description: '省略すると一覧' }, cursor: CURSOR,
  }, (a, m) => {
    const id = optId(a, 'id')?.replace(/^conv:/, '');
    if (!id) {
      const rows = [...m.convs.values()].sort((x, y) => num(x.startedAt) - num(y.startedAt))
        .map((c) => ({ id: c.id, title: clip(c.title, 200), partner: clip(c.partner, 100), ...timeFields(num(c.startedAt)), lines: c.items?.length ?? 0 }));
      const p = page(rows, offsetOf(a), 100);
      return { conversations: p.rows, nextCursor: p.nextCursor };
    }
    const c = m.convs.get(id);
    if (!c) throw new ArgError('conversation not found');
    const lines = (c.items ?? []).map((x: { at?: number; lang?: string; original?: string; translated?: string }) => ({ atLV: laLabel(num(x.at)), lang: x.lang, original: clip(x.original, 2000), translated: clip(x.translated, 2000) }));
    const p = page(lines, offsetOf(a), 500);
    return { id, title: clip(c.title, 200), partner: clip(c.partner, 100), ...timeFields(num(c.startedAt)), lines: p.rows, totalLines: lines.length, nextCursor: p.nextCursor };
  }),

  tool('get_markdown_summary', 'ある日の記録をMarkdownにまとめて返す (セッション、メモ、写真の説明文、会話と字幕の件数)。AI報告書の下書きの材料。', {
    day: DAYP, cursor: CURSOR,
  }, (a, m) => {
    const day = optDay(a, 'day');
    if (!day) throw new ArgError('day: required');
    const lines = [`# ${day} (ラスベガス時間)`, ''];
    for (const i of m.items.filter((x) => x.day === day && !x.hidden)) {
      const t = laParts(i.start).time;
      if (i.kind === 'session') lines.push(`- ${t} セッション${i.status === 'attended' ? ' (参加)' : ' (予定)'}: ${clip(i.title, 200)}`);
      else if (i.kind === 'memo') lines.push(`- ${t} メモ: ${clip(i.text, 1000).replace(/\n+/g, ' ')}`);
      else if (i.kind === 'photo') lines.push(`- ${t} 写真: ${clip(i.title, 300)}`);
      else if (i.kind === 'conv') lines.push(`- ${t} 会話: ${clip(i.title, 200)}`);
      else if (i.kind === 'cam') lines.push(`- ${t} カメラ: ${clip(i.title, 200)}`);
      else if (i.kind === 'ask') lines.push(`- ${t} 質問: ${clip(i.title, 200)}`);
      else if (i.kind === 'op' && i.sub === 'captions') lines.push(`- ${t} ${i.title}`);
      else if (i.kind === 'manual') lines.push(`- ${t} ${clip(i.title, 200)}`);
    }
    const rows = lines.slice(2);
    const p = page(rows, offsetOf(a), 500);
    return { day, markdown: [...(offsetOf(a) === 0 ? lines.slice(0, 2) : []), ...p.rows].join('\n'), nextCursor: p.nextCursor };
  }),
];

/** Runs a tool and wraps the result for MCP; every result states the backup time. */
export function callTool(name: string, args: unknown, m: Model, now: number) {
  const t = TOOLS.find((x) => x.name === name);
  if (!t) return undefined;
  if (args !== undefined && (typeof args !== 'object' || args === null || Array.isArray(args))) throw new ArgError('arguments: object expected');
  const a = (args ?? {}) as Record<string, unknown>;
  for (const k of Object.keys(a)) if (!(k in t.inputSchema.properties)) throw new ArgError(`unknown argument: ${k}`);
  const result = {
    backupCreatedAt: iso(num(m.file.createdAt)),
    backupNote: 'これは最後のクラウドバックアップ時点の内容です。それ以降の記録は含まれません。',
    ...t.run(a, m, now),
  };
  let text = JSON.stringify(result);
  if (Buffer.byteLength(text) > MAX_RESPONSE_BYTES) text = JSON.stringify({ backupCreatedAt: result.backupCreatedAt, error: 'result too large; narrow the request' });
  return { content: [{ type: 'text', text }] };
}

export const toolList = () => TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } }));
