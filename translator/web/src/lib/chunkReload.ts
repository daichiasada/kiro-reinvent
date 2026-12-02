/**
 * After a deploy the old hashed chunks are gone and CloudFront answers the missing file with
 * index.html (HTTP 200). A tab that was left open then fails to import a lazy view. Reloading
 * fetches the new index.html and the new chunk names.
 */
const KEY = 'chunk-reload-at';
const WINDOW_MS = 60_000;

const CHUNK_ERROR = /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|ChunkLoadError|(?:module|script)[^]*text\/html|text\/html[^]*(?:module|script)/i;

export function isChunkError(err: unknown): boolean {
  const msg = err instanceof Error ? `${err.name} ${err.message}` : String(err ?? '');
  return CHUNK_ERROR.test(msg);
}

/** Reloads once per minute at most. Returns true when a reload was started. */
export function reloadOnceForChunkError(): boolean {
  try {
    const last = Number(sessionStorage.getItem(KEY) ?? 0);
    if (Date.now() - last < WINDOW_MS) return false;
    sessionStorage.setItem(KEY, String(Date.now()));
  } catch {
    return false;
  }
  location.reload();
  return true;
}

export function installGlobalHandlers() {
  // Vite fires this when a preloaded chunk (or its CSS) fails to load.
  window.addEventListener('vite:preloadError', (e) => {
    if (reloadOnceForChunkError()) e.preventDefault();
  });
  // Logging only: a stray async error must never blank the UI.
  window.addEventListener('error', (e) => console.error('[window.error]', e.error ?? e.message));
  window.addEventListener('unhandledrejection', (e) => console.error('[unhandledrejection]', e.reason));
}
