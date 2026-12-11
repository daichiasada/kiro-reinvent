import { Badge } from '@astryxdesign/core/Badge';
import { Text } from '@astryxdesign/core/Text';
import { useEffect, useRef, useState } from 'react';
import { KIND_LABEL } from '../lib/timeline/export';
import { stats as thumbStats, thumbBlob } from '../lib/timeline/thumbs';
import { fmtTime, type Zone } from '../lib/timeline/time';
import type { TimelineItem, TimelineKind } from '../lib/timeline/types';
import { AppIcon, type IconKey } from '../ui/icons';
import { PhotoGalleryProvider, usePhotoGallery, ZoomFrame } from '../ui/ZoomFrame';

export const KIND_ICON: Record<TimelineKind, IconKey> = {
  session: 'ticket', photo: 'image', memo: 'notebook', move: 'route', stay: 'pin', conv: 'chat', cam: 'camera', ask: 'search',
  captions: 'captions', translate: 'translate', voice: 'mic', reco: 'sparkles', report: 'file', announce: 'megaphone',
};

/** Where a photo comes from: a Blob on this device, or a data URL from an imported file. */
export interface PhotoSource {
  blob?: Blob;
  /** The Blob is already a thumbnail (a camera thumb), so it is shown as it is. */
  small?: boolean;
  /** The full-size Blob. Only turned into an object URL while the viewer is open. */
  full?: Blob;
  url?: string;
  /** 閲覧専用の共有: 必要になったときに署名付き URL から取り、object URL を返す。 */
  resolve?: () => Promise<string>;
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

// One observer for every thumbnail: a tile only reads and shrinks its photo once it is near the screen.
const waiting = new Map<Element, () => void>();
let observer: IntersectionObserver | undefined;
function whenNear(el: Element, cb: () => void): () => void {
  if (typeof IntersectionObserver === 'undefined') { cb(); return () => undefined; }
  observer ??= new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) { const f = waiting.get(e.target); waiting.delete(e.target); observer!.unobserve(e.target); f?.(); }
  }, { rootMargin: '400px 0px' });
  waiting.set(el, cb);
  observer.observe(el);
  return () => { waiting.delete(el); observer?.unobserve(el); };
}

/** 共有の写真: 近くに来たとき (active) に resolve() を呼び、URL を返す。失敗したら何も出さない。 */
function useResolvedUrl(resolve: (() => Promise<string>) | undefined, active: boolean): string | undefined {
  const [url, setUrl] = useState<string>();
  const ref = useRef(resolve); // resolve is a new closure on every render; only whether it exists matters
  ref.current = resolve;
  const has = !!resolve;
  useEffect(() => {
    if (!has || !active) return;
    let dead = false;
    ref.current?.().then((u) => { if (!dead) setUrl(u); }, () => undefined);
    return () => { dead = true; };
  }, [has, active]);
  return url;
}

/** Object URL of a small version of `blob`, made only once `active` is true. Revoked on unmount. */
function useThumbUrl(blob: Blob | undefined, small: boolean, active: boolean): string | undefined {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!blob || !active) return;
    let u: string | undefined;
    let dead = false;
    void thumbBlob(blob, small).then((t) => {
      if (dead) return;
      u = URL.createObjectURL(t);
      thumbStats.urlsCreated++;
      setUrl(u);
    });
    return () => { dead = true; if (u) { URL.revokeObjectURL(u); thumbStats.urlsRevoked++; } setUrl(undefined); };
  }, [blob, small, active]);
  return url;
}

/** A timeline thumbnail. A Blob is shrunk (never decoded at full size) and only loaded when near the screen; an imported data URL is shown as it is. */
export function Photo({ src, alt, className }: { src?: PhotoSource; alt: string; className: string }) {
  const holder = useRef<HTMLSpanElement>(null);
  const [near, setNear] = useState(false);
  const blob = src?.blob;
  const resolve = src?.resolve;
  const hasResolve = !!resolve;
  useEffect(() => {
    const el = holder.current;
    if (!(blob || hasResolve) || !el) return;
    return whenNear(el, () => setNear(true));
  }, [blob, hasResolve]);
  const thumb = useThumbUrl(blob, !!src?.small, near);
  const shared = useResolvedUrl(resolve, near);
  const url = src?.url ?? shared ?? thumb;
  if (!src) return null;
  return url ? <img className={className} src={url} alt={alt} loading="lazy" decoding="async" /> : <span ref={holder} className={`${className} tl-ph`} aria-hidden="true" />;
}

/**
 * A thumbnail with a zoom affordance (Issue #38). The thumbnail stays lazy; the full image is read into an object URL only while the viewer is open.
 * Imported photos (data URLs) are shown as they are. Never put this inside a <button>.
 */
export function ZoomPhoto({ src, alt, className, frameClass, fullOnMount = false, hitTestId }: { src?: PhotoSource; alt: string; className: string; frameClass?: string; fullOnMount?: boolean; hitTestId?: string }) {
  const [open, setOpen] = useState(false);
  const gallery = usePhotoGallery();
  const fullUrl = useObjectUrl(fullOnMount || open || gallery?.isOpen ? (src?.full ?? (src?.small ? undefined : src?.blob)) : undefined);
  const sharedFull = useResolvedUrl(src?.resolve, fullOnMount || open || !!gallery?.isOpen);
  if (!src) return null;
  const full = src.url ?? sharedFull ?? fullUrl;
  return (
    <ZoomFrame src={full ?? ''} alt={alt} className={frameClass} onOpenChange={setOpen} hitTestId={hitTestId}>
      {fullOnMount && full
        ? <img className={className} src={full} alt={alt} loading="lazy" decoding="async" />
        : <Photo src={src} alt={alt} className={className} />}
    </ZoomFrame>
  );
}

/** Most thumbnails a card shows; the rest of a bigger group are one tap away in its detail. */
export const GRID_MAX = 10;

/**
 * Photos of one card as a thumbnail grid (5 per row on a phone). The cover comes first and keeps the card's own image class
 * (`coverClass`); the other members are `tl-thumb`. Hidden photos are never members, so they never show here.
 */
export function ThumbGrid({ members, cover, photoOf, coverClass }: { members: TimelineItem[]; cover: TimelineItem; photoOf: (id: string) => PhotoSource | undefined; coverClass: string }) {
  const ordered = [cover, ...members.filter((m) => m.id !== cover.id)].slice(0, GRID_MAX);
  return (
    <PhotoGalleryProvider>
      <span className="tl-grid" data-testid="tl-grid">
        {ordered.map((m) => <ZoomPhoto key={m.id} src={photoOf(m.id)} alt={`${fmtTime(m.start)} の写真`} className={m.id === cover.id ? coverClass : 'tl-thumb'} frameClass="tl-zf" />)}
      </span>
    </PhotoGalleryProvider>
  );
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
