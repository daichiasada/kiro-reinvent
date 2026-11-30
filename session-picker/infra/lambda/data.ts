// Bundled by esbuild (json loader, .bin as Uint8Array). Same files the web build uses.
import eventsJson from '../../web/src/data/events.json';
import manifest from '../../web/src/data/eventVectors.json';
import titlesJa from '../../web/src/data/titlesJa.json';
import vecBin from '../../web/src/data/eventVectors.bin';
import { loadVectors, type PickerEvent } from '../../web/src/core';

export const events = (eventsJson as { events: PickerEvent[] }).events;
export const titles = titlesJa as Record<string, string>;
export const vectors = loadVectors(vecBin as unknown as Uint8Array, (manifest as { ids: string[] }).ids);
