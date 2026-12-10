import { Badge } from '@astryxdesign/core/Badge';
import { Text } from '@astryxdesign/core/Text';
import { fmtTime, type Zone } from '../lib/timeline/time';
import type { TimelineItem, TimelineKind } from '../lib/timeline/types';
import { AppIcon, type IconKey } from '../ui/icons';

/** Small presentational pieces of the ReadOnly viewer. Copied (not imported) from views/TimelineParts.tsx and lib/timeline/export.ts so
 * the viewer bundle does not pull in the on-device database through lib/events. */
export { AppIcon };

export const KIND_LABEL: Record<TimelineKind, string> = {
  session: 'セッション', photo: '写真', memo: 'メモ', move: '移動', stay: '滞在', conv: '会話', cam: 'カメラ', ask: '質問',
  captions: '字幕', translate: '翻訳モード', voice: '音声操作', reco: 'おすすめ', report: '報告書', announce: 'アナウンス',
};
export const KIND_ICON: Record<TimelineKind, IconKey> = {
  session: 'ticket', photo: 'image', memo: 'notebook', move: 'route', stay: 'pin', conv: 'chat', cam: 'camera', ask: 'search',
  captions: 'captions', translate: 'translate', voice: 'mic', reco: 'sparkles', report: 'file', announce: 'megaphone',
};
export const kindName = (k: TimelineKind) => KIND_LABEL[k];

export function TimeCol({ item, jst }: { item: TimelineItem; jst: boolean }) {
  const span = item.end > item.start + 60_000;
  const one = (z: Zone) => (span ? `${fmtTime(item.start, z)} - ${fmtTime(item.end, z)}` : fmtTime(item.start, z));
  return (
    <span className="tl-time">
      <Text weight="semibold" hasTabularNumbers>{fmtTime(item.start)}</Text>
      {span && <Text size="sm" color="secondary" hasTabularNumbers>{`- ${fmtTime(item.end)}`}</Text>}
      {jst && <Text size="xsm" color="secondary" hasTabularNumbers>{`JST ${one('jst')}`}</Text>}
    </span>
  );
}

export function StatusBadge({ item }: { item: TimelineItem }) {
  if (item.status === 'inferred') return <Badge variant="warning" label="推定" />;
  if (item.status === 'planned') return <Badge variant="info" label="予定" />;
  return null;
}
