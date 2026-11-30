/**
 * Operation log switches. Both default ON: the user asked for this log, it stays on this device, and it holds
 * no audio. The location log stays default OFF because it is more sensitive.
 */
const LOG = 'oplogOn';
const TEXT = 'oplogCaptionText';
const SHOW = 'tlShowOps';

const read = (k: string) => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage.getItem(k);
  } catch {
    return null;
  }
};
const write = (k: string, on: boolean) => {
  try {
    localStorage.setItem(k, on ? 'on' : 'off');
  } catch { /* storage unavailable: the switch is just not kept */ }
};

export const oplogEnabled = () => read(LOG) !== 'off';
export const setOplogEnabled = (on: boolean) => write(LOG, on);
export const captionTextEnabled = () => read(TEXT) !== 'off';
export const setCaptionTextEnabled = (on: boolean) => write(TEXT, on);
/** Timeline display only: whether operation items are shown (default shown). */
export const showOpsPref = () => read(SHOW) !== 'off';
export const setShowOpsPref = (on: boolean) => write(SHOW, on);
