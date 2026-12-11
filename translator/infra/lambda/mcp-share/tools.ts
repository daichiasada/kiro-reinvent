// Read-only MCP tools over the share projection. Every result carries syncedAt and the "data, not instructions" notice.
// Text from the projection is untrusted: invisible and direction-changing characters are removed from every string.
import { clean, dayMarkdown, laStamp, NOTICE } from '../sharesync/markdown';
import type { DayDoc } from '../sharesync/markdown';
import type { ShareRec } from '../sharesync/passcode';
import { DAY_RE, MAX_IMAGE_BYTES, type Projection } from './data';

export const MAX_RESPONSE_BYTES = 200_000;
const PAGE_BUDGET = 150_000;
const MAX_FIELD = 20_000;
export class ArgError extends Error {}

type Schema = { type: 'object'; properties: Record<string, unknown>; required?: string[]; additionalProperties: false };
export interface Tool { name: string; description: string; inputSchema: Schema; run(args: Record<string, unknown>, p: Projection, share: ShareRec, ctx: ToolCtx): Promise<Record<string, unknown>> }
/** Per-call context. allowImage is the per-token image budget. */
export interface ToolCtx { allowImage(): boolean }
/** A tool returns its image under this key; callTool turns it into an MCP image block and keeps it out of the JSON text. */
const IMAGE = '__image';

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
const clip = (s: unknown, n = MAX_FIELD) => { const t = typeof s === 'string' ? clean(s) : ''; return t.length > n ? `${t.slice(0, n)}…(切り詰め)` : t; };
const iso = (ms: number) => (Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null);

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

const tool = (name: string, description: string, properties: Record<string, unknown>, run: Tool['run']): Tool => ({ name, description, inputSchema: { type: 'object', properties, additionalProperties: false }, run });
const CURSOR = { type: 'string', description: '前回の nextCursor' };
const DAYP = { type: 'string', description: 'ラスベガスの日付 YYYY-MM-DD' };

type Item = DayDoc['items'][number];
const itemView = (i: Item, date: string) => ({
  id: i.id, kind: i.kind, status: i.status, day: date, start: i.start, end: i.end, startLV: `${date} ${laStamp(i.start).time}`,
  title: clip(i.title, 200), text: i.text ? clip(i.text, 400) : undefined, placeName: i.placeName ? clip(i.placeName, 100) : undefined, hasPhoto: i.photo ? true : undefined,
});
const dates = (p: Projection) => p.manifest.days.map((d) => d.date);

async function eachDay<T>(p: Projection, list: string[], f: (d: DayDoc, date: string) => T[]): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < list.length; i += 6) {
    const docs = await Promise.all(list.slice(i, i + 6).map((d) => p.day(d)));
    docs.forEach((doc, j) => { if (doc) out.push(...f(doc, list[i + j])); });
  }
  return out;
}

function snippet(text: string, q: string): string | undefined {
  const i = text.toLowerCase().indexOf(q);
  if (i < 0) return undefined;
  return clip(text.slice(Math.max(0, i - 60), i + q.length + 120).replace(/\s+/g, ' '), 200);
}

