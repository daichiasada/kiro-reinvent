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
