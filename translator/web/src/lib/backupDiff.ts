/**
 * Decides whether a photo blob must be uploaded again. Size alone is not enough: a crop (or 元に戻す) can give a
 * different picture with the same byte size. Entries carry a `rev` counter that grows on every photo replacement, so the
 * stamp `<size>:<rev>` changes whenever the picture does. An older backup without stamps is read as `<size>:0`, so
 * unchanged old rows are not uploaded again.
 */
export const blobStamp = (size: number, rev?: number) => `${size}:${rev ?? 0}`;

export function needsUpload(key: string, stamp: string, prev?: { blobs?: Record<string, number>; blobStamps?: Record<string, string> }): boolean {
  if (!prev?.blobs || !(key in prev.blobs)) return true;
  const was = prev.blobStamps?.[key] ?? blobStamp(prev.blobs[key]);
  return was !== stamp;
}

/**
 * Keys of the previous backup that this backup no longer refers to (rows or photos deleted on the phone). Only keys under
 * `<prefix>blobs/` are ever returned, so nothing else in the bucket (data.json, the phone-to-PC `handson/inbox/` objects)
 * can be deleted by this cleanup, whatever an old data.json listed.
 */
export function staleKeys(had: Iterable<string>, now: Record<string, number>, prefix: string): string[] {
  const out: string[] = [];
  for (const k of had) if (k.startsWith(`${prefix}blobs/`) && !(k in now)) out.push(k);
  return out;
}
