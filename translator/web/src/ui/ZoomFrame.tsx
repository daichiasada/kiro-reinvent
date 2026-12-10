import { Lightbox } from '@astryxdesign/core/Lightbox';
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AppIcon } from './icons';
import './zoom.css';

/** One registered photo. `src` may be empty while a lazy full-size URL is being made. */
interface GalleryEntry { id: string; src: string; alt: string }
type GalleryEntryInput = Omit<GalleryEntry, 'id'>;

interface PhotoGalleryContextValue {
  /** True while this provider's viewer is open. Lazy photo sources use this to resolve their full-size URL. */
  isOpen: boolean;
  register: (id: string, entry: GalleryEntryInput) => void;
  unregister: (id: string) => void;
  open: (id: string) => void;
}

const PhotoGalleryContext = createContext<PhotoGalleryContextValue | null>(null);

/**
 * A set of photos that can be viewed as one gallery. Each ZoomFrame/ZoomPhoto/ZoomImage registers itself;
 * the provider renders one Lightbox with a media array so Astryx supplies previous/next buttons, arrow keys
 * and swipe. Empty sources are skipped. When a lazy photo opens, ZoomPhoto sees `isOpen` and resolves the
 * full-size blob, then updates its registration; the open id stays stable while the media list fills in.
 */
export function PhotoGalleryProvider({ children }: { children: ReactNode }) {
  const [entries, setEntries] = useState<GalleryEntry[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);

  const register = useCallback((id: string, entry: GalleryEntryInput) => {
    setEntries((prev) => {
      const i = prev.findIndex((e) => e.id === id);
      if (i < 0) return [...prev, { id, ...entry }];
      const old = prev[i];
      if (old.src === entry.src && old.alt === entry.alt) return prev;
      const next = [...prev];
      next[i] = { ...old, ...entry };
      return next;
    });
  }, []);
  const unregister = useCallback((id: string) => {
    setEntries((prev) => prev.filter((e) => e.id !== id));
  }, []);
  const open = useCallback((id: string) => { setOpenId(id); }, []);
  const close = useCallback(() => { setOpenId(null); }, []);

  const value = useMemo<PhotoGalleryContextValue>(
    () => ({ isOpen: openId !== null, register, unregister, open }),
    [openId, register, unregister, open],
  );
  const media = entries.filter((e) => e.src).map((e) => ({ src: e.src, alt: e.alt }));
  const index = openId === null ? -1 : entries.filter((e) => e.src).findIndex((e) => e.id === openId);
  const current = index >= 0 ? media[index] : undefined;

  return (
    <PhotoGalleryContext.Provider value={value}>
      {children}
      {openId !== null && current && createPortal(
        <Lightbox
          isOpen
          onOpenChange={(next) => { if (!next) close(); }}
          media={media.length === 1 ? media[0] : media}
          index={media.length > 1 ? index : undefined}
          onIndexChange={media.length > 1 ? (i) => { const e = entries.filter((x) => x.src)[i]; if (e) setOpenId(e.id); } : undefined}
          hasZoom
        />,
        document.body,
      )}
    </PhotoGalleryContext.Provider>
  );
}

export function usePhotoGallery(): PhotoGalleryContextValue | null {
  return useContext(PhotoGalleryContext);
}

/**
 * Makes a photo zoomable. Opens Astryx's fullscreen Lightbox with zoom and pan: pinch or double-tap on a phone,
 * ctrl-wheel or double-click with a mouse, + / - / 0 on a keyboard, and Escape or a tap beside the photo to close.
 *  - `cover` (default): the whole photo is the button.
 *  - `corner`: only a zoom button in the corner is, for photos that carry their own tap targets (AR labels).
 * `src` is what the Lightbox shows (pass the full-size image, not a thumbnail, when there is one). An empty `src` shows no viewer yet:
 * a caller that loads the full image lazily gets `onOpenChange(true)`, fills `src`, and releases it on `onOpenChange(false)`.
 * With a PhotoGalleryProvider ancestor, the provider owns the Lightbox and the registered photos form one gallery.
 */
export function ZoomFrame({ src, alt, mode = 'cover', className, children, actions, onOpenChange, hitTestId = 'zoom-open' }: { src: string; alt: string; mode?: 'cover' | 'corner'; className?: string; children: ReactNode; actions?: ReactNode; onOpenChange?: (open: boolean) => void; hitTestId?: string }) {
  const [open, setOpenState] = useState(false);
  const gallery = usePhotoGallery();
  const register = gallery?.register;
  const unregister = gallery?.unregister;
  const openGallery = gallery?.open;
  const id = useId();
  useEffect(() => { register?.(id, { src, alt }); }, [register, id, src, alt]);
  useEffect(() => () => unregister?.(id), [unregister, id]);
  const setOpen = (v: boolean) => { setOpenState(v); onOpenChange?.(v); };
  const openHere = () => {
    if (openGallery) openGallery(id);
    else setOpen(true);
  };
  return (
    <span className={`zoom-frame ${className ?? ''}`}>
      {children}
      <button type="button" className={`zoom-hit ${mode}`} aria-label={`${alt} を拡大`} onClick={openHere} data-testid={hitTestId} />
      {actions && <span className="zoom-actions">{actions}</span>}
      {/* Portalled to <body>: a photo here can sit inside a BottomSheet (itself a <dialog>), and a nested
          <dialog> does not out-rank its ancestor dialog for hit-testing, so the viewer would be unclickable. */}
      {!gallery && open && src && createPortal(<Lightbox isOpen onOpenChange={setOpen} media={{ src, alt }} hasZoom />, document.body)}
    </span>
  );
}

/** A 40px icon-only button that sits inside a ZoomFrame's `actions` cluster. */
export function OverlayIconButton({ icon, label, onClick, testId, busy }: { icon: 'crop' | 'undo' | 'rotate' | 'rotateLeft'; label: string; onClick: () => void; testId: string; busy?: boolean }): ReactNode {
  return (
    <button type="button" className="zoom-action" aria-label={label} title={label} disabled={busy} onClick={onClick} data-testid={testId}>
      <span className="zoom-badge static" aria-hidden="true"><AppIcon name={icon} size={16} /></span>
    </button>
  );
}

/** A plain <img> that can be zoomed (tap the photo). */
export function ZoomImage({ src, alt, className, fullSrc, testId, actions, hitTestId }: { src: string; alt: string; className?: string; fullSrc?: string; testId?: string; actions?: ReactNode; hitTestId?: string }): ReactNode {
  return (
    <ZoomFrame src={fullSrc ?? src} alt={alt} actions={actions} hitTestId={hitTestId}>
      <img className={className} src={src} alt={alt} draggable={false} data-testid={testId} />
    </ZoomFrame>
  );
}
