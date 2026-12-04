import { useEffect, useRef, useState } from 'react';
import { BottomSheet } from '@astryxdesign/core/BottomSheet';
import { Button } from '@astryxdesign/core/Button';
import { Grid } from '@astryxdesign/core/Grid';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { Thumbnail } from '@astryxdesign/core/Thumbnail';
import { openTimelineAt } from '../../lib/timeline/link';
import { loadTimeline } from '../../lib/timeline/load';
import { groupIndex, photoGroups } from '../../lib/timeline/photoGroups';
import { dayKey } from '../../lib/timeline/time';
import { getThumb, type ThumbRef } from '../../lib/photomap/thumbs';

export const PAGE = 12;

export interface PhotoRef extends ThumbRef {
  at: number;
}

/** What the sheet lists: `total` photos, read `PAGE` at a time through `fetchPage`. */
export interface SheetSource {
  total: number;
  fetchPage: (offset: number, limit: number) => Promise<PhotoRef[]>;
}

const clock = (ms: number) => new Date(ms).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

// The group index needs the whole timeline, the heaviest step of the sheet. Build it once per map visit.
let groupCache: Promise<ReturnType<typeof groupIndex>> | null = null;
export const clearGroupCache = () => { groupCache = null; };
const loadGroups = () => (groupCache ??= loadTimeline().then((d) => groupIndex(photoGroups(d.items))).catch((e) => { groupCache = null; throw e; }));

function Thumb({ photo, group, selected, onSelect }: { photo: PhotoRef; group?: number; selected: boolean; onSelect: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void getThumb(photo).then((u) => live && setUrl(u));
    return () => { live = false; };
  }, [photo.source, photo.id]);
  return (
    <Stack gap={0.5} align="center" padding={1}>
      <Thumbnail src={url ?? undefined} isLoading={!url} alt={`${clock(photo.at)} の写真`} label={`${clock(photo.at)} の写真を選ぶ`} onClick={onSelect}
        className={selected ? 'photo-selected' : undefined} data-testid="photo-thumb" />
      <Text size="xsm" color="secondary" weight={selected ? 'semibold' : undefined}>{selected ? `選択中 ${clock(photo.at)}` : clock(photo.at)}</Text>
      {group ? <Text size="xsm" color="secondary" data-testid="photo-group">{`グループ ${group}枚`}</Text> : null}
    </Stack>
  );
}

/** Bottom sheet with up to 12 thumbnails and a 「もっと見る」 button for the next 12. Thumbnails are read lazily, one blob each. */
export function PhotoSheet({ source, onClose }: { source: SheetSource | null; onClose: () => void }) {
  const [items, setItems] = useState<PhotoRef[]>([]);
  const [busy, setBusy] = useState(false);
  const gen = useRef(0);
  const [picked, setPicked] = useState<PhotoRef | null>(null);
  const [groups, setGroups] = useState<ReturnType<typeof groupIndex>>(new Map());

  // Groups come from the timeline, which is built only now (never at map load) and only while the sheet is open.
  useEffect(() => {
    setPicked(null);
    if (!source) return;
    let live = true;
    void loadGroups().then((g) => live && setGroups(g)).catch(() => live && setGroups(new Map()));
    return () => { live = false; };
  }, [source]);
  const idOf = (p: PhotoRef) => `${p.source === 'cam' ? 'cam' : 'entry'}:${p.id}`;

  const more = async (src: SheetSource, from: number, g: number) => {
    setBusy(true);
    try {
      const page = await src.fetchPage(from, PAGE);
      if (g === gen.current) setItems((cur) => (from === 0 ? page : [...cur, ...page]));
    } finally {
      if (g === gen.current) setBusy(false);
    }
  };

  useEffect(() => {
    const g = ++gen.current;
    setItems([]);
    if (source) void more(source, 0, g);
  }, [source]);

  return (
    <BottomSheet isOpen={!!source} onOpenChange={(o) => !o && onClose()} label="地図の写真" height="capped">
      {source && (
        <Stack gap={3} padding={3} data-testid="photo-sheet">
          <Text weight="semibold">{`写真 ${source.total}枚`}</Text>
          <Grid columns={3} gap={2}>
            {items.map((p) => <Thumb key={`${p.source}:${p.id}`} photo={p} group={groups.get(idOf(p))?.members.length} selected={picked?.id === p.id && picked.source === p.source} onSelect={() => setPicked(p)} />)}
          </Grid>
          {picked ? (
            <Button label="タイムラインで見る" variant="primary" onClick={() => { onClose(); openTimelineAt({ day: dayKey(picked.at), itemId: idOf(picked) }); }} data-testid="photo-open-timeline" />
          ) : (
            <Text size="sm" color="secondary">写真をタップすると、タイムラインで開けます。</Text>
          )}
          {items.length < source.total && (
            <Button label="もっと見る" onClick={() => void more(source, items.length, gen.current)} isDisabled={busy} data-testid="photo-more" />
          )}
        </Stack>
      )}
    </BottomSheet>
  );
}
