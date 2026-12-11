/** Hash cache key of a photo for share sync: item id, entry rev and byte size. A rotation bumps rev, so even an equal byte size cannot reuse a stale hash.
 * Item ids contain ':' (entry:<id>, cam:<id>), so the id is recovered by stripping the last two parts. */
export const photoHashKey = (id: string, rev: number, size: number) => `${id}:r${rev}:${size}`;

export function keyItemId(key: string): string {
  const a = key.lastIndexOf(':');
  if (a < 0) return key;
  const b = key.lastIndexOf(':', a - 1);
  // Old format `${id}:${size}` has no `:r<rev>` part: return the id before the size (it will not match a live id with rev, and is pruned).
  if (b < 0 || !/^r\d+$/.test(key.slice(b + 1, a))) return key.slice(0, a);
  return key.slice(0, b);
}
