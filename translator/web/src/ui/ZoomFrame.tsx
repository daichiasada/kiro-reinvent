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
 * `src` is what the Lightbox shows (pass the full-size image, not a thumbnail, when there is one).
 */
export function ZoomFrame({ src, alt, mode = 'cover', className, children }: { src: string; alt: string; mode?: 'cover' | 'corner'; className?: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <span className={`zoom-frame ${className ?? ''}`}>
      {children}
      <button type="button" className={`zoom-hit ${mode}`} aria-label={`${alt} を拡大`} onClick={() => setOpen(true)} data-testid="zoom-open">
        <span className="zoom-badge" aria-hidden="true"><AppIcon name="zoomIn" size={16} /></span>
      </button>
      {/* Portalled to <body>: a photo here can sit inside a BottomSheet (itself a <dialog>), and a nested
          <dialog> does not out-rank its ancestor dialog for hit-testing, so the viewer would be unclickable. */}
      {open && createPortal(<Lightbox isOpen onOpenChange={setOpen} media={{ src, alt }} hasZoom />, document.body)}
    </span>
  );
}

/** A plain <img> that can be zoomed (tap the photo). */
export function ZoomImage({ src, alt, className, fullSrc, testId }: { src: string; alt: string; className?: string; fullSrc?: string; testId?: string }): ReactNode {
  return (
    <ZoomFrame src={fullSrc ?? src} alt={alt}>
      <img className={className} src={src} alt={alt} draggable={false} data-testid={testId} />
    </ZoomFrame>
  );
}
