import { EXPORT_APP, EXPORT_SCHEMA, toShareItems, type ExportItem } from './timeline/export';
import { TIMELINE_SCHEMA_VERSION, type TimelineItem, type TimelineKind } from './timeline/types';

/**
 * 参照モード (Issue #35): 社員に見せるための共有スナップショット v2。Pure part (no AWS, no IndexedDB), used by
 * lib/share.ts (publish), views/TimelineShare.tsx (preview) and share/ShareApp.tsx (viewer, strict validation).
 *
 * The snapshot file keeps the Issue #4 shape (schema retranslate-timeline-export, version 1, `items`) and only ADDS a
 * `reference` block, so old readers that ignore unknown keys still work. Which kinds can ever be shared is decided here
 * and nowhere else: conversation, camera translation, ask threads, operation-log items, location fixes and the
 * handson DB are not in CATEGORY_KINDS, so no switch can put them in a snapshot.
 */
export const REF_VERSION = 2;

export type ShareCategory = 'sessions' | 'places' | 'photos' | 'memos' | 'summaries' | 'history' | 'captionText';
export type ShareCategories = Record<ShareCategory, boolean>;
export const CATEGORY_ORDER: ShareCategory[] = ['sessions', 'photos', 'memos', 'summaries', 'places', 'history', 'captionText'];
/** Categories whose text lives in `reference.extra`, not in `items`. Both are OFF by default and need an explicit confirmation to publish. */
export const EXTRA_CATEGORIES: ShareCategory[] = ['history', 'captionText'];
export const CATEGORY_LABEL: Record<ShareCategory, string> = {
  sessions: 'セッション', photos: '写真', memos: 'メモ', summaries: '字幕の要約',
  places: '滞在・移動 (位置記録から)',
  history: '会話の履歴 (文章のみ。相手の発言を含む)', captionText: '字幕の全文 (英語と日本語)',
};
/** Shorter names for the preview groups and the viewer-facing counts. */
export const CATEGORY_SHORT: Record<ShareCategory, string> = { sessions: 'セッション', photos: '写真', memos: 'メモ', summaries: '字幕の要約', places: '滞在・移動', history: '会話の履歴', captionText: '字幕の全文' };
/**
 * Safe defaults for a company-wide audience (review of Issue #35 phase 1): sessions (catalog data plus attendance),
 * photos (the owner reviews them in the preview) and caption summaries are on. Memos are free text written for
 * oneself, and stays/moves are derived from GPS location fixes (where and when the owner was), so both are OFF
 * until the owner switches them on. Manual "I was here" stays carry free text and follow the same switch.
 */
export const DEFAULT_CATEGORIES: ShareCategories = { sessions: true, photos: true, memos: false, summaries: true, places: false, history: false, captionText: false };

/** Timeline kinds each category may contain. Everything else is never shared in v2. */
export const CATEGORY_KINDS: Record<Exclude<ShareCategory, 'summaries' | 'history' | 'captionText'>, TimelineKind[]> = {
  sessions: ['session'], photos: ['photo'], memos: ['memo'], places: ['stay', 'move'],
};
/** Not shareable in this version, for the notice in the owner sheet. */
export const NEVER_SHARED = '位置情報の軌跡と座標、操作ログ、写真の元データ、ハンズオン、質問のやり取り、カメラ翻訳の写真、会話・字幕の音声と、字幕タブで撮った写真の字幕メモ (会話の履歴と字幕の全文は、スイッチを入れたときだけ入ります)';

export const MAX_TITLE = 80;
export const MAX_DESC = 400;
export const MIN_PASSCODE = 6;
export const MAX_PASSCODE = 64;
export const PBKDF2_ITER = 600_000;
export const MAX_SUMMARIES = 200;

