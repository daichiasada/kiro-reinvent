/**
 * ERGO mode choice. A single boolean in localStorage (no personal data, so a shared PC leaks nothing). Default off.
 * Never read from the URL: a shared link (#r=...) or a ?mode=ergo query must not switch ERGO on by itself.
 */
export const ERGO_KEY = 'reinvent-picker:ergo';

export function loadErgo(): boolean {
  try {
    return window.localStorage.getItem(ERGO_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveErgo(v: boolean): void {
  try {
    if (v) window.localStorage.setItem(ERGO_KEY, '1');
    else window.localStorage.removeItem(ERGO_KEY);
  } catch {
    /* ignore */
  }
}
