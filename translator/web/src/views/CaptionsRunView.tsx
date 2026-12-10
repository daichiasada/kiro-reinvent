import { Text } from '@astryxdesign/core/Text';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { lineIndexAt, nearbyRange, photoIndexAt } from '../lib/captionSync';
import type { CaptionLine } from '../lib/oplog/types';
import { useDesktop } from '../lib/useDesktop';
import { fmtTime } from '../lib/timeline/time';
import './captionsrun.css';

/** A photo taken during the run. `node` is the photo itself (thumbnail with zoom), made by the caller so it can add its own actions. */
export interface RunPhoto { id: string; at: number; node: ReactNode }

interface Props {
  lines: CaptionLine[];
  photos: RunPhoto[];
  /** data-testid names, so the two screens keep their own. */
  ids: { photos: string; lines: string; line: string };
}

const lineKey = (l: CaptionLine) => `${l.at}-${l.en}`;

/**
 * Issue #38 item 6: one captions run, shown like the live captions screen (dark background, ja larger than en by 1.3).
 * PC: photos on the left, subtitles on the right. Phone: photo strip on top, subtitles below.
 * Choosing (or pointing at) a photo highlights the lines around its time and, on choosing, scrolls to them;
 * scrolling the subtitles highlights the photo nearest in time.
 */
export function CaptionsRunView({ lines, photos, ids }: Props) {
  const desktop = useDesktop();
  const sorted = useMemo(() => photos.toSorted((a, b) => a.at - b.at), [photos]);
  const box = useRef<HTMLDivElement>(null);
  const quiet = useRef(0);
  const [picked, setPicked] = useState<number | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [follow, setFollow] = useState<number | null>(null);
  // What is highlighted: the hovered photo, else the chosen one; the photo highlight otherwise follows the scroll.
  const focusPhoto = hover ?? picked;
  const range = focusPhoto !== null && sorted[focusPhoto] ? nearbyRange(lines, sorted[focusPhoto].at) : null;
  const activePhoto = focusPhoto ?? follow;

  const scrollTo = useCallback((idx: number) => {
    const el = box.current?.querySelector<HTMLElement>(`[data-line-index="${idx}"]`);
    const c = box.current;
    if (!el || !c) return;
    quiet.current = Date.now() + 500; // ignore the scroll events this move causes
    c.scrollTo({ top: Math.max(0, el.offsetTop - c.clientHeight / 3) });
    el.scrollIntoView({ block: 'nearest' }); // and the sheet or pane around it, only as far as needed
  }, []);

  const choose = (i: number) => {
    setPicked(i);
    setHover(null);
    const at = lineIndexAt(lines, sorted[i].at);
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
  useEffect(() => { setPicked(null); setHover(null); setFollow(null); }, [lines, photos.length]);

  const hasPhotos = sorted.length > 0;
  return (
    <div className={`cap-run${hasPhotos ? '' : ' no-photos'}${desktop ? ' two' : ''}`} data-testid="cap-run" data-layout={hasPhotos ? (desktop ? 'two' : 'stack') : 'single'}>
      {hasPhotos && (
        <div className="cap-run-photos" data-testid={ids.photos}>
          {sorted.map((p, i) => (
            <span
              key={p.id}
              className={`cap-run-photo${activePhoto === i ? ' active' : ''}`}
              data-testid="cap-run-photo"
              data-active={activePhoto === i ? 'true' : undefined}
              onPointerEnter={(e) => e.pointerType === 'mouse' && setHover(i)}
              onPointerLeave={() => setHover(null)}
            >
              {p.node}
              {lines.length > 0 && (
                <button type="button" className="cap-run-jump" onClick={() => choose(i)} data-testid="cap-run-photo-select" aria-pressed={picked === i}>
                  <Text size="sm" hasTabularNumbers>{`${fmtTime(p.at)} の字幕へ`}</Text>
                </button>
              )}
            </span>
          ))}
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
            onClick={() => { if (hasPhotos) { setPicked(null); setHover(null); setFollow(photoIndexAt(sorted, l.at)); } }}
          >
            <div className="ja">{l.ja || '…'}</div>
            <div className="en">{l.en}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
