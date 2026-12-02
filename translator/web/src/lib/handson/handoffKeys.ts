/** Pure helpers for the phone-to-PC hand-off (handoff.ts). Kept free of AWS imports so scripts/handson-check.mjs can run them. */
export const ID_RE = /^[A-Za-z0-9_-]{1,80}$/;

/** Pure: the id of every complete hand-off item (a .json file) in an object-key listing, minus ids already imported. */
export function pendingIds(keys: string[], prefix: string, done: Set<string>): string[] {
  const out: string[] = [];
  for (const k of keys) {
    if (!k.startsWith(prefix) || !k.endsWith('.json')) continue;
    const id = k.slice(prefix.length, -'.json'.length);
    if (ID_RE.test(id) && !done.has(id)) out.push(id);
  }
  return out;
}
