/**
 * Link back to the official re:Invent 2026 event catalog.
 * The catalog has no public per-session page. `?search=<code>` opens the catalog with the code already in the search box
 * and the list filtered to that session (verified by scripts/probe-catalog-links.mjs, see docs/SOURCE_LINKS.md).
 */
export const CATALOG_URL = 'https://registration.awsevents.com/flow/awsevents/reinvent2026/eventcatalog/page/eventcatalog';

/** Pure. Returns null when there is no usable session code. Accepts an event or a bare code. */
export function sourceLink(src: string | { code?: string | null } | null | undefined): string | null {
  const raw = typeof src === 'string' ? src : src?.code;
  const code = (raw ?? '').trim();
  if (!/^[A-Za-z]{2,5}\d{2,4}(-[A-Za-z0-9]{1,6}){0,3}$/.test(code)) return null;
  return `${CATALOG_URL}?search=${encodeURIComponent(code)}`;
}