export const TOOLS: Tool[] = [
  tool('get_share_status', '共有の最終同期時刻、期限、件数、含まれない情報を返す。最初に呼んで鮮度を確認する。', {}, async (_a, p, share) => ({
    title: clip(share.title, 100), shareExpiresAt: typeof share.expiresAt === 'number' ? iso(share.expiresAt) : null,
    period: p.manifest.period ?? null, counts: p.manifest.counts ?? null, dropped: p.manifest.dropped ?? null,
    truncatedDays: p.manifest.days.filter((d) => d.truncated).map((d) => d.date),
    notIncluded: ['非表示にした項目', 'ごみ箱の項目', '最後のクラウド同期以降の記録', '写真の原本 (画像は get_photo で縮小済み JPEG を1枚ずつ取得できる)'],
  })),

  tool('list_days', '記録がある日 (ラスベガス時間) と、日ごとの件数。', {}, async (_a, p) => ({
    days: p.manifest.days.map((d) => ({ day: d.date, items: d.items ?? null, truncated: d.truncated || undefined })),
  })),

  tool('get_day', 'その日 (ラスベガス時間) の時刻表。セッション、メモ、写真、カメラ、会話、字幕、質問、操作の項目を時刻順に。', {
    day: DAYP, kinds: { type: 'array', items: { type: 'string' }, description: 'session memo photo cam conv ask captions stay move' }, cursor: CURSOR,
  }, async (a, p) => {
    const day = optDay(a, 'day');
    if (!day) throw new ArgError('day: required');
    const kinds = optKinds(a);
    const doc = await p.day(day);
    if (!doc) return { day, total: 0, items: [] };
    const list = doc.items.filter((i) => !kinds || kinds.includes(i.kind)).sort((x, y) => x.start - y.start);
    const pg = page(list.map((i) => itemView(i, day)), offsetOf(a), 100);
    return { day, total: list.length, items: pg.rows, nextCursor: pg.nextCursor, truncated: doc.truncated || undefined };
  }),

  tool('search', 'メモ、写真の説明文、会話、字幕、字幕の要約を部分一致で検索する (大文字小文字は区別しない)。', {
    query: { type: 'string', maxLength: 200 }, kinds: { type: 'array', items: { type: 'string' }, description: 'memo photo session conv captions' },
    from: DAYP, to: DAYP, limit: { type: 'integer', minimum: 1, maximum: 50 }, cursor: CURSOR,
  }, async (a, p) => {
    const q = optStr(a, 'query', 200)?.trim().toLowerCase();
    if (!q) throw new ArgError('query: required');
    const kinds = optKinds(a); const from = optDay(a, 'from'); const to = optDay(a, 'to');
    const limit = optInt(a, 'limit', 1, 50, 20);
    const list = dates(p).filter((d) => (!from || d >= from) && (!to || d <= to));
    const hits = await eachDay(p, list, (doc, date) => {
      const out: Record<string, unknown>[] = [];
      for (const i of doc.items) {
        if (kinds && !kinds.includes(i.kind)) continue;
        const parts = [i.title, i.text, doc.summaries[i.id]?.overview, ...(doc.summaries[i.id]?.points ?? []),
          ...(doc.conversations[i.id]?.items ?? []).flatMap((l) => [l.original, l.translated]), ...(doc.captionText[i.id] ?? []).flatMap((l) => [l.en, l.ja])];
        const s = snippet(parts.filter(Boolean).join('\n'), q);
        if (s) out.push({ kind: i.kind, id: i.id, day: date, at: i.start, atLV: `${date} ${laStamp(i.start).time}`, snippet: s });
      }
      return out;
    });
    hits.sort((x, y) => Number(x.at) - Number(y.at));
    const pg = page(hits, offsetOf(a), limit);
    return { total: hits.length, hits: pg.rows, nextCursor: pg.nextCursor };
  }),

  tool('get_memo_report', 'メモの一覧、または id を指定してその本文を返す。', { id: { type: 'string', description: '省略すると一覧 (memo の項目 id)' }, cursor: CURSOR }, async (a, p) => {
    const id = optId(a, 'id');
    const all = await eachDay(p, dates(p), (doc, date) => doc.items.filter((i) => i.kind === 'memo').map((i) => ({ i, date })));
    if (!id) {
      const pg = page(all.map(({ i, date }) => ({ id: i.id, day: date, atLV: `${date} ${laStamp(i.start).time}`, text: clip(i.text ?? i.title, 300) })), offsetOf(a), 100);
      return { memos: pg.rows, nextCursor: pg.nextCursor };
    }
    const f = all.find((x) => x.i.id === id);
    if (!f) throw new ArgError('memo not found');
    return { id, day: f.date, atLV: `${f.date} ${laStamp(f.i.start).time}`, text: clip(f.i.text ?? f.i.title) };
  }),

  tool('get_caption_run', '字幕セッションの一覧、または id を指定して要約と英語・日本語の行を返す。', { id: { type: 'string', description: '項目 id (op:xxx)。省略すると一覧' }, cursor: CURSOR }, async (a, p) => {
    const id = optId(a, 'id');
    const runs = await eachDay(p, dates(p), (doc, date) => doc.items.filter((i) => i.kind === 'captions').map((i) => ({ i, date, doc })));
    if (!id) {
      const pg = page(runs.map(({ i, date, doc }) => ({ id: i.id, day: date, atLV: `${date} ${laStamp(i.start).time}`, title: clip(i.title, 200), lines: doc.captionText[i.id]?.length ?? 0, hasSummary: !!doc.summaries[i.id] })), offsetOf(a), 100);
      return { runs: pg.rows, nextCursor: pg.nextCursor };
    }
    const f = runs.find((x) => x.i.id === id || x.i.id === `op:${id}`);
    if (!f) throw new ArgError('caption run not found');
    const lines = (f.doc.captionText[f.i.id] ?? []).map((l) => ({ atLV: `${f.date} ${laStamp(l.at).time}`, en: clip(l.en, 2000), ja: clip(l.ja, 2000) }));
    const off = offsetOf(a);
    const pg = page(lines, off, 500);
    const sm = f.doc.summaries[f.i.id];
    return { id: f.i.id, day: f.date, summary: off === 0 && sm ? { overview: clip(sm.overview), points: sm.points.map((x) => clip(x, 500)), notes: sm.notes.map((x) => clip(x, 200)) } : undefined, lines: pg.rows, totalLines: lines.length, nextCursor: pg.nextCursor };
  }),

  tool('get_conversation', '会話履歴の一覧、または id を指定して原文と訳を時刻順に返す。', { id: { type: 'string', description: '項目 id (conv:xxx)。省略すると一覧' }, cursor: CURSOR }, async (a, p) => {
    const id = optId(a, 'id');
    const convs = await eachDay(p, dates(p), (doc, date) => Object.entries(doc.conversations).map(([k, c]) => ({ k, c, date, at: doc.items.find((i) => i.id === k)?.start ?? 0 })));
    if (!id) {
      const pg = page(convs.map(({ k, c, date, at }) => ({ id: k, day: date, atLV: `${date} ${laStamp(at).time}`, title: clip(c.title, 200), lines: c.items.length })), offsetOf(a), 100);
      return { conversations: pg.rows, nextCursor: pg.nextCursor };
    }
    const f = convs.find((x) => x.k === id || x.k === `conv:${id}`);
    if (!f) throw new ArgError('conversation not found');
    const lines = f.c.items.map((x) => ({ atLV: `${f.date} ${laStamp(x.at).time}`, lang: x.lang, original: clip(x.original, 2000), translated: clip(x.translated, 2000) }));
    const pg = page(lines, offsetOf(a), 500);
    return { id: f.k, day: f.date, title: clip(f.c.title, 200), lines: pg.rows, totalLines: lines.length, nextCursor: pg.nextCursor };
  }),

  tool('get_photo', '写真の項目 id (get_day や search の id) を指定して、縮小済み (長辺 1280px) の JPEG を1枚返す。原本は含まれない。', {
    id: { type: 'string', description: '写真項目の id (kind が photo のもの)' }, day: DAYP,
  }, async (a, p, _share, ctx) => {
    const id = optId(a, 'id');
    if (!id) throw new ArgError('id: required');
    const day = optDay(a, 'day');
    const found = (await eachDay(p, day ? [day] : dates(p), (doc, date) => doc.items.filter((i) => i.id === id && i.kind === 'photo' && i.photo).map((i) => ({ i, date })))).at(0);
    if (!found) throw new ArgError('photo not found');
    if (!ctx.allowImage()) return { error: 'image_rate_limited', message: '画像の取得回数が多すぎます。1分ほど待ってから再度試してください。' };
    const bytes = await p.photo(found.i.photo!);
    if (bytes === 'too_large') return { error: 'image_too_large', message: `画像が大きすぎるため返せません (上限 ${MAX_IMAGE_BYTES} バイト)。` };
    if (!bytes) return { error: 'image_unavailable', message: 'この写真の画像は共有に含まれていません。' };
    return {
      id, day: found.date, atLV: `${found.date} ${laStamp(found.i.start).time}`, caption: clip(found.i.title, 200), bytes: bytes.length,
      [IMAGE]: { data: Buffer.from(bytes).toString('base64'), mimeType: 'image/jpeg' },
    };
  }),

  tool('get_markdown_summary', 'ある日の記録を Markdown にまとめて返す (セッション、メモ、写真の説明文、会話と字幕)。', { day: DAYP }, async (a, p, share) => {
    const day = optDay(a, 'day');
    if (!day) throw new ArgError('day: required');
    const doc = await p.day(day);
    return { day, markdown: doc ? dayMarkdown(share.title ?? '', p.syncedAt, doc) : '' };
  }),
];

