// re:Invent venue/event knowledge for the 質問 pipeline: a small bundled index (infra/scripts/venue-pack/build.mjs),
// lexical search, booth-meet-up clarification and the fixed notes appended to venue answers.
// Why a bundled index and not a Bedrock KB: ASK_ARCHITECTURE.md.
import venueIndex from './venue-index.json';

export interface VenueDoc {
  id: string;
  title: string;
  url: string;
  venue: string;
  kind: string;
  text: string;
}
export interface VenueIndex {
  retrieved: string;
  docs: VenueDoc[];
  exhibitors: string[];
}
export interface VenueHit {
  doc: VenueDoc;
  score: number;
}

export const VENUE: VenueIndex = venueIndex as VenueIndex;
/** Exact URLs of the ingested venue docs. Nothing else is accepted as a venue source. */
export const VENUE_URLS: ReadonlySet<string> = new Set(VENUE.docs.map((d) => d.url));
export const VENUE_RESULTS = 5;

export function venueUrlAllowed(url: string): boolean {
  return VENUE_URLS.has(url);
}

// ---------- tokenizer: ASCII words + CJK character bigrams (docs carry JA/EN synonyms) ----------
const STOP = new Set(['です', 'ます', 'ませ', 'ください', 'たい', 'どこ', 'こと', 'ので', 'から', 'まで', 'です。', 'して', 'する', 'した', 'いま', 'ます。']);
const ASCII_STOP = new Set(['the', 'is', 'are', 'of', 'to', 'in', 'at', 'for', 'and', 'what', 'where', 'how', 'do', 'does', 'can', 'on', 'a', 'an', 'i']);

export function tokens(text: string): string[] {
  const t = text.normalize('NFKC').toLowerCase();
  const out: string[] = [];
  for (const w of t.match(/[a-z0-9][a-z0-9:'-]*/g) ?? []) if (w.length >= 2 && !ASCII_STOP.has(w)) out.push(w);
  for (const run of t.match(/[\u3040-\u30ff\u3400-\u9fff\u30fc]+/g) ?? []) {
    if (run.length === 1) continue;
    for (let i = 0; i < run.length - 1; i++) {
      const bi = run.slice(i, i + 2);
      if (!STOP.has(bi)) out.push(bi);
    }
  }
  return out;
}

interface Prepared {
  doc: VenueDoc;
  tf: Map<string, number>;
  len: number;
}
let prepared: { docs: Prepared[]; idf: Map<string, number>; avg: number } | undefined;

function prepare() {
  if (prepared) return prepared;
  const docs: Prepared[] = VENUE.docs.map((doc) => {
    const toks = tokens(`${doc.title} ${doc.title} ${doc.text}`);
    const tf = new Map<string, number>();
    for (const t of toks) tf.set(t, (tf.get(t) ?? 0) + 1);
    return { doc, tf, len: toks.length };
  });
  const df = new Map<string, number>();
  for (const d of docs) for (const t of d.tf.keys()) df.set(t, (df.get(t) ?? 0) + 1);
  const idf = new Map<string, number>();
  for (const [t, n] of df) idf.set(t, Math.log(1 + (docs.length - n + 0.5) / (n + 0.5)));
  prepared = { docs, idf, avg: docs.reduce((s, d) => s + d.len, 0) / Math.max(1, docs.length) };
  return prepared;
}

/** BM25 over the venue docs. `queries` are the question and its rewrites (JA and EN). */
export function searchVenue(queries: string[], limit = VENUE_RESULTS): VenueHit[] {
  const p = prepare();
  const q = new Set(queries.flatMap(tokens));
  const k1 = 1.4;
  const b = 0.6;
  const hits: VenueHit[] = [];
  for (const d of p.docs) {
    let score = 0;
    for (const t of q) {
      const f = d.tf.get(t);
      if (!f) continue;
      score += (p.idf.get(t) ?? 0) * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * d.len) / p.avg)));
    }
    if (score > 0) hits.push({ doc: d.doc, score });
  }
  return hits.sort((a, c) => c.score - a.score).slice(0, limit);
}

// ---------- intent ----------
// Specific words: venue intent on their own.
const VENUE_WORDS =
  /会場|ブース|booth|\bexpo\b|エキスポ|待ち合わせ|待合せ|合流|集合|落ち合|シャトル|shuttle|モノレール|monorail|venetian|ベネチアン|ヴェネチアン|wynn|ウィン|encore|アンコール|caesars|シーザーズ|mgm|キーノート|基調講演|keynote|re:play|レセプション|ハッピーアワー|ラスベガス|las vegas|aws events|イベントアプリ|re:?invent.{0,6}アプリ|公式アプリ|content hub|re:?invent.*(日程|スケジュール|何時|場所|開催|いつ|どこ)|(日程|スケジュール|開場|開催場所)/i;
