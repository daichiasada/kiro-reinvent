import type { ConvSession } from '../lib/history';
import type { SharedTimeline } from '../lib/shareSync/readonlySource';
import type { ProjConv } from '../lib/shareSync/schema';
import type { TimelineData } from '../lib/timeline/load';
import { isOpKind } from '../lib/timeline/types';

/** 投影の会話を、会話の詳細 (ConvBody) が読む ConvSession にする。相手の名前は投影に無いので入れない。 */
export function toConvSession(c: ProjConv): ConvSession {
  const items = c.items.map((l) => ({ at: l.at, lang: l.lang === 'ja-JP' ? ('ja-JP' as const) : ('en-US' as const), original: l.original, translated: l.translated }));
  return { id: c.id, startedAt: c.startedAt, endedAt: c.endedAt, title: c.title, langs: [...new Set(items.map((i) => i.lang))], items };
}

/** 共有の投影を、タイムライン画面が読む TimelineData の形にする。端末内の記録 (entries, blobs, 修正) は空。 */
export function makeShim(s: SharedTimeline): TimelineData {
  const summaries = new Map<string, string>();
  for (const [id, v] of s.summaries) summaries.set(id, v.overview);
  const excerpts = new Map<string, string>();
  for (const [id, lines] of s.captionText) if (lines.length > 0) excerpts.set(id, lines.slice(0, 2).map((l) => l.en).join(' '));
  const convs = new Map<string, ConvSession>();
  for (const [itemId, c] of s.conversations) convs.set(itemId.startsWith('conv:') ? itemId.slice('conv:'.length) : c.id, toConvSession(c));
  return {
    // 会話と字幕の記録以外の操作の記録 (音声、推薦、レポート、アナウンス、翻訳) は、共有に詳細が無いので出さない。
    items: s.items.filter((i) => !isOpKind(i.kind) || i.kind === 'captions'), events: [], fixes: [], overrides: [], gaps: [],
    entries: new Map(), blobs: new Map(), convs, summaries, excerpts,
  };
}
