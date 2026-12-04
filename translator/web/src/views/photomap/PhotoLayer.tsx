import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import type * as maplibregl from 'maplibre-gl';
import { laDate } from '../../lib/eventsParse';
import { loadPhotoPoints } from '../../lib/photomap/load';
import { MAX_PINS } from '../../lib/photomap/locate';
import type { PhotoRef, SheetSource } from './PhotoSheet';
import { PAGE } from './PhotoSheet';

export type PhotoDay = 'today' | 'all';
export const CLUSTER_MAX_ZOOM = 16;
const SRC = 'photos';
/** Test seam, only installed with `?qa=1` in the URL (never in normal use). */
export const TEST_HOOKS = typeof location !== 'undefined' && new URLSearchParams(location.search).get('qa') === '1';

export interface PhotoStats {
  /** Photos in the chosen day range that have a position. */
  located: number;
  shown: number;
  capped: boolean;
  /** Photos considered (hidden excluded) in the chosen day range. */
  total: number;
  loaded: boolean;
}

const EMPTY: PhotoStats = { located: 0, shown: 0, capped: false, total: 0, loaded: false };

const toRef = (p: Record<string, unknown>): PhotoRef => ({ source: p.source as PhotoRef['source'], id: String(p.id), at: Number(p.at) });


/**
 * Adds a clustered GeoJSON photo layer (no DOM marker per photo). Data is read each time it is switched on and
 * when the day filter changes (always set again, so edits and hidden photos never go stale). It never depends on the team poll.
 */
