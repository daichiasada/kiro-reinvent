import * as maplibregl from 'maplibre-gl';
import { useEffect, useMemo, useRef, useState } from 'react';
import { getConfig } from '../config';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Text } from '@astryxdesign/core/Text';
import { iconEl } from '../ui/icons';
import { laDate } from '../lib/eventsParse';
import { listFixes } from '../lib/timeline/locLog';
import { daysWithFixes, fixesOfDay, indexAt, shiftDay } from '../lib/timeline/ownTrack';
import { fmtDay, fmtTime } from '../lib/timeline/time';
import type { Fix } from '../lib/timeline/types';
import { placeAt, placeById } from '../lib/venues';
import { TEST_HOOKS } from './photomap/PhotoLayer';

type FC = Extract<Parameters<maplibregl.GeoJSONSource['setData']>[0], { type: 'FeatureCollection' }>;

/**
 * 自分の記録: the owner's own location samples (lib/timeline/locLog.ts, IndexedDB on this device) for any past day.
 * Nothing is uploaded and nothing here touches the shared team table or its 30-day window.
 */
export function OwnHistory(props: { initial: { day: string; at?: number } | null; tokenColor: (name: string) => string }) {
  const [fixes, setFixes] = useState<Fix[] | null>(null);
  const [day, setDay] = useState(() => props.initial?.day ?? laDate(Date.now()));
  const [idx, setIdx] = useState<number | null>(null); // null = follow `props.initial.at` once, then the last fix
  const wantAt = useRef(props.initial?.at);
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<maplibregl.Map | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => { void listFixes().then(setFixes).catch(() => setFixes([])); }, []);
  const dayFixes = useMemo(() => (fixes ? fixesOfDay(fixes, day) : []), [fixes, day]);
  const days = useMemo(() => (fixes ? daysWithFixes(fixes) : []), [fixes]);
  const cur = dayFixes.length ? Math.min(idx ?? indexAt(dayFixes, wantAt.current ?? Number.POSITIVE_INFINITY), dayFixes.length - 1) : -1;
  const pickDay = (d: string) => { if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return; wantAt.current = undefined; setIdx(null); setDay(d); };

  useEffect(() => {
    let m: maplibregl.Map;
    try {
      m = new maplibregl.Map({ container: el.current!, style: getConfig().mapStyleUrl, bounds: [[-115.18, 36.090], [-115.16, 36.132]], attributionControl: { compact: true } });
    } catch { return; }
    map.current = m;
    m.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
    m.on('load', () => {
      const empty = { type: 'FeatureCollection', features: [] } as FC;
      const accent = props.tokenColor('--color-accent');
      const ring = props.tokenColor('--color-background-surface');
      m.addSource('own-line', { type: 'geojson', data: empty });
      m.addSource('own-points', { type: 'geojson', data: empty });
      m.addSource('own-cur', { type: 'geojson', data: empty });
      m.addLayer({ id: 'own-line', type: 'line', source: 'own-line', paint: { 'line-color': accent, 'line-width': 3, 'line-opacity': 0.8 }, layout: { 'line-cap': 'round', 'line-join': 'round' } });
      m.addLayer({ id: 'own-points', type: 'circle', source: 'own-points', paint: { 'circle-color': accent, 'circle-radius': 4, 'circle-stroke-color': ring, 'circle-stroke-width': 1 } });
      m.addLayer({ id: 'own-cur', type: 'circle', source: 'own-cur', paint: { 'circle-color': props.tokenColor('--color-success'), 'circle-radius': 9, 'circle-stroke-color': ring, 'circle-stroke-width': 3 } });
      setReady(true);
    });
    m.on('error', (e: maplibregl.ErrorEvent) => console.warn('map error', e.error?.message));
    return () => { m.remove(); map.current = null; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Track and points of the chosen day.
  useEffect(() => {
    const m = map.current;
    if (!m || !ready) return;
    const coords = dayFixes.map((f) => [f.lng, f.lat] as [number, number]);
    const set = (id: string, features: FC['features']) => (m.getSource(id) as maplibregl.GeoJSONSource).setData({ type: 'FeatureCollection', features });
    set('own-line', coords.length > 1 ? [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: coords } }] : []);
    set('own-points', dayFixes.map((f) => ({ type: 'Feature', properties: { ts: f.ts }, geometry: { type: 'Point', coordinates: [f.lng, f.lat] } })));
    if (coords.length) {
      const b = coords.reduce((acc, c) => acc.extend(c), new maplibregl.LngLatBounds(coords[0], coords[0]));
      m.fitBounds(b, { padding: 48, maxZoom: 16, duration: 0 });
    }
  }, [dayFixes, ready]);

  // The selected sample.
  useEffect(() => {
    const m = map.current;
    if (!m || !ready) return;
    const f = cur >= 0 ? dayFixes[cur] : undefined;
    (m.getSource('own-cur') as maplibregl.GeoJSONSource).setData({ type: 'FeatureCollection', features: f ? [{ type: 'Feature', properties: { ts: f.ts }, geometry: { type: 'Point', coordinates: [f.lng, f.lat] } }] : [] });
  }, [dayFixes, cur, ready]);

  // Test seam (only with ?qa=1): what the view was given, not what was painted.
  useEffect(() => {
    if (!TEST_HOOKS) return;
    (window as unknown as { __ownTrack?: unknown }).__ownTrack = { ready, day, points: dayFixes.length, line: dayFixes.length > 1, selectedTs: cur >= 0 ? dayFixes[cur].ts : null, days };
    return () => { delete (window as unknown as { __ownTrack?: unknown }).__ownTrack; };
  }, [ready, day, dayFixes, cur, days]);

  const f = cur >= 0 ? dayFixes[cur] : undefined;
  const place = f ? (f.placeId ? placeById(f.placeId) : placeAt(f.lat, f.lng))?.name : undefined; // older samples may lack placeId
  return (
    <div className="own-history" data-testid="own-history">
      <div className="own-bar">
        <Button label="前の日" icon={iconEl('back')} onClick={() => pickDay(shiftDay(day, -1))} data-testid="own-prev" />
        <label className="field own-date">
          <Text type="label">日付 (ラスベガス時間)</Text>
          <input type="date" value={day} onChange={(e) => pickDay(e.target.value)} data-testid="own-date" />
        </label>
        <Button label="次の日" icon={iconEl('arrowRight')} onClick={() => pickDay(shiftDay(day, 1))} data-testid="own-next" />
      </div>
      <div className="map-wrap">
        <div ref={el} className="map" data-testid="own-map" />
        {fixes && dayFixes.length === 0 && (
          <div className="own-empty" data-testid="own-empty">
            <Banner status="info" collapsible={false} title={`${fmtDay(day)} の位置の記録はありません`}
              description={days.length === 0
                ? 'このスマホには位置の記録がまだありません。タイムラインの「位置の記録」をオンにすると、この端末だけに保存され、あとからいつでも見られます。'
                : `記録のある日: ${days.slice(0, 5).map(fmtDay).join('、')}${days.length > 5 ? ' ほか' : ''}。位置の記録がオフの間は残りません。`} />
          </div>
        )}
      </div>
      <div className="own-time">
        <input type="range" min={0} max={Math.max(dayFixes.length - 1, 0)} step={1} value={Math.max(cur, 0)} disabled={dayFixes.length < 2}
          aria-label="この日の時刻" onChange={(e) => setIdx(Number(e.target.value))} data-testid="own-slider" />
        <Text size="sm" color="secondary" textWrap="pretty" data-testid="own-readout">
          {f ? `${fmtTime(f.ts)}${place ? ` ${place}` : ''} (${cur + 1}/${dayFixes.length}点)` : '記録なし'}
        </Text>
      </div>
      <Text size="xsm" color="secondary" textWrap="pretty" className="own-note">この画面の位置はこの端末だけに保存された自分の記録です。どこにも送られません。チームの位置共有は30日間で消えます。</Text>
    </div>
  );
}
