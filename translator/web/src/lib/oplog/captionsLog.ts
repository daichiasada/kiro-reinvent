import { finishOp, saveCaptionText, startOp, updateOp } from './log';
import { captionTextEnabled } from './settings';
import { HEARTBEAT_MS, type CaptionLine } from './types';

/** What CaptionsView reports about the running session. */
export interface CaptionsSnapshot {
  lines: CaptionLine[];
  ar: boolean;
  /** Memo photo entries taken while the captions ran (linked to this record). */
  photoIds?: string[];
}

/** The function that ends the log, plus `flush` to save now (used right after a photo so the link is not lost). */
export type CaptionsLogHandle = (() => void) & { flush: () => void; id: string; at: number };

/**
 * Logs one captions session. Call when the captions start; call the returned function when they stop.
 * Saves every HEARTBEAT_MS and when the page is hidden, never per line. Never throws.
 */
export function logCaptions(snap: () => CaptionsSnapshot): CaptionsLogHandle {
  let id = '';
  const at = Date.now();
  const write = (final: boolean) => {
    try {
      const s = snap();
      const data = { lines: s.lines.length, ar: s.ar, textSaved: captionTextEnabled() && s.lines.length > 0, stability: 'high', photoIds: s.photoIds ?? [] };
      if (final) finishOp(id, data);
      else updateOp(id, data);
      saveCaptionText(id, s.lines, at);
    } catch { /* ignore */ }
  };
  try {
    id = startOp('captions', { lines: 0, ar: snap().ar, textSaved: false, stability: 'high' }, at);
  } catch { /* ignore */ }
  const timer = setInterval(() => write(false), HEARTBEAT_MS);
  const hide = () => write(false);
  window.addEventListener('pagehide', hide);
  const stop = () => {
    clearInterval(timer);
    window.removeEventListener('pagehide', hide);
    write(true);
  };
  return Object.assign(stop, { flush: () => write(false), id, at });
}
