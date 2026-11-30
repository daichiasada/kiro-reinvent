import { finishOp, saveCaptionText, startOp } from './log';
import { captionTextEnabled } from './settings';
import type { AnnounceData, CaptionLine } from './types';

/** Logs one detection of the announcement standby. Start when it opens; finish once the lines are in. Never throws. */
export function startAnnounceLog(at: number): string {
  try {
    return startOp('announce', { lines: 0, durationSec: 0, audioSec: 0, spoken: false, textSaved: false, reason: '', sensitivity: '' } satisfies AnnounceData, at);
  } catch {
    return '';
  }
}

export function finishAnnounceLog(id: string, at: number, lines: CaptionLine[], d: Omit<AnnounceData, 'lines' | 'textSaved'>) {
  try {
    if (!id) return;
    finishOp(id, { ...d, lines: lines.length, textSaved: captionTextEnabled() && lines.length > 0 });
    saveCaptionText(id, lines, at);
  } catch { /* ignore */ }
}
