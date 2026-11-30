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

/** A hotel the user may stay at. Shown on the map and in location labels only: no sessions, floor maps or stamps. */
export interface Hotel extends Venue {
  /** Official name, shown in the tap-to-open card. */
  full: string;
  address: string;
  /** Which edge of the circle carries the label, chosen so labels of neighboring places don't overlap. */
  labelSide: 'north' | 'south' | 'center';
}

// Add a hotel here and it shows up on the map and in location labels. Not part of VENUES on purpose
// (stamp rally, event filters, recommendations and floor maps all iterate VENUES).
// Coordinates: Amazon Location Places geocode of the street address. Excalibur's address and name
// searches differ by about 200 m, so the center is between them and r covers both.
// Luxor and Excalibur are not on the official campus map (south end of the Strip).
export const HOTELS: Hotel[] = [
  { id: 'luxor', name: 'Luxor', short: 'Luxor', full: 'Luxor Las Vegas', address: '3900 S Las Vegas Blvd, Las Vegas, NV 89119', lat: 36.0957, lng: -115.176, r: 170, labelSide: 'south' },
  { id: 'excalibur', name: 'Excalibur', short: 'Excalibur', full: 'Excalibur Hotel & Casino', address: '3850 S Las Vegas Blvd, Las Vegas, NV 89109', lat: 36.0987, lng: -115.176, r: 160, labelSide: 'center' },
  { id: 'harrahs', name: "Harrah's", short: "Harrah's", full: "Harrah's Las Vegas", address: '3475 S Las Vegas Blvd, Las Vegas, NV 89109', lat: 36.11964, lng: -115.17006, r: 150, labelSide: 'south' },
];

export const hotelById = (id?: string) => HOTELS.find((h) => h.id === id);

/** Venue or hotel by id (display only). */
export const placeById = (id?: string): Venue | undefined => venueById(id) ?? hotelById(id);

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

/** Display-only lookup over venues and hotels: the circle containing the point, nearest center wins. */
export function placeAt(lat: number, lng: number): Venue | undefined {
  let best: Venue | undefined;
  let bestD = Infinity;
  for (const v of [...VENUES, ...HOTELS]) {
    const d = distanceM({ lat, lng }, v);
    if (d <= v.r && d < bestD) {
      best = v;
      bestD = d;
    }
  }
  return best;
}

/** Place shown for a position event: from its coordinates when it has them (so hotels resolve), else its stored venue. */
export function placeOfEvent(e: { lat?: number; lng?: number; venue?: string }): Venue | undefined {
  return e.lat !== undefined && e.lng !== undefined ? placeAt(e.lat, e.lng) : placeById(e.venue);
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