// Generic words (also common in technical questions, e.g. ネットワーキング, 受付キュー, ヘルプデスク): venue intent only together with an event co-signal.
const GENERIC_WORDS = /展示|バッジ|badge|受付|ヘルプデスク|help ?desk|ホテル|ショーケース|showcase|ネットワーキング|キャンパス|campus/i;
const EVENT_SIGNAL = /re:?invent|リインベント|\bexpo\b|エキスポ|会場|ブース|booth|ラスベガス|las vegas|venetian|ベネチアン|ヴェネチアン|caesars|シーザーズ|wynn|ウィン|mgm|encore|アンコール|aws events|イベント|参加者|カンファレンス|conference/i;
const MEET_WORDS = /待ち合わせ|待合せ|合流|集合|落ち合|会いたい|会う|会え|meet/i;
const BOOTH_WORDS = /ブース|booth/i;

/** True when the question is about the venues, Expo, transport, badges or the week's schedule. */
export function venueIntent(...texts: string[]): boolean {
  if (texts.some((t) => VENUE_WORDS.test(t))) return true;
  return texts.some((t) => GENERIC_WORDS.test(t)) && texts.some((t) => EVENT_SIGNAL.test(t));
}
export function meetIntent(question: string): boolean {
  return MEET_WORDS.test(question);
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
let exhibitorRes: RegExp[] | undefined;
function exhibitorMentioned(text: string): boolean {
  // Short names are ordinary words in other casing (Port, Echo, Felt, Maze, Glow): they must be written as listed. Longer names match in any case.
  exhibitorRes ??= [
    [VENUE.exhibitors.filter((n) => n.length >= 3 && n.length <= 5), ''],
    [VENUE.exhibitors.filter((n) => n.length >= 6), 'i'],
  ].map(([names, flags]) => new RegExp(`(?<![A-Za-z0-9])(?:${(names as string[]).map(escapeRe).join('|') || '(?!)'})(?![A-Za-z0-9])`, flags as string));
  return exhibitorRes.some((re) => re.test(text));
}
function bareBoothNumber(t: string): boolean {
  return (t.match(/(?<![\d.,:\/-])\d{3,5}(?![\d.,:\/-])(?!\s*(?:年|月|日|時|分|円|ドル|USD|\$|%|人|名|社))/g) ?? []).some((n) => !/^(19|20)\d{2}$/.test(n));
}
/** A booth number (digits next to ブース/booth/#, or a bare number that is not a year) or a known exhibitor name written as listed (case-sensitive, so "port" or "echo" in a sentence do not count). */
export function boothSpecified(text: string): boolean {
  const t = text.normalize('NFKC');
  return /(?:ブース|booth|#|no\.?|番号|番)\s*[:：]?\s*[A-Za-z]{0,2}\d{2,5}/i.test(t) || bareBoothNumber(t) || exhibitorMentioned(t);
}

export const CLARIFY_TEXT =
  'ブースで合流したいのですね。待ち合わせの案内をするため、次のどちらかを教えてください。\n- ブース番号\n- 出展している企業名 (Expo の出展者名)\n\nどの会場の話か (Expo は The Venetian、Customer Showcase は Caesars Forum) も分かれば、合わせてお答えします。';

/**
 * A meet-up at a booth without a booth number or exhibitor (in the question or the recent turns) gets a fixed question back:
 * no model call, no factual claim, no sources.
 */
export function needsBoothClarification(question: string, history: { q: string; a: string }[]): boolean {
  if (!BOOTH_WORDS.test(question) || !MEET_WORDS.test(question)) return false;
  return !boothSpecified(question) && !history.slice(-2).some((h) => boothSpecified(h.q));
}

// ---------- fixed notes appended to grounded venue answers ----------
export const APP_NOTE = '最新の情報は公式アプリで確認してください。';
export function dateNote(retrieved: string): string {
  return `※ 会場・イベントの情報は ${retrieved} に取得した公式ページに基づきます。${APP_NOTE}`;
}
/** Generic meet-up advice (no event facts) plus an accurate description of this app's 位置 tab. */
export const MEET_TIPS =
  '待ち合わせのヒント:\n- 集合時間と、会えないときの連絡手段を先に決めておく。\n- ブースの中ではなく、会場の入口など分かりやすい場所を集合場所にし、ブースの位置は公式アプリのマップで確認する。\n- このアプリの「位置」タブでは、位置の共有をオンにしたメンバーの現在地を地図と会場名で確認できます (アプリを開いている間だけ更新されます。ブースの名前や番号は出ません)。';