export function usePhotoLayer(mapRef: MutableRefObject<maplibregl.Map | null>, ready: boolean, on: boolean, day: PhotoDay, colors: () => { cluster: string; point: string; ring: string }) {
  const [stats, setStats] = useState<PhotoStats>(EMPTY);
  const [sheet, setSheet] = useState<SheetSource | null>(null);
  const colorsRef = useRef(colors);
  colorsRef.current = colors;

  // Layers and click handlers: created once per map, shown/hidden by `on`.
  useEffect(() => {
    const m = mapRef.current;
    if (!m || !ready || !on) return;
    const vis = (v: 'visible' | 'none') => { for (const id of ['photos-cluster', 'photos-point']) if (m.getLayer(id)) m.setLayoutProperty(id, 'visibility', v); };
    if (!m.getSource(SRC)) {
      const c = colorsRef.current();
      m.addSource(SRC, { type: 'geojson', data: { type: 'FeatureCollection', features: [] }, cluster: true, clusterRadius: 50, clusterMaxZoom: CLUSTER_MAX_ZOOM });
      m.addLayer({
        id: 'photos-cluster', type: 'circle', source: SRC, filter: ['has', 'point_count'],
        paint: {
          'circle-color': c.cluster, 'circle-opacity': 0.85, 'circle-stroke-color': c.ring, 'circle-stroke-width': 2,
          'circle-radius': ['step', ['get', 'point_count'], 14, 5, 18, 20, 23, 100, 28],
        },
      });
      m.addLayer({
        id: 'photos-point', type: 'circle', source: SRC, filter: ['!', ['has', 'point_count']],
        paint: { 'circle-color': c.point, 'circle-radius': 7, 'circle-stroke-color': c.ring, 'circle-stroke-width': 2 },
      });
      const src = () => m.getSource(SRC) as maplibregl.GeoJSONSource;
      m.on('click', 'photos-cluster', (e) => {
        e.originalEvent.stopPropagation();
        const f = e.features?.[0];
        const cid = f?.properties?.cluster_id as number | undefined;
        if (cid === undefined) return;
        const total = Number(f!.properties!.point_count);
        void src().getClusterExpansionZoom(cid).then((z) => {
          if (z > CLUSTER_MAX_ZOOM) setSheet({ total, fetchPage: async (o, n) => (await src().getClusterLeaves(cid, n, o)).map((l) => toRef(l.properties ?? {})) });
          else m.easeTo({ center: (f!.geometry as unknown as { coordinates: [number, number] }).coordinates, zoom: z });
        });
      });
      m.on('click', 'photos-point', (e) => {
        e.originalEvent.stopPropagation();
        // Photos taken near one fix share its position, so open every pin under the finger.
        const r = 12;
        const hits = m.queryRenderedFeatures([[e.point.x - r, e.point.y - r], [e.point.x + r, e.point.y + r]], { layers: ['photos-point'] });
        const seen = new Set<string>();
        const refs = hits.map((h) => toRef(h.properties ?? {})).filter((p) => !seen.has(`${p.source}:${p.id}`) && seen.add(`${p.source}:${p.id}`)).sort((a, b) => b.at - a.at);
        if (refs.length) setSheet({ total: refs.length, fetchPage: async (o, n) => refs.slice(o, o + n) });
      });
      for (const l of ['photos-cluster', 'photos-point']) {
        m.on('mouseenter', l, () => (m.getCanvas().style.cursor = 'pointer'));
        m.on('mouseleave', l, () => (m.getCanvas().style.cursor = ''));
      }
    }
    vis('visible');
    return () => { try { vis('none'); } catch { /* map already removed */ } };
  }, [ready, on, mapRef]);

  // Data: only when switched on or the day filter changes.
  useEffect(() => {
    const m = mapRef.current;
    if (!m || !ready || !on) return;
    let live = true;
    void loadPhotoPoints({ maxPins: Number.POSITIVE_INFINITY }).then((r) => {
      if (!live) return;
      const today = laDate(Date.now());
      const inDay = day === 'today' ? r.points.filter((p) => laDate(p.effectiveAt) === today) : r.points;
      const pts = inDay.slice(0, MAX_PINS);
      setStats({ located: inDay.length, shown: pts.length, capped: inDay.length > MAX_PINS, total: r.total, loaded: true });
      const apply = () => (m.getSource(SRC) as maplibregl.GeoJSONSource | undefined)?.setData({
        type: 'FeatureCollection',
        features: pts.map((p) => ({ type: 'Feature', properties: { itemId: p.itemId, source: p.source, id: p.id, at: p.effectiveAt }, geometry: { type: 'Point', coordinates: [p.lng, p.lat] } })),
      });
      apply();
    });
    return () => { live = false; };
  }, [ready, on, day, mapRef]);

  // Test hook: a few read-only helpers (no photo data leaves the map).
  useEffect(() => {
    const m = mapRef.current;
    if (!m || !ready || !TEST_HOOKS) return;
    (window as unknown as { __photoMapView?: unknown }).__photoMapView = {
      rendered: () => {
        const fs = m.getSource(SRC) ? m.queryRenderedFeatures(undefined, { layers: ['photos-cluster', 'photos-point'] }) : [];
        return { clusters: fs.filter((f) => f.properties?.cluster).length, points: fs.filter((f) => !f.properties?.cluster).length, count: m.getSource(SRC) ? m.querySourceFeatures(SRC).length : 0 };
      },
      /** Screen position (relative to the map canvas) of a rendered cluster or point. */
      target: (kind: 'cluster' | 'point') => {
        const fs = m.queryRenderedFeatures(undefined, { layers: [kind === 'cluster' ? 'photos-cluster' : 'photos-point'] });
        const f = fs[0];
        if (!f) return null;
        const p = m.project((f.geometry as unknown as { coordinates: [number, number] }).coordinates);
        return { x: p.x, y: p.y };
      },
      zoomTo: (z: number, lng: number, lat: number) => m.jumpTo({ zoom: z, center: [lng, lat] }),
      pageSize: PAGE,
    };
    return () => { delete (window as unknown as { __photoMapView?: unknown }).__photoMapView; };
  }, [ready, mapRef]);

  return { stats, sheet, closeSheet: () => setSheet(null) };
}