export interface RefSummary { id: string; at: number; place?: string; sessionId?: string; overview: string; points: string[]; notes: string[] }
/** One line of a saved conversation (lib/history.ts ConvItem). */
export interface RefConvLine { at: number; lang: string; original: string; translated: string }
/** A conversation as published: text only (no partner name, no camera shots, no ask threads). `id` is the timeline item id (`conv:<id>`). */
export interface RefConv { id: string; startedAt: number; endedAt: number; title?: string; items: RefConvLine[] }
/** The full text of one caption run (op-log caption text row): English and Japanese lines. `id` is the captions timeline item id. */
export interface RefCaptionRun { id: string; at: number; sessionId?: string; lines: { at: number; en: string; ja: string }[] }
/** Pools loaded on the device, before the publish rules (filterHistory / filterCaptionText) are applied. */
export interface ShareExtraPool { history: RefConv[]; captionText: RefCaptionRun[] }
/** The opt-in text blocks inside `reference.extra`. Old viewers ignore the key (parseReference drops unknown keys). */
export interface ShareExtra { history?: RefConv[]; captionText?: RefCaptionRun[] }
export const MAX_EXTRA_LINES = 3000;
export const MAX_EXTRA_LINE_CHARS = 2000;
export const MAX_EXTRA_RUNS = 300;

export interface ReferenceBlock {
  v: typeof REF_VERSION;
  title: string;
  description: string;
  publishedAt: string;
  categories: ShareCategories;
  summaries: RefSummary[];
  extra?: ShareExtra;
}

/** Items a snapshot with these categories contains (before photos are attached). hidden and shareHidden are always out. */
export function selectShareItems(items: TimelineItem[], shareHiddenIds: ReadonlySet<string>, cats: ShareCategories): TimelineItem[] {
  const kinds = new Set<TimelineKind>();
  for (const k of Object.keys(CATEGORY_KINDS) as (keyof typeof CATEGORY_KINDS)[]) if (cats[k]) CATEGORY_KINDS[k].forEach((x) => kinds.add(x));
  return items.filter((i) => !i.hidden && !shareHiddenIds.has(i.id) && kinds.has(i.kind));
}

/**
 * Caption runs whose summary may be shared: the captions item is neither hidden nor shareHidden, the 字幕の要約
 * category is on, and the session it is attached to (sessionId) is itself shareable: found, not hidden, not
 * shareHidden, and the セッション category is on. A summary of a run inside a hidden session carries that session's
 * time and place, so it follows the session.
 */
export function summaryCandidates(items: TimelineItem[], shareHiddenIds: ReadonlySet<string>, cats: ShareCategories, flag: 'summaries' | 'captionText' = 'summaries'): TimelineItem[] {
  if (!cats[flag]) return [];
  const byId = new Map(items.map((i) => [i.id, i]));
  const sessions = items.filter((i) => i.kind === 'session');
  const blocked = (s: TimelineItem) => s.hidden || shareHiddenIds.has(s.id) || !cats.sessions;
  return items.filter((i) => {
    if (i.kind !== 'captions' || i.hidden || shareHiddenIds.has(i.id) || !i.ops?.[0]) return false;
    if (i.sessionId) {
      const parent = byId.get(i.sessionId);
      if (!parent || blocked(parent)) return false;
    }
    // Issue #38: a session the owner linked the run to (not a guess) follows the same rule even when the run is not
    // attached to it (a hidden session is never an attach target) or lies outside its time.
    if (i.linked && !i.linked.guess) {
      const chosen = byId.get(`session:${i.linked.session.eventId}`);
      if (chosen && blocked(chosen)) return false;
    }
    // buildTimeline attaches an item only to a session that is not hidden and, when both have a place, at the same
    // venue; a run during a hidden session (or one the owner detached) has no sessionId. Its time still falls inside
    // that session, so any session around the start of the run that is blocked also blocks the summary.
    return !sessions.some((s) => s.id !== i.sessionId && i.start >= s.start && i.start <= s.end && blocked(s));
  });
}

/** The published form of a saved caption summary: the place (derived from GPS fixes) only when 滞在・移動 is on. */
export function toRefSummary(it: TimelineItem, s: { overview: string; points: string[]; notes: string[] }, cats: ShareCategories): RefSummary {
  return {
    id: it.id, at: it.start, ...(it.placeName && cats.places ? { place: it.placeName } : {}), ...(it.sessionId ? { sessionId: it.sessionId } : {}),
    overview: s.overview, points: s.points, notes: s.notes,
  };
}

const CAPTION_PHOTO_CAPTION = /^字幕[:：]|^字幕タブで撮影$/;
/**
 * A photo taken in the 字幕 tab (lib/captionPhoto.ts saveCaptionPhoto): its caption is made by photoCaption() from the
 * newest subtitle line (`字幕: <text>`), i.e. what a speaker said. The entry has no separate marker field, so the
 * prefix photoCaption() writes is the only way to tell. A caption the owner retyped (no prefix) is theirs and stays.
 */
