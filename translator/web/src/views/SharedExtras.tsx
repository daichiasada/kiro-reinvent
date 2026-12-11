import { Text } from '@astryxdesign/core/Text';
import type { SharedTimeline } from '../lib/shareSync/readonlySource';
import { fmtTime } from '../lib/timeline/time';
import type { TimelineItem } from '../lib/timeline/types';

/** 閲覧専用の共有で、詳細に出す追加の本文 (字幕の要約、会話の履歴、字幕の全文)。表示だけで、保存先には触れない。
 * 文字列はすべてテキストノードとして描画する。 */
export function SharedExtras({ item, shared }: { item: TimelineItem; shared: SharedTimeline }) {
  const sm = shared.summaries.get(item.id);
  const cv = shared.conversations.get(item.id);
  const ct = shared.captionText.get(item.id);
  if (!sm && !cv && !(ct && ct.length > 0)) return null;
  return (
    <section className="tl-section" aria-label="共有された本文" data-testid="tl-shared-extras">
      {sm && (
        <div data-testid="tl-shared-summary">
          <Text size="sm" textWrap="pretty">{`字幕の要約 (AI が作成): ${sm.overview}`}</Text>
          {sm.points.length > 0 && <ul>{sm.points.map((p) => <li key={p}><Text size="sm" textWrap="pretty">{p}</Text></li>)}</ul>}
          {sm.notes.length > 0 && <Text size="sm" color="secondary" textWrap="pretty">{`発表された製品・機能: ${sm.notes.join('、')}`}</Text>}
        </div>
      )}
      {cv && (
        <details data-testid="tl-shared-conv">
          <summary>{`会話の履歴 (${cv.items.length} 件)`}</summary>
          {cv.items.map((l, i) => <Text key={i} size="sm" textWrap="pretty">{`${fmtTime(l.at)}  ${l.original} / ${l.translated}`}</Text>)}
        </details>
      )}
      {ct && ct.length > 0 && (
        <details data-testid="tl-shared-captions">
          <summary>{`字幕の全文 (${ct.length} 行)`}</summary>
          {ct.map((l, i) => <Text key={i} size="sm" textWrap="pretty">{`${fmtTime(l.at)}  ${l.en} / ${l.ja}`}</Text>)}
        </details>
      )}
      {shared.truncated && <Text size="sm" color="secondary">大きいため、一部の本文を省略しています。</Text>}
    </section>
  );
}
