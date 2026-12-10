// Card-sized facts about a saved caption text (first lines and summary overview), cached per run so the timeline does not
// read every long text again on each load. A write to the text row (putText, putSummary, delete) drops the entry; the
// updatedAt of the run is part of the key so a change made by another tab is noticed too.
import { readSummary } from '../captionSummary';
import { getText } from './db';

interface Meta { u: number; excerpt: string; overview: string }
const cache = new Map<string, Meta>();

export const dropTextMeta = (ids?: Iterable<string>) => { if (!ids) cache.clear(); else for (const id of ids) cache.delete(id); };

export async function textMeta(id: string, updatedAt: number): Promise<{ excerpt: string; overview: string }> {
  const hit = cache.get(id);
  if (hit && hit.u === updatedAt) return hit;
  const t = await getText(id).catch(() => undefined);
  const m: Meta = {
    u: updatedAt,
    overview: readSummary(t?.summary)?.overview ?? '',
    excerpt: (t?.lines ?? []).slice(0, 3).map((l) => l.ja || l.en).filter(Boolean).join(' / '),
  };
  cache.set(id, m);
  return m;
}