export const isCaptionPhoto = (i: Pick<TimelineItem, 'kind' | 'title' | 'text'>): boolean =>
  i.kind === 'photo' && [i.title, i.text].some((t) => !!t && CAPTION_PHOTO_CAPTION.test(t.trim()));

/**
 * What actually gets published for the selected items. Never publishes subtitle-derived text (caption photos get the
 * neutral title 「写真」), drops owner-state flags, drops the place of photos/memos when 滞在・移動 is off (it comes from GPS
 * fixes near the time), drops the `stay`/`location` evidence of sessions in that case, and drops a sessionId whose
 * session is not in the snapshot.
 */
export function sanitizeShareItems(selected: TimelineItem[], cats: ShareCategories): TimelineItem[] {
  const ids = new Set(selected.map((i) => i.id));
  return selected.map((i) => {
    const o: TimelineItem = { ...i };
    if (isCaptionPhoto(i)) { o.title = '写真'; delete o.text; }
    if (i.sessionId && !ids.has(i.sessionId)) delete o.sessionId;
    if (!cats.places) {
      if (i.kind !== 'session') { delete o.placeId; delete o.placeName; }
      o.evidence = i.evidence.filter((e) => e !== 'stay' && e !== 'location');
    }
    delete o.needsConfirm;
    return o;
  });
}

export interface ShareMeta { title: string; description: string; publishedAt: string; categories: ShareCategories; summaries: RefSummary[]; extra?: ShareExtraPool }

const clip = (t: string) => (t.length > MAX_EXTRA_LINE_CHARS ? t.slice(0, MAX_EXTRA_LINE_CHARS) : t);

/** 会話の履歴: only when the category is on, never a conversation whose timeline item is hidden or 共有に出さない (or missing). Text only. */
export function filterHistory(pool: RefConv[], items: TimelineItem[], shareHiddenIds: ReadonlySet<string>, cats: ShareCategories): RefConv[] {
  if (!cats.history) return [];
  const byId = new Map(items.map((i) => [i.id, i]));
  return pool
    .filter((c) => { const it = byId.get(c.id); return !!it && it.kind === 'conv' && !it.hidden && !shareHiddenIds.has(c.id); })
    .slice(0, MAX_EXTRA_RUNS)
    .map((c) => ({
      id: c.id, startedAt: c.startedAt, endedAt: c.endedAt, ...(c.title ? { title: c.title } : {}),
      items: c.items.slice(0, MAX_EXTRA_LINES).map((l) => ({ at: l.at, lang: l.lang, original: clip(l.original), translated: clip(l.translated) })),
    }))
    .sort((a, b) => a.startedAt - b.startedAt);
}

/** 字幕の全文: the runs summaries could be published for (same hidden / shareHidden / session rules), when the category is on. */
export function filterCaptionText(pool: RefCaptionRun[], items: TimelineItem[], shareHiddenIds: ReadonlySet<string>, cats: ShareCategories): RefCaptionRun[] {
  const ok = new Map(summaryCandidates(items, shareHiddenIds, cats, 'captionText').map((i) => [i.id, i]));
  return pool
    .filter((r) => ok.has(r.id) && r.lines.length > 0)
    .slice(0, MAX_EXTRA_RUNS)
    .map((r) => {
      const it = ok.get(r.id)!;
      return { id: r.id, at: it.start, ...(it.sessionId ? { sessionId: it.sessionId } : {}), lines: r.lines.slice(0, MAX_EXTRA_LINES).map((l) => ({ at: l.at, en: clip(l.en), ja: clip(l.ja) })) };
    })
    .sort((a, b) => a.at - b.at);
}

/** The whole snapshot file. Pure, so scripts/share-check.mjs can inspect exactly what publishShare uploads. */
export function buildShareFile(items: TimelineItem[], shareHiddenIds: ReadonlySet<string>, photos: Record<string, string>, meta: ShareMeta) {
  const selected = sanitizeShareItems(selectShareItems(items, shareHiddenIds, meta.categories), meta.categories);
  const exportItems: ExportItem[] = toShareItems(selected, meta.categories.photos ? photos : {}, shareHiddenIds);
  const reference: ReferenceBlock = {
    v: REF_VERSION, title: meta.title.trim(), description: meta.description.trim(), publishedAt: meta.publishedAt, categories: meta.categories,
    summaries: meta.categories.summaries ? meta.summaries : [],
  };
  if (meta.categories.history || meta.categories.captionText) {
    const extra: ShareExtra = {};
    if (meta.categories.history) extra.history = filterHistory(meta.extra?.history ?? [], items, shareHiddenIds, meta.categories);
    if (meta.categories.captionText) extra.captionText = filterCaptionText(meta.extra?.captionText ?? [], items, shareHiddenIds, meta.categories);
    reference.extra = extra;
  }
  return {
    app: EXPORT_APP, schema: EXPORT_SCHEMA, version: TIMELINE_SCHEMA_VERSION, exportedAt: meta.publishedAt, timezone: 'America/Los_Angeles' as const,
    items: exportItems, reference,
  };
}

