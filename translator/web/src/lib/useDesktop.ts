import { useSyncExternalStore } from 'react';

/**
 * Desktop UI (Issue #35): a wide viewport driven by a mouse or trackpad. Landscape phones (915x412,
 * 740x360) have coarse pointers and no hover, so they keep the mobile UI that Issues #18/#23/#25/#27 rely on.
 * A narrow desktop window (< 900px) also keeps the mobile UI.
 */
export const DESKTOP_QUERY = '(min-width: 900px) and (pointer: fine) and (hover: hover)';

const subscribe = (cb: () => void) => {
  const mq = matchMedia(DESKTOP_QUERY);
  mq.addEventListener('change', cb);
  return () => mq.removeEventListener('change', cb);
};
const snapshot = () => matchMedia(DESKTOP_QUERY).matches;

export const isDesktopNow = snapshot;

/** True while the desktop layout applies; follows window resizes. */
export function useDesktop(): boolean {
  return useSyncExternalStore(subscribe, snapshot, () => false);
}
