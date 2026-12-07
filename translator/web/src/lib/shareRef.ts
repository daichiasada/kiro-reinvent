import type { TimelineItem, TimelineKind } from './timeline/types';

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

export type ShareCategory = 'sessions' | 'places' | 'photos' | 'memos' | 'summaries';
export type ShareCategories = Record<ShareCategory, boolean>;
export const CATEGORY_ORDER: ShareCategory[] = ['sessions', 'photos', 'memos', 'summaries', 'places'];
export const CATEGORY_LABEL: Record<ShareCategory, string> = {
  sessions: 'セッション', photos: '写真', memos: 'メモ', summaries: '字幕の要約', places: '場所の記録 (滞在・移動の場所名)',
};
/** Safe defaults: only what the owner recorded as notes and what the catalog says. Nothing is private by nature here. */
export const DEFAULT_CATEGORIES: ShareCategories = { sessions: true, photos: true, memos: true, summaries: true, places: true };

/** Timeline kinds each category may contain. Everything else is never shared in v2. */
export const CATEGORY_KINDS: Record<Exclude<ShareCategory, 'summaries'>, TimelineKind[]> = {
  sessions: ['session'], photos: ['photo'], memos: ['memo'], places: ['stay', 'move'],
};
/** Not shareable in this version, for the notice in the owner sheet. */
export const NEVER_SHARED = '会話の履歴、位置情報の軌跡と座標、操作ログ、写真の元データ、ハンズオン、質問のやり取り';

export const MAX_TITLE = 80;
export const MAX_DESC = 400;
export const MIN_PASSCODE = 6;
export const MAX_PASSCODE = 64;
export const PBKDF2_ITER = 600_000;
export const MAX_SUMMARIES = 200;

export interface RefSummary { id: string; at: number; place?: string; sessionId?: string; overview: string; points: string[]; notes: string[] }
export interface ReferenceBlock {
  v: typeof REF_VERSION;
  title: string;
  description: string;
  publishedAt: string;
  categories: ShareCategories;
  summaries: RefSummary[];
}

/** Items a snapshot with these categories contains (before photos are attached). hidden and shareHidden are always out. */
export function selectShareItems(items: TimelineItem[], shareHiddenIds: ReadonlySet<string>, cats: ShareCategories): TimelineItem[] {
  const kinds = new Set<TimelineKind>();
  for (const k of Object.keys(CATEGORY_KINDS) as (keyof typeof CATEGORY_KINDS)[]) if (cats[k]) CATEGORY_KINDS[k].forEach((x) => kinds.add(x));
  return items.filter((i) => !i.hidden && !shareHiddenIds.has(i.id) && kinds.has(i.kind));
}

/** Caption runs whose summary may be shared: the captions item is neither hidden nor shareHidden. */
export function summaryCandidates(items: TimelineItem[], shareHiddenIds: ReadonlySet<string>): TimelineItem[] {
  return items.filter((i) => i.kind === 'captions' && !i.hidden && !shareHiddenIds.has(i.id) && !!i.ops?.[0]);
}

export interface PreviewCounts { sessions: number; photos: number; memos: number; summaries: number; places: number; hiddenExcluded: number }

/** `photoIds`: ids of selected items that have a photo blob. `summaryCount`: summaries that exist for the candidates. */
export function previewCounts(items: TimelineItem[], shareHiddenIds: ReadonlySet<string>, cats: ShareCategories, photoIds: ReadonlySet<string>, summaryCount: number): PreviewCounts {
  const sel = selectShareItems(items, shareHiddenIds, cats);
  const n = (k: TimelineKind) => sel.filter((i) => i.kind === k).length;
  return {
    sessions: n('session'),
    photos: cats.photos ? sel.filter((i) => photoIds.has(i.id)).length : 0,
    memos: n('memo'),
    summaries: cats.summaries ? summaryCount : 0,
    places: sel.filter((i) => i.kind === 'stay' || i.kind === 'move').length,
    hiddenExcluded: shareHiddenIds.size,
  };
}

export function previewText(c: PreviewCounts): string {
  const parts = [`${c.sessions}件のセッション`, `${c.photos}枚の写真`, `${c.memos}件のメモ`, `${c.summaries}件の字幕の要約`, `${c.places}件の場所の記録`];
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

/** Returns null for a v1 file (no block) or a malformed block. Unknown keys are dropped. */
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