/** One row of the owner's preview: exactly one published item (or summary), with the title as it will be published. */
export interface PreviewEntry { id: string; cat: ShareCategory; start: number; title: string; text?: string; points?: string[]; notes?: string[]; lines?: string[]; excluded: boolean; photo: boolean }

/** Every item the enabled categories could publish, in time order, with `excluded` for 共有に出さない ones. */
export function previewEntries(items: TimelineItem[], shareHiddenIds: ReadonlySet<string>, cats: ShareCategories, photoIds: ReadonlySet<string>, pool: RefSummary[], extra?: ShareExtraPool): PreviewEntry[] {
  const candidates = sanitizeShareItems(selectShareItems(items, new Set(), cats), cats);
  const catOf = (k: TimelineKind): ShareCategory => (k === 'session' ? 'sessions' : k === 'photo' ? 'photos' : k === 'memo' ? 'memos' : 'places');
  const out: PreviewEntry[] = candidates.map((i) => ({
    id: i.id, cat: catOf(i.kind), start: i.start, title: i.title, ...(i.text && i.kind !== 'photo' ? { text: i.text } : {}),
    excluded: shareHiddenIds.has(i.id), photo: cats.photos && i.kind === 'photo' && photoIds.has(i.id),
  }));
  // A summary is published only when it passes the same rules with the real shareHidden set (including the session
  // around it); the others are listed as excluded so the preview equals the publish.
  const published = new Set(filterSummaries(pool, items, shareHiddenIds, cats).map((s) => s.id));
  for (const s of filterSummaries(pool, items, new Set(), cats)) {
    out.push({ id: s.id, cat: 'summaries', start: s.at, title: s.overview, ...(s.points.length ? { points: s.points } : {}), ...(s.notes.length ? { notes: s.notes } : {}), excluded: !published.has(s.id), photo: false });
  }
  if (extra) {
    const pubH = new Set(filterHistory(extra.history, items, shareHiddenIds, cats).map((c) => c.id));
    for (const c of filterHistory(extra.history, items, new Set(), cats)) {
      out.push({ id: c.id, cat: 'history', start: c.startedAt, title: c.title || '会話', lines: c.items.map((l) => `${l.original} / ${l.translated}`), excluded: !pubH.has(c.id), photo: false });
    }
    const pubC = new Set(filterCaptionText(extra.captionText, items, shareHiddenIds, cats).map((c) => c.id));
    for (const r of filterCaptionText(extra.captionText, items, new Set(), cats)) {
      out.push({ id: r.id, cat: 'captionText', start: r.at, title: `字幕の全文 (${r.lines.length}行)`, lines: r.lines.map((l) => `${l.en} / ${l.ja}`), excluded: !pubC.has(r.id), photo: false });
    }
  }
  return out.sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : 1));
}

/** Applies the publish rules (summaryCandidates, place stripping) to a pool of saved summaries (id = captions item id). */
export function filterSummaries(pool: RefSummary[], items: TimelineItem[], shareHiddenIds: ReadonlySet<string>, cats: ShareCategories): RefSummary[] {
  const byId = new Map(items.map((i) => [i.id, i]));
  const ok = new Set(summaryCandidates(items, shareHiddenIds, cats).map((i) => i.id));
  return pool.filter((s) => ok.has(s.id)).map((s) => toRefSummary(byId.get(s.id)!, s, cats)).sort((a, b) => a.at - b.at);
}

export interface PreviewCounts { sessions: number; photos: number; memos: number; summaries: number; places: number; hiddenExcluded: number; history?: number; captionText?: number }

