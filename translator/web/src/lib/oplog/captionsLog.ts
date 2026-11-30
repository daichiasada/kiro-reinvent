import { finishOp, saveCaptionText, startOp, updateOp } from './log';
import { captionTextEnabled } from './settings';
import { HEARTBEAT_MS, type CaptionLine } from './types';

/** What CaptionsView reports about the running session. */
export interface CaptionsSnapshot {
  lines: CaptionLine[];
  ar: boolean;
}

/**
 * Logs one captions session. Call when the captions start; call the returned function when they stop.
 * Saves every HEARTBEAT_MS and when the page is hidden, never per line. Never throws.
 */
export function logCaptions(snap: () => CaptionsSnapshot): () => void {
  let id = '';
  const at = Date.now();
  const write = (final: boolean) => {
    try {
      const s = snap();
      const data = { lines: s.lines.length, ar: s.ar, textSaved: captionTextEnabled() && s.lines.length > 0, stability: 'high' };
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
  return () => {
    clearInterval(timer);
    window.removeEventListener('pagehide', hide);
    write(true);
  };
}
