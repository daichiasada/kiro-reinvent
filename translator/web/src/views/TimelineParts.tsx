import { Badge } from '@astryxdesign/core/Badge';
import { Text } from '@astryxdesign/core/Text';
import { useEffect, useState } from 'react';
import { KIND_LABEL } from '../lib/timeline/export';
import { fmtTime, type Zone } from '../lib/timeline/time';
import type { TimelineItem, TimelineKind } from '../lib/timeline/types';
import { AppIcon, type IconKey } from '../ui/icons';

export const KIND_ICON: Record<TimelineKind, IconKey> = {
  session: 'ticket', photo: 'image', memo: 'notebook', move: 'route', stay: 'pin', conv: 'chat', cam: 'camera', ask: 'search',
  captions: 'captions', translate: 'translate', voice: 'mic', reco: 'sparkles', report: 'file', announce: 'megaphone',
};

/** Where a photo comes from: a Blob on this device, or a data URL from an imported file. */
export interface PhotoSource {
  blob?: Blob;
  url?: string;
}

/** Object URL for a Blob, revoked when the thumbnail unmounts so hundreds of rows do not leak memory. */
export function useObjectUrl(blob?: Blob): string | undefined {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!blob) return setUrl(undefined);
    const u = URL.createObjectURL(blob);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [blob]);
  return url;
}

export function Photo({ src, alt, className }: { src?: PhotoSource; alt: string; className: string }) {
  const objectUrl = useObjectUrl(src?.blob);
  const url = src?.url ?? objectUrl;
  return url ? <img className={className} src={url} alt={alt} loading="lazy" decoding="async" /> : null;
}

/** Time column: LA time first, JST second when requested. */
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
  if (item.status === 'planned') return <Badge variant="info" label={item.needsConfirm ? '参加未確認' : '予定'} />;
  return null;
}

export const kindName = (k: TimelineKind) => KIND_LABEL[k];
export { AppIcon };