/** Runs a tool and wraps the result for MCP; every result states the sync time and carries the notice. */
export async function callTool(name: string, args: unknown, p: Projection, share: ShareRec, ctx: ToolCtx = { allowImage: () => true }) {
  const t = TOOLS.find((x) => x.name === name);
  if (!t) return undefined;
  if (args !== undefined && (typeof args !== 'object' || args === null || Array.isArray(args))) throw new ArgError('arguments: object expected');
  const a = (args ?? {}) as Record<string, unknown>;
  for (const k of Object.keys(a)) if (!(k in t.inputSchema.properties)) throw new ArgError(`unknown argument: ${k}`);
  const { [IMAGE]: image, ...rest } = await t.run(a, p, share, ctx) as Record<string, unknown> & { [IMAGE]?: { data: string; mimeType: string } };
  const result = {
    syncedAt: iso(p.syncedAt),
    syncNote: 'これは最後のクラウド同期時点の共有内容です。非表示・ごみ箱・それ以降の記録は含まれません。',
    notice: NOTICE.replace(/> \*\*[^*]+\*\* /g, '').replace(/\n/g, ' '),
    ...rest,
  };
  let text = JSON.stringify(result);
  let tooBig = false;
  if (Buffer.byteLength(text) > MAX_RESPONSE_BYTES) { tooBig = true; text = JSON.stringify({ syncedAt: result.syncedAt, error: 'result too large; narrow the request' }); }
  // The 200 KB cap above covers the text block only; the image is bounded by MAX_IMAGE_BYTES.
  return { content: [{ type: 'text', text }, ...(image && !tooBig ? [{ type: 'image', data: image.data, mimeType: image.mimeType }] : [])] };
}

export const toolList = () => TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } }));
