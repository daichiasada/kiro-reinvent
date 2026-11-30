import { rebuildDays, sha256Hex, type PickerEvent, type PickerState, type StateResult } from './core';

/** Bundled catalog, loaded on demand (a separate chunk) because only HTML export and import need it. */
export interface Catalog {
  byId: Map<string, PickerEvent>;
  titles: Record<string, string>;
  /** First 16 hex of SHA-256 over the event ids joined by newline. */
  hash: string;
  count: number;
}
let cache: Promise<Catalog> | null = null;

export function loadCatalog(): Promise<Catalog> {
  cache ??= Promise.all([import('./data/events.json'), import('./data/titlesJa.json')]).then(([e, t]) => {
    const events = (e as unknown as { events: PickerEvent[] }).events;
    return {
      byId: new Map(events.map((x) => [x.id, x])),
      titles: (t as unknown as { default?: Record<string, string> }).default ?? (t as unknown as Record<string, string>),
      hash: sha256Hex(events.map((x) => x.id).join('\n')).slice(0, 16),
      count: events.length,
    };
  });
  return cache;
}

export const datasetOf = (c: Catalog): PickerState['dataset'] => ({ eventsHash: c.hash, count: c.count });

export const rebuild = (c: Catalog, r: StateResult) => rebuildDays(r, (id) => c.byId.get(id), (id) => c.titles[id]);
