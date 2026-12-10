import { Text } from '@astryxdesign/core/Text';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { lineIndexAt, nearbyRange, photoIndexAt } from '../lib/captionSync';
import type { CaptionLine } from '../lib/oplog/types';
import { fmtTime } from '../lib/timeline/time';
import { PhotoGalleryProvider } from '../ui/ZoomFrame';
import './captionsrun.css';

/** A photo taken during the run. `node` is the photo itself (thumbnail with zoom), made by the caller so it can add its own actions. */
export interface RunPhoto {
  id: string;
  at: number;
  /** Active photos can show their own action buttons; inactive nodes stay mounted for the gallery but are hidden. */
  node: ReactNode | ((active: boolean) => ReactNode);
}

interface Props {
  lines: CaptionLine[];
  photos: RunPhoto[];
  /** data-testid names, so the two screens keep their own. */
  ids: { photos: string; lines: string; line: string };
}

const lineKey = (l: CaptionLine) => `${l.at}-${l.en}`;

/**
 * Issue #38 item 6 / Issue #41: one captions run, shown like the live captions screen (dark background, ja larger than en by 1.3).
 * One large photo sits in the center; the full transcript is below it in reading order. Choosing a photo (or its time button)
 * highlights the lines around its time and scrolls to them; scrolling the subtitles follows the nearest photo.
 */
export function CaptionsRunView({ lines, photos, ids }: Props) {
  const sorted = useMemo(() => photos.toSorted((a, b) => a.at - b.at), [photos]);
  const box = useRef<HTMLDivElement>(null);
  const quiet = useRef(0);
  const [picked, setPicked] = useState<number | null>(null);
  const [follow, setFollow] = useState<number | null>(null);

  const activePhoto = sorted.length ? Math.min(picked ?? follow ?? 0, sorted.length - 1) : null;
  const range = activePhoto !== null ? nearbyRange(lines, sorted[activePhoto].at) : null;

  const scrollTo = useCallback((idx: number) => {
    const el = box.current?.querySelector<HTMLElement>(`[data-line-index="${idx}"]`);
    const c = box.current;
    if (!el || !c) return;
    quiet.current = Date.now() + 500; // ignore the scroll events this move causes
    c.scrollTo({ top: Math.max(0, el.offsetTop - c.clientHeight / 3) });
    el.scrollIntoView({ block: 'nearest' }); // and the sheet or pane around it, only as far as needed
  }, []);

  const choose = (i: number) => {
    if (sorted.length === 0) return;
    const next = (i + sorted.length) % sorted.length;
    setPicked(next);
    const at = lineIndexAt(lines, sorted[next].at);
    if (at >= 0) scrollTo(at);
  };

  const onScroll = () => {
    if (Date.now() < quiet.current || sorted.length === 0) return;
    const c = box.current;
    if (!c) return;
    const els = c.querySelectorAll<HTMLElement>('[data-line-index]');
    let top = 0;
    for (let i = 0; i < els.length; i++) { if (els[i].offsetTop + els[i].offsetHeight > c.scrollTop + c.clientHeight / 3) { top = i; break; } top = i; }
    const l = lines[top];
    if (!l) return;
    setPicked(null);
    setFollow(photoIndexAt(sorted, l.at));
  };

  // A new run (or reloaded photos) starts without a stale highlight.
  useEffect(() => { setPicked(null); setFollow(null); }, [lines, photos.length]);

  const hasPhotos = sorted.length > 0;
  return (
    <PhotoGalleryProvider>
      <div className={`cap-run${hasPhotos ? '' : ' no-photos'}`} data-testid="cap-run" data-layout={hasPhotos ? 'stack' : 'single'}>
        {hasPhotos && activePhoto !== null && (
          <div className="cap-run-photos" data-testid={ids.photos}>
            <div className="cap-run-photo-stage">
              {sorted.map((p, i) => {
                const active = i === activePhoto;
                return (
                  <div key={p.id} className="cap-run-photo-slot" style={{ display: active ? 'flex' : 'none' }} aria-hidden={!active}>
                    <span
                      className={`cap-run-photo${active ? ' active' : ''}`}
                      data-testid={active ? 'cap-run-photo' : undefined}
                      data-photo-index={i}
                      data-active={active ? 'true' : undefined}
                    >
                      {typeof p.node === 'function' ? p.node(active) : p.node}
                      {active && lines.length > 0 && (
                        <button type="button" className="cap-run-jump" onClick={() => choose(i)} data-testid="cap-run-photo-select" aria-pressed={picked === i}>
                          <Text size="sm" hasTabularNumbers>{`${fmtTime(p.at)} の字幕へ`}</Text>
                        </button>
                      )}
                    </span>
                  </div>
                );
              })}
            </div>
            {sorted.length > 1 && (
              <div className="cap-run-nav">
                <button type="button" className="cap-run-navbtn" onClick={() => choose(activePhoto - 1)} aria-label="前の写真" data-testid="cap-run-prev">前へ</button>
                <Text size="sm" color="secondary" hasTabularNumbers>{`${activePhoto + 1} / ${sorted.length}`}</Text>
                <button type="button" className="cap-run-navbtn" onClick={() => choose(activePhoto + 1)} aria-label="次の写真" data-testid="cap-run-next">次へ</button>
              </div>
            )}
          </div>
        )}
        <div className="cap-run-subs" ref={box} onScroll={onScroll} data-testid={ids.lines}>
          {lines.map((l, i) => (
            <div
              key={lineKey(l)}
              className={`sub-line cap-run-line${range && i >= range.from && i <= range.to ? ' near' : ''}`}
              data-line-index={i}
              data-near={range && i >= range.from && i <= range.to ? 'true' : undefined}
              data-testid={ids.line}
              onClick={() => { if (hasPhotos) { setPicked(null); setFollow(photoIndexAt(sorted, l.at)); } }}
            >
              <div className="ja">{l.ja || '…'}</div>
              <div className="en">{l.en}</div>
            </div>
          ))}
        </div>
      </div>
    </PhotoGalleryProvider>
  );
}
