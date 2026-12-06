import type { Entry } from '../db';
import { minutesOf, groupVoice } from '../oplog/group';
import type { AnnounceData, CaptionsData, OpRecord, RecoData, ReportData, TranslateData, VoiceData } from '../oplog/types';
import type { TimelineItem } from './types';

/** Pure: timeline items for the operation log. `placeAt` is build.ts's fix lookup. */
const SPEED: Record<string, string> = { fast: '速さ優先', balanced: 'バランス', accurate: '正確さ優先' };
const REPORT_TITLE: Record<ReportData['op'], string> = { memo: '報告書を作成 (メモ)', draft: '報告書の下書きを作成 (タイムライン)', export: 'タイムラインを書き出し' };
const dayShort = (day: string) => `${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))}`;

/** Conversation ids that belong to a translate-mode session: the timeline shows one translate item instead of those. */
export const translateConvIds = (ops: OpRecord[]): Set<string> =>
  new Set(ops.filter((o) => o.kind === 'translate').flatMap((o) => (o.data as unknown as TranslateData).convIds ?? []));

export function opItems(ops: OpRecord[], entries: Entry[], placeAt: (ts: number) => string | undefined, placeName: (id?: string) => string | undefined): TimelineItem[] {
  const out: TimelineItem[] = [];
  const mk = (r: OpRecord, o: Pick<TimelineItem, 'kind' | 'title' | 'start' | 'end'> & Partial<TimelineItem>, evidence: string): TimelineItem => {
    const pid = r.approx ? undefined : placeAt(o.start);
    return {
      id: `op:${r.id}`, placeId: pid, placeName: placeName(pid), status: r.approx ? 'inferred' : 'confirmed', refs: [{ type: 'op', id: r.id }], attachments: [], evidence: [evidence],
      ops: [r], ...o,
    } as TimelineItem;
  };

  for (const r of ops) {
    const end = Math.max(r.end ?? r.updatedAt, r.at);
    if (r.kind === 'captions') {
      const d = r.data as unknown as CaptionsData;
      // Only photos that still exist: a deleted memo photo must not leave a dead link.
      const photos = (d.photoIds ?? []).filter((id) => entries.some((e) => e.id === id));
      const it = mk(r, {
        kind: 'captions', start: r.at, end, title: `字幕で聞いた (${minutesOf(end - r.at)}分)`,
        text: `${d.lines} 行${d.ar ? ' / AR カメラ' : ''}${photos.length ? ` / 写真 ${photos.length} 枚` : ''}${r.recovered ? ' / 途中で中断' : ''}`,
      }, 'captions');
      if (photos.length) it.links = photos.map((id) => `entry:${id}`);
      out.push(it);
    } else if (r.kind === 'translate') {
      const d = r.data as unknown as TranslateData;
      out.push(mk(r, {
        kind: 'translate', start: r.at, end, title: `翻訳モード (${minutesOf(end - r.at)}分)`,
        text: [SPEED[d.speed] ?? d.speed, d.earphone ? 'イヤホンあり' : 'イヤホンなし', `返事 ${d.replies} 件`].join(' / '),
      }, 'translate'));
    } else if (r.kind === 'announce') {
      const d = r.data as unknown as AnnounceData;
      out.push(mk(r, {
        kind: 'announce', start: r.at, end: Math.max(end, r.at), title: 'アナウンスを聞き取り',
        text: `${d.lines} 行 / ${Math.max(1, Math.round(d.durationSec))} 秒${d.spoken ? ' / 日本語で読み上げ' : ''}${r.recovered ? ' / 途中で中断' : ''}`,
      }, 'announce'));
    } else if (r.kind === 'reco') {
      const d = r.data as unknown as RecoData;
      out.push(mk(r, {
        kind: 'reco', start: r.at, end: r.at, title: d.src === 'captions' ? `${d.keynote ? `${d.keynote} の` : '字幕の'}次のセッションを提案` : `${d.day ? `${dayShort(d.day)} の` : ''}おすすめを作成`,
        text: d.src === 'captions' ? `${d.ai ? 'AI' : 'ルールのみ (AI は使えませんでした)'} / 候補 ${d.cands} 件 / 表示 ${d.adopted} 件${d.interest ? ` / ${d.interest}` : ''}` : `${d.ai ? 'AI' : 'ルールのみ (AI は使えませんでした)'} / 候補 ${d.cands} 件${d.ai ? ` / 採用 ${d.adopted} 件` : ''}`,
      }, 'reco'));
    } else if (r.kind === 'report') {
      const d = r.data as unknown as ReportData;
      out.push(mk(r, {
        kind: 'report', start: r.at, end: r.at, title: REPORT_TITLE[d.op] ?? '報告書',
        text: [d.title, d.formats?.length ? d.formats.join(' / ') : '', d.photoCount ? `写真 ${d.photoCount} 枚` : ''].filter(Boolean).join(' / '),
      }, 'report'));
    }
  }

  for (const g of groupVoice(ops)) {
    const first = g[0];
    const last = g[g.length - 1];
    const memos = g.map((r) => (r.data as unknown as VoiceData).memoAt).filter((t): t is number => typeof t === 'number');
    const linked = entries.filter((e) => e.kind !== 'photo' && memos.some((t) => Math.abs(e.at - t) <= 60_000)).map((e) => `entry:${e.id}`);
    const labels = [...new Set(g.map((r) => (r.data as unknown as VoiceData).actionLabel))];
    const it = mk(first, { kind: 'voice', start: first.at, end: last.at, title: `音声操作 ${g.length} 件`, text: labels.join('、') }, 'voice');
    it.id = `op:voice:${first.id}`;
    it.refs = g.map((r) => ({ type: 'op' as const, id: r.id }));
    it.ops = g;
    if (linked.length) it.links = linked;
    out.push(it);
  }
  return out;
}
