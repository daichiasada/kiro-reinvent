export interface Venue {
  id: string;
  name: string;
  short: string;
  lat: number;
  lng: number;
  /** Geofence radius in meters (covers the building footprint). */
  r: number;
}

// The six conference venues on the official re:Invent 2026 campus map
// (registration.awsevents.com "Venues and Hotels" PDF). Coordinates were
// geocoded from street addresses with Amazon Location Places.
export const VENUES: Venue[] = [
  { id: 'venetian', name: 'The Venetian / Palazzo', short: 'Venetian', lat: 36.12117, lng: -115.16965, r: 300 },
  { id: 'caesars-forum', name: 'Caesars Forum (会場のみ)', short: 'Forum', lat: 36.11837, lng: -115.16628, r: 170 },
  { id: 'caesars-palace', name: 'Caesars Palace', short: 'Caesars', lat: 36.11601, lng: -115.17474, r: 260 },
  { id: 'wynn', name: 'Wynn', short: 'Wynn', lat: 36.12709, lng: -115.16666, r: 200 },
  { id: 'encore', name: 'Encore', short: 'Encore', lat: 36.12947, lng: -115.16462, r: 170 },
  { id: 'mgm', name: 'MGM Grand', short: 'MGM', lat: 36.10342, lng: -115.16841, r: 300 },
];

export const venueById = (id?: string) => VENUES.find((v) => v.id === id);

/** Floor maps that cover the whole campus rather than one venue. */
export const CAMPUS_ID = 'campus';

/** Great-circle distance in meters. */
export function distanceM(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Client-side geofence: the venue whose circle contains the point (nearest wins). */
export function venueAt(lat: number, lng: number): Venue | undefined {
  let best: Venue | undefined;
  let bestD = Infinity;
  for (const v of VENUES) {
    const d = distanceM({ lat, lng }, v);
    if (d <= v.r && d < bestD) {
      best = v;
      bestD = d;
    }
  }
  return best;
}

/** Polygon approximating a venue circle (for map rendering). */
export function circle(v: Venue, steps = 48): [number, number][] {
  const pts: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * 2 * Math.PI;
    const dLat = (v.r * Math.cos(a)) / 111320;
    const dLng = (v.r * Math.sin(a)) / (111320 * Math.cos((v.lat * Math.PI) / 180));
    pts.push([v.lng + dLng, v.lat + dLat]);
  }
  return pts;
}
