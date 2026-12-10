import { Lightbox } from '@astryxdesign/core/Lightbox';
import { useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AppIcon } from './icons';
import './zoom.css';

/**
 * Makes a photo zoomable. Opens Astryx's fullscreen Lightbox with zoom and pan: pinch or double-tap on a phone,
 * ctrl-wheel or double-click with a mouse, + / - / 0 on a keyboard, and Escape or a tap beside the photo to close.
 *  - `cover` (default): the whole photo is the button.
 *  - `corner`: only a zoom button in the corner is, for photos that carry their own tap targets (AR labels).
 * `src` is what the Lightbox shows (pass the full-size image, not a thumbnail, when there is one). An empty `src` shows no viewer yet:
 * a caller that loads the full image lazily gets `onOpenChange(true)`, fills `src`, and releases it on `onOpenChange(false)`.
 */
export function ZoomFrame({ src, alt, mode = 'cover', className, children, actions, onOpenChange }: { src: string; alt: string; mode?: 'cover' | 'corner'; className?: string; children: ReactNode; actions?: ReactNode; onOpenChange?: (open: boolean) => void }) {
  const [open, setOpenState] = useState(false);
  const setOpen = (v: boolean) => { setOpenState(v); onOpenChange?.(v); };
  return (
    <span className={`zoom-frame ${className ?? ''}`}>
      {children}
      <button type="button" className={`zoom-hit ${mode}`} aria-label={`${alt} を拡大`} onClick={() => setOpen(true)} data-testid="zoom-open">
        <span className="zoom-badge" aria-hidden="true"><AppIcon name="zoomIn" size={16} /></span>
      </button>
      {actions && <span className="zoom-actions">{actions}</span>}
      {/* Portalled to <body>: a photo here can sit inside a BottomSheet (itself a <dialog>), and a nested
          <dialog> does not out-rank its ancestor dialog for hit-testing, so the viewer would be unclickable. */}
      {open && src && createPortal(<Lightbox isOpen onOpenChange={setOpen} media={{ src, alt }} hasZoom />, document.body)}
    </span>
  );
}

/** A 40px icon-only button that sits inside a ZoomFrame's `actions` cluster, next to the zoom badge. */
export function OverlayIconButton({ icon, label, onClick, testId, busy }: { icon: 'crop' | 'undo' | 'rotate' | 'rotateLeft'; label: string; onClick: () => void; testId: string; busy?: boolean }): ReactNode {
  return (
    <button type="button" className="zoom-action" aria-label={label} title={label} disabled={busy} onClick={onClick} data-testid={testId}>
      <span className="zoom-badge static" aria-hidden="true"><AppIcon name={icon} size={16} /></span>
    </button>
  );
}

/** A plain <img> that can be zoomed (tap the photo). */
export function ZoomImage({ src, alt, className, fullSrc, testId, actions }: { src: string; alt: string; className?: string; fullSrc?: string; testId?: string; actions?: ReactNode }): ReactNode {
  return (
    <ZoomFrame src={fullSrc ?? src} alt={alt} actions={actions}>
      <img className={className} src={src} alt={alt} draggable={false} data-testid={testId} />
    </ZoomFrame>
  );
}