/** `photoIds`: ids of selected items that have a photo blob. `summaryCount`: summaries that exist for the candidates. */
export function previewCounts(items: TimelineItem[], shareHiddenIds: ReadonlySet<string>, cats: ShareCategories, photoIds: ReadonlySet<string>, summaryCount: number, extra?: ShareExtraPool): PreviewCounts {
  const sel = selectShareItems(items, shareHiddenIds, cats);
  const n = (k: TimelineKind) => sel.filter((i) => i.kind === k).length;
  return {
    sessions: n('session'),
    photos: cats.photos ? sel.filter((i) => photoIds.has(i.id)).length : 0,
    memos: n('memo'),
    summaries: cats.summaries ? summaryCount : 0,
    places: sel.filter((i) => i.kind === 'stay' || i.kind === 'move').length,
    hiddenExcluded: shareHiddenIds.size,
    ...(cats.history ? { history: filterHistory(extra?.history ?? [], items, shareHiddenIds, cats).length } : {}),
    ...(cats.captionText ? { captionText: filterCaptionText(extra?.captionText ?? [], items, shareHiddenIds, cats).length } : {}),
  };
}

export function previewText(c: PreviewCounts): string {
  const parts = [`${c.sessions}件のセッション`, `${c.photos}枚の写真`, `${c.memos}件のメモ`, `${c.summaries}件の字幕の要約`, `${c.places}件の滞在・移動`];
  if (c.history !== undefined) parts.push(`${c.history}件の会話の履歴`);
  if (c.captionText !== undefined) parts.push(`${c.captionText}件の字幕の全文`);
  return `この内容が共有されます: ${parts.join('、')}`;
}

// ---------- passcode (PBKDF2 via WebCrypto here, verified with node:crypto in the Lambda: same parameters) ----------
const hex = (b: ArrayBuffer | Uint8Array) => [...new Uint8Array(b instanceof Uint8Array ? b.buffer : b)].map((x) => x.toString(16).padStart(2, '0')).join('');

export async function hashPasscode(code: string): Promise<{ salt: string; hash: string; iter: number }> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(code), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PBKDF2_ITER }, key, 256);
  return { salt: hex(salt), hash: hex(bits), iter: PBKDF2_ITER };
}

export const passcodeError = (code: string): string | null =>
  code.length < MIN_PASSCODE ? `パスコードは ${MIN_PASSCODE} 文字以上にしてください` : code.length > MAX_PASSCODE ? `パスコードは ${MAX_PASSCODE} 文字以内にしてください` : null;

// ---------- viewer side: strict validation of the untrusted `reference` block ----------
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').slice(0, max) : '');
const strs = (v: unknown, n: number, max: number): string[] => (Array.isArray(v) ? v.slice(0, n).map((x) => str(x, max)).filter(Boolean) : []);

/** Returns null for a v1 file (no block) or a malformed block. Unknown keys are dropped: `extra` (history text, caption full text,
 * read by AI tools through the Markdown link) is deliberately NOT shown by this viewer. */
export function parseReference(raw: unknown): ReferenceBlock | null {
  if (!isObj(raw) || !isObj(raw.reference)) return null;
  const r = raw.reference;
  if (r.v !== REF_VERSION) return null;
  const c = isObj(r.categories) ? r.categories : {};
  const categories = Object.fromEntries(CATEGORY_ORDER.map((k) => [k, c[k] === true])) as ShareCategories;
  const summaries: RefSummary[] = [];
  if (Array.isArray(r.summaries)) {
    for (const s of r.summaries.slice(0, MAX_SUMMARIES)) {
      if (!isObj(s)) continue;
      const id = str(s.id, 160);
      const overview = str(s.overview, 600);
      const at = typeof s.at === 'number' && Number.isFinite(s.at) ? s.at : NaN;
      if (!id || !overview || Number.isNaN(at)) continue;
      const out: RefSummary = { id, at, overview, points: strs(s.points, 7, 120), notes: strs(s.notes, 6, 120) };
      const place = str(s.place, 120);
      const sessionId = str(s.sessionId, 160);
      if (place) out.place = place;
      if (sessionId) out.sessionId = sessionId;
      summaries.push(out);
    }
  }
  const published = str(r.publishedAt, 40);
  return { v: REF_VERSION, title: str(r.title, MAX_TITLE), description: str(r.description, MAX_DESC), publishedAt: Number.isNaN(Date.parse(published)) ? '' : published, categories, summaries };
}
