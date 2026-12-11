import 'maplibre-gl/dist/maplibre-gl.css';
import * as maplibregl from 'maplibre-gl';
// Bundle MapLibre's module worker with Vite; by default it is looked up next to
// the library file, which does not exist after bundling.
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import { takeFloorRequest, noteCheckin } from '../lib/events';
import { laDate } from '../lib/eventsParse';
import { openTimelineAt, settleMapRequest, settleOwnRequest, takeMapRequest, takeOwnRequest } from '../lib/timeline/link';
import { OwnHistory } from './OwnHistory';
import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { getConfig } from '../config';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { BottomSheet } from '@astryxdesign/core/BottomSheet';
import { Button } from '@astryxdesign/core/Button';
import { IconButton } from '@astryxdesign/core/IconButton';
import { List, ListItem } from '@astryxdesign/core/List';
import { ToggleButton } from '@astryxdesign/core/ToggleButton';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Stack } from '@astryxdesign/core/Stack';
import { Selector } from '@astryxdesign/core/Selector';
import { Switch } from '@astryxdesign/core/Switch';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { AppIcon, iconEl, type IconKey } from '../ui/icons';
import './place.css';
import { errorMessage, myIdentityId } from '../lib/aws';
import { startSharing, stopSharing, useGeoShare } from '../lib/geoShare';
import {
  DAY_MS, ago, defaultName, deleteMyHistory, floorLabel, floorMapUrl, historyText, listEvents, listFloorMaps, listProfiles, postEvent, saveProfile, sortFloors,
  transitions, uploadFloorMap, walkedMeters, type FloorMap, type PosEvent, type Profile,
} from '../lib/team';
import { usePhotoLayer, type PhotoDay } from './photomap/PhotoLayer';
import { PhotoSheet, clearGroupCache } from './photomap/PhotoSheet';
import { clearThumbs } from '../lib/photomap/thumbs';
import { createRoot } from 'react-dom/client';
import { CAMPUS_ID, HOTELS, VENUES, circle, placeById, placeOfEvent, venueById } from '../lib/venues';

maplibregl.setWorkerUrl(workerUrl);

const POLL_MS = 10_000;
const FALLBACK_COLOR = '#94a3b8'; // member color when a profile is unknown (data fallback, not chrome)

/** Resolve a theme token to an rgb() string. MapLibre cannot parse oklch() or color-mix(). */
function tokenColor(name: string) {
  const probe = document.createElement('span');
  probe.style.color = `var(${name})`;
  document.body.append(probe);
  const resolved = getComputedStyle(probe).color;
  probe.remove();
  const ctx = document.createElement('canvas').getContext('2d')!;
  ctx.fillStyle = '#000';
  ctx.fillStyle = resolved;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
  return `rgb(${r}, ${g}, ${b})`;
}

/** First letter shown inside a member dot. */
const initial = (name: string) => name.slice(0, 1).toUpperCase();

/** Avatar dot in the member's own color (the color is user data, so it is set inline). */
function Dot({ name, color, size = 'md', me = false }: { name: string; color: string; size?: 'sm' | 'md'; me?: boolean }) {
  return <span className={`dot ${size} ${me ? 'me' : ''}`} style={{ background: color }} aria-hidden="true">{initial(name)}</span>;
}

/** Team map: live positions, 30-day trails/replay, and floor-map check-ins. */
export function MapView() {
  // The イベント tab can open a venue's floor maps directly.
  const [requested] = useState(() => takeFloorRequest());
  // The タイムライン tab can open the map at a place (and the time of an item, within the 30-day replay window).
  const [fromTimeline, setFromTimeline] = useState(() => takeMapRequest());
  // Old timeline items open 自分の記録 (the owner's own local history) for that day.
  const [ownReq] = useState(() => takeOwnRequest());
  const [mode, setMode] = useState<'map' | 'floor' | 'own'>(ownReq ? 'own' : requested ? 'floor' : 'map');
  const [floorVenue, setFloorVenue] = useState<string | null>(requested?.venue ?? null);
  const [floorId, setFloorId] = useState<string | null>(null);
  const openFloor = useCallback((venue: string | null, mapId: string | null = null) => { setFloorVenue(venue); setFloorId(mapId); setMode('floor'); }, []);
  const [me, setMe] = useState<string>();
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [events, setEvents] = useState<PosEvent[]>([]);
  const [floorMaps, setFloorMaps] = useState<FloorMap[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const [t, setT] = useState<number | null>(null); // null = live
  const [playing, setPlaying] = useState(false);
  const [focus, setFocus] = useState<string | null>(null);
  const [flyTo] = useState(() => (fromTimeline ? { place: fromTimeline.place, nonce: 1 } : null));
  // Photos are switched on only for the first map shown after arriving from the timeline; a floor round trip must not re-apply it.
  const arrival = useRef(fromTimeline !== null);
  useEffect(() => { settleMapRequest(); settleOwnRequest(); }, []);
  const lastTs = useRef(0);

  // ---- data sync (polling; tiny team, so a GSI Query every 10 s is cheap) ----
  const refresh = useCallback(async (full = false) => {
    try {
      if (full) lastTs.current = 0;
      const fresh = await listEvents(lastTs.current);
      const cutoff = Date.now() - DAY_MS;
      setEvents((prev) => {
        const merged = full ? fresh : [...prev, ...fresh];
        const seen = new Set<string>();
        return merged.filter((e) => e.ts > cutoff && !seen.has(`${e.id}${e.ts}`) && seen.add(`${e.id}${e.ts}`)).sort((a, b) => a.ts - b.ts);
      });
      if (fresh.length) lastTs.current = Math.max(lastTs.current, ...fresh.map((e) => e.ts));
      setProfiles(await listProfiles());
      setNow(Date.now());
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);

  useEffect(() => {
    void (async () => {
      const id = await myIdentityId();
      setMe(id);
      const ps = await listProfiles();
      if (!ps.some((p) => p.id === id)) await saveProfile(await defaultName());
      await refresh(true);
      // Set the replay time once, after the first load, so the 60 s full refresh cannot reset it.
      const want = fromTimeline?.at;
      if (want !== undefined && want <= Date.now() && Date.now() - want <= DAY_MS) { setPlaying(false); setT(want); }
      const maps = await listFloorMaps().catch(() => []);
      setFloorMaps(maps);
      // A deep link (/?tab=map&venue=..&floor=..) or re:Voice can ask for one floor of the venue.
      const wanted = requested?.floor !== undefined && maps.find((m) => m.venue === requested.venue && m.level === requested.floor);
      if (wanted) setFloorId((cur) => cur ?? wanted.id);
    })().catch((err) => setError(errorMessage(err)));
    // Incremental polls pick up new positions; a full reload every minute also
    // reflects teammates who deleted their history.
    let n = 0;
    const timer = setInterval(() => document.visibilityState === 'visible' && void refresh(++n % 6 === 0), POLL_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  // ---- replay ----
  const start = now - DAY_MS;
  useEffect(() => {
    if (!playing) return;
    const step = DAY_MS / 240; // 30 days in 24 s (240 ticks x 100 ms)
    const timer = setInterval(() => {
      setT((cur) => {
        const next = (cur ?? start) + step;
        if (next >= Date.now()) {
          setPlaying(false);
          return null;
        }
        return next;
      });
    }, 100);
    return () => clearInterval(timer);
  }, [playing, start]);

  const at = t ?? now;
  const visible = useMemo(() => events.filter((e) => e.ts <= at), [events, at]);
  const nameOf = useCallback((id: string) => profiles.find((p) => p.id === id)?.name ?? '?', [profiles]);
  const colorOf = useCallback((id: string) => profiles.find((p) => p.id === id)?.color ?? FALLBACK_COLOR, [profiles]);
  const mapName = useCallback((id: string) => {
    const m = floorMaps.find((x) => x.id === id);
    return m && (m.level === undefined ? m.name : floorLabel(m.level));
  }, [floorMaps]);

  return (
    <div className="mapview">
      <div className="map-modes">
        <SegmentedControl label="表示" layout="fill" value={mode} onChange={(v) => setMode(v as 'map' | 'floor' | 'own')}>
          <SegmentedControlItem value="map" label="会場マップ" icon={iconEl('map', 16)} data-testid="map-mode-map" />
          <SegmentedControlItem value="floor" label="フロア図" icon={iconEl('building', 16)} data-testid="map-mode-floor" />
          <SegmentedControlItem value="own" label="自分の記録" icon={iconEl('clock', 16)} data-testid="map-mode-own" />
        </SegmentedControl>
      </div>
      {error && <div className="map-note"><Banner status="error" title="位置を同期できません" description={error} collapsible={false} /></div>}

      {mode === 'own' ? (
        <OwnHistory initial={ownReq} tokenColor={tokenColor} />
      ) : mode === 'map' ? (
        <MapCanvas flyTo={flyTo} arrival={arrival} events={visible} at={at} me={me} focus={focus} nameOf={nameOf} colorOf={colorOf} onVenue={(v) => openFloor(v)} />
      ) : (
        <FloorPanel maps={floorMaps} events={visible} at={at} me={me} nameOf={nameOf} colorOf={colorOf}
          venue={floorVenue} mapId={floorId} onOpen={openFloor}
          onUploaded={(m) => setFloorMaps((ms) => [...ms, m])}
          onCheckin={async (e) => { await postEvent(e); noteCheckin(e.venue); await refresh(); }} />
      )}

      {mode !== 'own' && fromTimeline && (
        <div className="map-note inline" data-testid="map-from-timeline">
          <Banner status="info" collapsible={false}
            title={`タイムラインから: ${placeById(fromTimeline.place)?.name ?? fromTimeline.place}`}
            description={fromTimeline.at !== undefined ? `${new Date(fromTimeline.at).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })} の時点の位置を表示しています。` : '地図は30日間分の位置しか残らないため、場所だけを表示しています。'}
            isDismissable onDismiss={() => setFromTimeline(null)} dismissLabel="閉じる" />
        </div>
      )}
      {mode !== 'own' && <>
      <div className="map-timeline-link">
        <Button label="タイムラインで見る" icon={iconEl('timeline')} onClick={() => openTimelineAt({ day: laDate(at), ...(mode === 'floor' && floorVenue ? { placeId: floorVenue } : {}) })} data-testid="map-open-timeline" />
      </div>
      <TimeBar start={start} now={now} t={t} playing={playing}
        onChange={(v) => { setPlaying(false); setFromTimeline(null); setT(v >= now - 60_000 ? null : v); }}
        onPlay={() => { setFromTimeline(null); if (!playing && t === null) setT(start); setPlaying(!playing); }} />

      <TeamPanel me={me} profiles={profiles} events={visible} at={at} live={t === null} nameOf={nameOf} colorOf={colorOf} mapName={mapName}
        onFocus={(id) => { setMode('map'); setFocus(id); setTimeout(() => setFocus(null), 100); }}
        onRenamed={(p) => setProfiles((ps) => [...ps.filter((x) => x.id !== p.id), p])}
        onDeleted={() => refresh(true)} collapseKey={mode === 'floor' && floorVenue ? `${floorVenue}` : ''} />
      </>}
    </div>
  );
}

// ======================= Map =======================
function latestGps(events: PosEvent[]) {
  const m = new Map<string, PosEvent>();
  for (const e of events) if (e.kind === 'gps' && e.lat !== undefined) m.set(e.id, e);
  return m;
}

function MapCanvas(props: { flyTo: { place: string; nonce: number } | null; arrival: MutableRefObject<boolean>; events: PosEvent[]; at: number; me?: string; focus: string | null; nameOf: (id: string) => string; colorOf: (id: string) => string; onVenue: (id: string) => void }) {
  const onVenue = useRef(props.onVenue);
  onVenue.current = props.onVenue;
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<maplibregl.Map | null>(null);
  const markers = useRef(new Map<string, maplibregl.Marker>());
  const [ready, setReady] = useState(false);
  const [mapError, setMapError] = useState<string | null>(null);
  // Photo layer (Issue #26): default OFF, both choices persist.
  const [photosOn, setPhotosOn] = useState(() => props.arrival.current || localStorage.getItem('photoMapOn') === '1'); // arriving from the timeline turns it on for this visit only
  const [photoDay, setPhotoDay] = useState<PhotoDay>(() => (props.arrival.current || localStorage.getItem('photoMapDay') === 'all' ? 'all' : 'today'));
  const photos = usePhotoLayer(map, ready, photosOn, photoDay, () => ({ cluster: tokenColor('--color-info'), point: tokenColor('--color-info'), ring: tokenColor('--color-background-surface') }));
  useEffect(() => { props.arrival.current = false; return () => { clearThumbs(); clearGroupCache(); }; }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let m: maplibregl.Map;
    try {
      m = new maplibregl.Map({
        container: el.current!,
        style: getConfig().mapStyleUrl,
        bounds: [[-115.18, 36.090], [-115.16, 36.132]],
        fitBoundsOptions: { padding: { top: 24, bottom: 56, left: 24, right: 24 } },
        attributionControl: { compact: true },
      });
    } catch (err) {
      setMapError(errorMessage(err));
      return;
    }
    map.current = m;
    m.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
    m.on('load', () => {
      m.addSource('venues', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: VENUES.map((v) => ({ type: 'Feature', properties: { id: v.id }, geometry: { type: 'Polygon', coordinates: [circle(v)] } })) },
      });
      const accent = tokenColor('--color-accent');
      m.addLayer({ id: 'venues-fill', type: 'fill', source: 'venues', paint: { 'fill-color': accent, 'fill-opacity': 0.2 } });
      m.addLayer({ id: 'venues-line', type: 'line', source: 'venues', paint: { 'line-color': accent, 'line-width': 2 } });
      m.on('click', 'venues-fill', (e) => {
        if (m.queryRenderedFeatures(e.point, { layers: ['hotels-fill'] }).length) return; // a hotel on top wins
        const photoLayers = ['photos-cluster', 'photos-point'].filter((l) => m.getLayer(l));
        if (photoLayers.length && m.queryRenderedFeatures(e.point, { layers: photoLayers }).length) return; // a photo pin on top wins
        const id = e.features?.[0]?.properties?.id;
        if (id) onVenue.current(id);
      });
      m.on('mouseenter', 'venues-fill', () => (m.getCanvas().style.cursor = 'pointer'));
      m.on('mouseleave', 'venues-fill', () => (m.getCanvas().style.cursor = ''));
      // Hotels: separate source and look (warning/amber), tap opens a small card, never a floor map.
      m.addSource('hotels', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: HOTELS.map((h) => ({ type: 'Feature', properties: { id: h.id }, geometry: { type: 'Polygon', coordinates: [circle(h)] } })) },
      });
      const stay = tokenColor('--color-warning');
      m.addLayer({ id: 'hotels-fill', type: 'fill', source: 'hotels', paint: { 'fill-color': stay, 'fill-opacity': 0.2 } });
      m.addLayer({ id: 'hotels-line', type: 'line', source: 'hotels', paint: { 'line-color': stay, 'line-width': 2, 'line-dasharray': [2, 1] } });
      const showHotel = (id: string) => {
        const h = HOTELS.find((x) => x.id === id);
        if (!h) return;
        const card = document.createElement('div');
        card.className = 'hotel-card';
        card.setAttribute('data-testid', 'hotel-card');
        const title = Object.assign(document.createElement('strong'), { textContent: h.full });
        const addr = Object.assign(document.createElement('span'), { textContent: h.address });
        const note = Object.assign(document.createElement('span'), { className: 'note', textContent: '宿泊先 (会議の会場ではありません)' });
        card.append(title, addr, note);
        new maplibregl.Popup({ offset: 12, maxWidth: '16rem' }).setLngLat([h.lng, h.lat]).setDOMContent(card).addTo(m);
      };
      m.on('click', 'hotels-fill', (e) => {
        const photoLayers = ['photos-cluster', 'photos-point'].filter((l) => m.getLayer(l));
        if (photoLayers.length && m.queryRenderedFeatures(e.point, { layers: photoLayers }).length) return; // a photo pin on top wins
        const id = e.features?.[0]?.properties?.id; if (id) showHotel(id); });
      m.on('mouseenter', 'hotels-fill', () => (m.getCanvas().style.cursor = 'pointer'));
      m.on('mouseleave', 'hotels-fill', () => (m.getCanvas().style.cursor = ''));
      for (const h of HOTELS) {
        const div = document.createElement('div');
        div.className = 'hotel-label';
        const ic = document.createElement('span');
        ic.className = 'ic';
        createRoot(ic).render(iconEl('hotel', 16));
        div.append(ic, h.short);
        div.setAttribute('role', 'button');
        div.tabIndex = 0;
        div.setAttribute('aria-label', `${h.full} (宿泊先) の案内を開く`);
        div.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); showHotel(h.id); } });
        div.addEventListener('click', (e) => { e.stopPropagation(); showHotel(h.id); });
        const dir = { north: 1, south: -1, center: 0 }[h.labelSide];
        const anchor = { north: 'bottom', south: 'top', center: 'center' }[h.labelSide] as maplibregl.PositionAnchor;
        new maplibregl.Marker({ element: div, anchor }).setLngLat([h.lng, h.lat + (dir * h.r) / 111320]).addTo(m);
      }
      m.addSource('trails', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      m.addLayer({ id: 'trails', type: 'line', source: 'trails', paint: { 'line-color': ['get', 'color'], 'line-width': 3, 'line-opacity': 0.8 }, layout: { 'line-cap': 'round', 'line-join': 'round' } });
      // Venue names as DOM labels (native Japanese/English fonts, no glyph download).
      for (const v of VENUES) {
        const div = document.createElement('div');
        div.className = 'venue-label';
        div.textContent = v.short;
        div.append(Object.assign(document.createElement('span'), { className: 'chev', ariaHidden: 'true' }));
        div.setAttribute('role', 'button');
        div.tabIndex = 0;
        div.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onVenue.current(v.id); } });
        div.setAttribute('aria-label', `${v.name}のフロア図を開く`);
        div.addEventListener('click', (e) => { e.stopPropagation(); onVenue.current(v.id); });
        // Label sits on the circle's north edge so member markers in the middle don't hide it.
        new maplibregl.Marker({ element: div, anchor: 'bottom' }).setLngLat([v.lng, v.lat + v.r / 111320]).addTo(m);
      }
      setReady(true);
    });
    m.on('error', (e: maplibregl.ErrorEvent) => console.warn('map error', e.error?.message));
    return () => {
      markers.current.clear();
      m.remove();
      map.current = null;
    };
  }, []);

  // Trails + member markers.
  useEffect(() => {
    const m = map.current;
    if (!m || !ready) return;
    const byMember = new Map<string, [number, number][]>();
    for (const e of props.events) {
      if (e.kind !== 'gps' || e.lat === undefined || (e.acc ?? 0) > 100) continue;
      (byMember.get(e.id) ?? byMember.set(e.id, []).get(e.id)!).push([e.lng!, e.lat]);
    }
    (m.getSource('trails') as maplibregl.GeoJSONSource).setData({
      type: 'FeatureCollection',
      features: [...byMember].filter(([, c]) => c.length > 1).map(([id, coordinates]) => ({ type: 'Feature', properties: { color: props.colorOf(id) }, geometry: { type: 'LineString', coordinates } })),
    });

    const latest = latestGps(props.events);
    for (const [id, mk] of markers.current) if (!latest.has(id)) { mk.remove(); markers.current.delete(id); }
    for (const [id, e] of latest) {
      let mk = markers.current.get(id);
      if (!mk) {
        const div = document.createElement('div');
        div.className = 'member-marker';
        mk = new maplibregl.Marker({ element: div, anchor: 'bottom' }).setLngLat([e.lng!, e.lat!]).addTo(m);
        markers.current.set(id, mk);
      }
      const div = mk.getElement();
      const stale = props.at - e.ts > 15 * 60_000;
      div.replaceChildren();
      const dot = Object.assign(document.createElement('span'), { className: `dot md ${id === props.me ? 'me' : ''}`, textContent: initial(props.nameOf(id)) });
      dot.style.background = props.colorOf(id);
      const label = Object.assign(document.createElement('span'), { className: 'name', textContent: `${props.nameOf(id)}${id === props.me ? ' (自分)' : ''} · ${ago(e.ts, props.at)}` });
      div.append(dot, label);
      div.classList.toggle('stale', stale);
      mk.setLngLat([e.lng!, e.lat!]);
    }
  }, [props.events, props.at, props.me, props.nameOf, props.colorOf, ready]);

  useEffect(() => {
    const p = props.flyTo && placeById(props.flyTo.place);
    if (p && ready && map.current) map.current.flyTo({ center: [p.lng, p.lat], zoom: 16 });
  }, [props.flyTo, ready]);

  useEffect(() => {
    const e = props.focus && latestGps(props.events).get(props.focus);
    if (e && map.current) map.current.flyTo({ center: [e.lng!, e.lat!], zoom: 16 });
  }, [props.focus, props.events]);

  return (
    <>
      <Stack direction="horizontal" align="center" gap={2} className="map-photo-bar">
        <ToggleButton label="写真" icon={iconEl('image')} isPressed={photosOn} data-testid="photo-toggle"
          onPressedChange={(v) => { setPhotosOn(v); localStorage.setItem('photoMapOn', v ? '1' : '0'); }} />
        {photosOn && (
          <SegmentedControl label="写真の期間" value={photoDay} onChange={(v) => { setPhotoDay(v as PhotoDay); localStorage.setItem('photoMapDay', v); }}>
            <SegmentedControlItem value="today" label="今日だけ" data-testid="photo-day-today" />
            <SegmentedControlItem value="all" label="すべて" data-testid="photo-day-all" />
          </SegmentedControl>
        )}
      </Stack>
    <div className="map-wrap">
      <div ref={el} className="map" data-testid="map" />
      {photosOn && photos.stats.loaded && (photos.stats.located === 0 || photos.stats.capped) && (
        <Stack className="map-photo-note" data-testid="photo-note">
          <Text size="xsm" color="secondary" textWrap="pretty">
            {photos.stats.located === 0 ? '位置情報つきの写真がありません。タイムラインの位置記録をオンにすると、写真が地図に表示されます' : `${photos.stats.located}枚のうち最新の${photos.stats.shown}枚を表示`}
          </Text>
        </Stack>
      )}
      <PhotoSheet source={photos.sheet} onClose={photos.closeSheet} />
      {mapError && <div className="map-note"><Banner status="error" title="地図を表示できません" description={mapError} collapsible={false} /></div>}
    </div>
    </>
  );
}

// ======================= Time bar =======================
function TimeBar(props: { start: number; now: number; t: number | null; playing: boolean; onChange: (v: number) => void; onPlay: () => void }) {
  const v = props.t ?? props.now;
  const label = props.t === null ? 'LIVE' : new Date(v).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' });
  return (
    <div className="timebar">
      <IconButton icon={iconEl(props.playing ? 'pause' : 'play')} label={props.playing ? '一時停止' : '30日間を再生'} onClick={props.onPlay} data-testid="map-play" />
      <input type="range" min={props.start} max={props.now} step={60_000} value={v} aria-label="表示する時刻"
        onChange={(e) => props.onChange(Number(e.target.value))} />
      <Button label={label} variant={props.t === null ? 'primary' : 'secondary'} onClick={() => props.onChange(props.now)} aria-label="現在に戻る" data-testid="map-live" />
    </div>
  );
}

// ======================= Team panel =======================
const HIST_ICON: Record<'enter' | 'leave' | 'checkin', IconKey> = { enter: 'enter', leave: 'signOut', checkin: 'pin' };

function TeamPanel(props: {
  me?: string; profiles: Profile[]; events: PosEvent[]; at: number; live: boolean;
  nameOf: (id: string) => string; colorOf: (id: string) => string; mapName: (id: string) => string | undefined;
  onFocus: (id: string) => void; onRenamed: (p: Profile) => void; onDeleted: () => void;
  /** Changes when a floor view opens; the panel then collapses to give the plan room. */
  collapseKey: string;
}) {
  const geo = useGeoShare();
  const [tab, setTab] = useState<'members' | 'history'>('members');
  const [open, setOpen] = useState(!geo.on);
  useEffect(() => { if (props.collapseKey) setOpen(false); }, [props.collapseKey]);
  const latest = latestGps(props.events);
  const lastAny = new Map<string, PosEvent>();
  for (const e of props.events) lastAny.set(e.id, e);
  const hist = transitions(props.events, props.mapName);
  const myName = props.profiles.find((p) => p.id === props.me)?.name ?? '';
  const [name, setName] = useState(myName);
  useEffect(() => setName(myName), [myName]);

  const rename = async (value: string) => {
    if (value.trim() && value.trim() !== myName) props.onRenamed(await saveProfile(value));
  };
  const wipe = async () => {
    if (!confirm('自分の位置履歴 (30日間分) をすべて削除しますか?')) return;
    await deleteMyHistory();
    props.onDeleted();
  };

  const summary = geo.on
    ? `位置を共有中${geo.last ? ` ±${geo.last.acc}m${placeOfEvent(geo.last) ? ` · ${placeOfEvent(geo.last)?.short}` : ''}` : ' (取得中…)'}`
    : '位置の共有はオフ';

  return (
    <div className={`team ${open ? 'open' : ''}`}>
      <button className="team-handle" onClick={() => setOpen(!open)} aria-expanded={open} aria-label={open ? 'パネルを閉じる' : 'パネルを開く'} data-testid="team-handle">
        <span className={`share-dot ${geo.on ? 'on' : ''}`} aria-hidden="true" />
        <span className="team-summary">{summary}</span>
        <AppIcon name={open ? 'chevronDown' : 'chevronUp'} size={20} />
      </button>
      {open && (
        <div className="team-body">
          <div className="share-row">
            <div className="switch-row"><Switch label={geo.on ? '共有を止める' : '位置を共有する'} value={geo.on} onChange={(on) => (on ? startSharing() : stopSharing())} labelIcon="pin" data-testid="share-toggle" /></div>
          </div>
          <div className="name-row">
            <div className="name-field">
              <TextInput label="表示名" isLabelHidden placeholder="表示名" width="100%" value={name} onChange={setName} onBlur={() => void rename(name)} data-testid="map-name" />
            </div>
            <IconButton icon={iconEl('trash')} label="自分の履歴を削除" variant="ghost" onClick={wipe} data-testid="map-wipe" />
          </div>
          {geo.error && <Banner status="error" title="位置を取得できません" description={geo.error} collapsible={false} />}
          <Text as="p" size="xsm" color="secondary" textWrap="pretty">位置はこのアプリのメンバーだけに共有され、30日間で消えます。アプリを開いている間だけ更新されます。</Text>

          <SegmentedControl label="パネルの表示" layout="fill" value={tab} onChange={(v) => setTab(v as 'members' | 'history')}>
            <SegmentedControlItem value="members" label="メンバー" icon={iconEl('users', 16)} data-testid="team-tab-members" />
            <SegmentedControlItem value="history" label={`履歴${props.live ? '' : ' (再生中)'}`} icon={iconEl('history', 16)} data-testid="team-tab-history" />
          </SegmentedControl>

          {tab === 'members' ? (
            props.profiles.length === 0 ? <p className="empty-line">まだメンバーがいません</p> : (
              <List hasDividers aria-label="メンバー" className="members">
                {props.profiles.toSorted((a, b) => (b.id === props.me ? 1 : 0) - (a.id === props.me ? 1 : 0)).map((p) => {
                  const g = latest.get(p.id);
                  const e = lastAny.get(p.id);
                  const where = e?.kind === 'checkin'
                    ? `${[venueById(e.venue)?.short, e.mapId && props.mapName(e.mapId)].filter(Boolean).join(' ')}${e.note ? `「${e.note}」` : ''}`
                    : g ? (placeOfEvent(g)?.name ?? '移動中') : '位置なし';
                  const km = walkedMeters(props.events.filter((x) => x.id === p.id)) / 1000;
                  return (
                    <ListItem
                      key={p.id}
                      label={`${p.name}${p.id === props.me ? ' (自分)' : ''}`}
                      description={`${where}${e ? ` · ${ago(e.ts, props.at)}` : ''}`}
                      startContent={<Dot name={p.name} color={p.color} me={p.id === props.me} />}
                      endContent={km >= 0.05 ? <Badge label={`${km.toFixed(1)} km`} icon={<AppIcon name="walk" size={16} />} /> : undefined}
                      isDisabled={!g}
                      onClick={() => g && props.onFocus(p.id)}
                      data-testid="member-row"
                    />
                  );
                })}
              </List>
            )
          ) : hist.length === 0 ? (
            <p className="empty-line">30日間以内の移動はまだありません</p>
          ) : (
            <ul className="history" aria-label="移動履歴">
              {hist.map((h, i) => (
                <li key={`${h.id}${h.ts}${i}`} data-kind={h.kind}>
                  <span className="time">{new Date(h.ts).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })}</span>
                  <Dot name={props.nameOf(h.id)} color={props.colorOf(h.id)} size="sm" />
                  <span className="hist-text">
                    <AppIcon name={HIST_ICON[h.kind]} size={16} color="secondary" />
                    <span><strong>{props.nameOf(h.id)}</strong> {historyText(h.text)}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

// ======================= Floor maps =======================
/** Latest check-in per member, grouped by floor-map id. */
function whoIsWhere(events: PosEvent[]) {
  const latest = new Map<string, PosEvent>();
  for (const e of events) if (e.kind === 'checkin' && e.mapId) latest.set(e.id, e);
  const byMap = new Map<string, PosEvent[]>();
  for (const e of latest.values()) (byMap.get(e.mapId!) ?? byMap.set(e.mapId!, []).get(e.mapId!)!).push(e);
  return byMap;
}

type FloorProps = {
  maps: FloorMap[]; events: PosEvent[]; at: number; me?: string;
  nameOf: (id: string) => string; colorOf: (id: string) => string;
  venue: string | null; mapId: string | null;
  onOpen: (venue: string | null, mapId?: string | null) => void;
  onUploaded: (m: FloorMap) => void; onCheckin: (e: Omit<PosEvent, 'id' | 'ts'>) => Promise<void>;
};

function FloorPanel(props: FloorProps) {
  if (props.venue) return <VenueFloors {...props} venue={props.venue} />;
  return <VenueGrid {...props} />;
}

/** Venue cards: number of floors and who is checked in where. */
function VenueGrid(props: FloorProps) {
  const here = whoIsWhere(props.events);
  const groups = [{ id: CAMPUS_ID, name: 'キャンパス全体', short: '全体' }, ...VENUES];
  return (
    <div className="floor-list">
      <Text as="p" size="xsm" color="secondary" textWrap="pretty">会場をタップするとフロア図を開きます。地図上の会場をタップしても開けます。</Text>
      <div className="venue-grid">
        {groups.map((v) => {
          const maps = props.maps.filter((m) => m.venue === v.id);
          const floors = maps.filter((m) => m.level !== undefined).map((m) => m.level!);
          const people = maps.flatMap((m) => here.get(m.id) ?? []);
          return (
            <button key={v.id} className="venue-card" data-testid="venue-card" onClick={() => props.onOpen(v.id)} aria-label={`${v.name}のフロア図`}>
              <span className="venue-icon" aria-hidden="true"><AppIcon name={v.id === CAMPUS_ID ? 'map' : 'building'} size={20} /></span>
              <strong>{v.name}</strong>
              <span className="meta">
                {maps.length === 0 ? 'フロア図なし・タップして追加' : floors.length ? `${floorLabel(Math.min(...floors))} 〜 ${floorLabel(Math.max(...floors))}` : `全体図 ${maps.length}枚`}
              </span>
              <span className="avatars">
                {people.slice(0, 5).map((e) => <Dot key={e.id} name={props.nameOf(e.id)} color={props.colorOf(e.id)} size="sm" />)}
                {people.length > 5 && <span className="more">+{people.length - 5}</span>}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** One venue: floor plan on the left, building-shaped floor selector on the right. */
function VenueFloors(props: FloorProps & { venue: string }) {
  const [adding, setAdding] = useState(false);
  const maps = sortFloors(props.maps.filter((m) => m.venue === props.venue));
  const here = whoIsWhere(props.events);
  const v = props.venue === CAMPUS_ID ? { name: 'キャンパス全体', short: '全体' } : venueById(props.venue);

  // Default floor: where I am, else where most teammates are, else the lowest floor.
  const mine = maps.find((m) => (here.get(m.id) ?? []).some((e) => e.id === props.me));
  const busiest = maps.toSorted((a, b) => (here.get(b.id)?.length ?? 0) - (here.get(a.id)?.length ?? 0))[0];
  const lowest = [...maps].filter((m) => m.level !== undefined).sort((a, b) => a.level! - b.level!)[0];
  const current = maps.find((m) => m.id === props.mapId) ?? mine ?? ((here.get(busiest?.id ?? '')?.length ?? 0) > 0 ? busiest : undefined) ?? lowest ?? maps[0];

  // Slide up/down when changing floors (higher floor slides in from the top).
  const prev = useRef<FloorMap | undefined>(current);
  const dir = current && prev.current && current.id !== prev.current.id ? ((current.level ?? -99) > (prev.current.level ?? -99) ? 'up' : 'down') : '';
  useEffect(() => { prev.current = current; }, [current]);

  return (
    <div className="venue-floors">
      <div className="floor-head">
        <IconButton icon={iconEl('back')} label="会場一覧に戻る" variant="ghost" onClick={() => props.onOpen(null)} data-testid="floor-back" />
        <Text as="h2" type="large" weight="semibold" maxLines={1}>{v?.name ?? props.venue}</Text>
        {props.venue !== CAMPUS_ID && <IconButton icon={iconEl('timeline')} label="この会場の記録" onClick={() => openTimelineAt({ placeId: props.venue })} data-testid="floor-open-timeline" />}
        <IconButton icon={iconEl('plus')} label="フロア図を追加" onClick={() => setAdding(true)} data-testid="floor-add" />
      </div>
      {adding ? (
        <FloorUpload venue={props.venue} onDone={(m) => { setAdding(false); if (m) { props.onUploaded(m); props.onOpen(m.venue, m.id); } }} />
      ) : !current ? (
        <div className="empty-note">
          <AppIcon name="image" size={24} color="secondary" />
          <Text color="secondary" textWrap="balance">この会場のフロア図はまだありません。右上の追加ボタンから、公式アプリのスクリーンショットなどを追加してください。</Text>
        </div>
      ) : (
        <div className="floor-body">
          <FloorCanvas key={current.id} map={current} dir={dir} {...props} />
          <Building maps={maps} current={current} here={here} me={props.me} nameOf={props.nameOf} colorOf={props.colorOf}
            onSelect={(m) => props.onOpen(props.venue, m.id)} />
        </div>
      )}
    </div>
  );
}

/** Stacked floor slabs (top floor first) with teammates on each floor. The roof and ground line make it read as a building. */
function Building(props: {
  maps: FloorMap[]; current: FloorMap; here: Map<string, PosEvent[]>; me?: string;
  nameOf: (id: string) => string; colorOf: (id: string) => string; onSelect: (m: FloorMap) => void;
}) {
  const floors = props.maps.filter((m) => m.level !== undefined);
  const others = props.maps.filter((m) => m.level === undefined);
  const slab = (m: FloorMap) => {
    const people = props.here.get(m.id) ?? [];
    const on = m.id === props.current.id;
    return (
      <button key={m.id} className={`slab ${on ? 'on' : ''} ${m.level === undefined ? 'flat' : ''} ${people.length ? 'occupied' : ''}`} onClick={() => props.onSelect(m)}
        aria-label={`${floorLabel(m.level)} ${m.name}`} aria-pressed={on} aria-current={on ? 'true' : undefined} title={m.name} data-testid="floor-slab">
        <span className="lv">{m.level === undefined ? (m.name.includes('入口') ? '入口' : '全体') : floorLabel(m.level)}</span>
        {people.length > 0 && (
          <span className="who">
            {people.slice(0, 2).map((e) => <Dot key={e.id} name={props.nameOf(e.id)} color={props.colorOf(e.id)} size="sm" me={e.id === props.me} />)}
            {people.length > 2 && <span className="more">+{people.length - 2}</span>}
          </span>
        )}
      </button>
    );
  };
  return (
    <nav className="building" aria-label="階の選択">
      {floors.length > 0 && <div className="roof" aria-hidden="true" />}
      <div className="stack">{floors.map(slab)}</div>
      {floors.length > 0 && <div className="ground" aria-hidden="true" />}
      {others.length > 0 && <div className="others">{others.map(slab)}</div>}
    </nav>
  );
}

function FloorUpload({ venue, onDone }: { venue: string; onDone: (m?: FloorMap) => void }) {
  const [name, setName] = useState('');
  const [v, setV] = useState(venue);
  const [level, setLevel] = useState<string>('1');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const submit = async () => {
    if (!file) return;
    setBusy(true);
    try {
      onDone(await uploadFloorMap(file, name, v, level === '' ? undefined : Number(level)));
    } catch (e) {
      setErr(errorMessage(e));
      setBusy(false);
    }
  };
  const venueOptions = [{ value: CAMPUS_ID, label: 'キャンパス全体' }, ...VENUES.map((x) => ({ value: x.id, label: x.name }))];
  const levelOptions = [...[6, 5, 4, 3, 2, 1, -1].map((n) => ({ value: String(n), label: floorLabel(n) })), { value: '', label: '全体図 (階なし)' }];
  return (
    <div className="upload">
      <Selector label="会場" options={venueOptions} value={v} onChange={setV} presentation="adaptive" width="100%" />
      <Selector label="階" options={levelOptions} value={level} onChange={setLevel} presentation="adaptive" width="100%" />
      <TextInput label="名前" value={name} onChange={setName} placeholder="例: Expo・Hall D" width="100%" />
      <div className="file-field">
        <Text type="label">画像</Text>
        <div className="row">
          <Button label={file ? '選び直す' : '画像を選ぶ'} icon={iconEl('image')} onClick={() => fileRef.current?.click()} />
          <Text size="sm" color="secondary" maxLines={1}>{file ? file.name : '未選択'}</Text>
        </div>
        <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => setFile(e.target.files?.[0] ?? null)} aria-label="フロア図の画像" data-testid="floor-file" />
      </div>
      {err && <Banner status="error" title="アップロードできません" description={err} collapsible={false} />}
      <div className="row">
        <Button label="キャンセル" onClick={() => onDone()} />
        <Button label={busy ? 'アップロード中…' : '追加して共有'} variant="primary" icon={iconEl('upload')} onClick={submit} isDisabled={!file || busy} data-testid="floor-upload" />
      </div>
    </div>
  );
}

function FloorCanvas(props: FloorProps & { map: FloorMap; dir: string }) {
  const geo = useGeoShare();
  const [url, setUrl] = useState<string>();
  const [zoom, setZoom] = useState(1);
  const [pending, setPending] = useState<{ x: number; y: number } | null>(null);
  const [note, setNote] = useState('');
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => void floorMapUrl(props.map.key).then(setUrl).catch((e) => setErr(errorMessage(e))), [props.map.key]);

  const checkins = props.events.filter((e) => e.kind === 'checkin' && e.mapId === props.map.id);
  const latest = new Map<string, PosEvent>();
  for (const e of checkins) latest.set(e.id, e);

  const tap = (ev: React.MouseEvent<HTMLImageElement>) => {
    const r = ev.currentTarget.getBoundingClientRect();
    setPending({ x: (ev.clientX - r.left) / r.width, y: (ev.clientY - r.top) / r.height });
  };
  const confirmCheckin = async () => {
    if (!pending) return;
    try {
      await props.onCheckin({ kind: 'checkin', mapId: props.map.id, venue: props.map.venue === CAMPUS_ID ? undefined : props.map.venue, x: pending.x, y: pending.y, note: note.trim() || undefined, lat: geo.last?.lat, lng: geo.last?.lng, acc: geo.last?.acc });
      setPending(null);
      setNote('');
    } catch (e) {
      setErr(errorMessage(e));
    }
  };

  return (
    <div className={`floor slide-${props.dir || 'none'}`}>
      <div className="floor-title">
        <span className="lv-badge">{floorLabel(props.map.level)}</span>
        <span className="name">{props.map.name}</span>
        <IconButton icon={iconEl('zoomOut')} label="縮小" size="sm" variant="ghost" onClick={() => setZoom((z) => Math.max(1, z - 0.5))} isDisabled={zoom <= 1} />
        <IconButton icon={iconEl('zoomIn')} label="拡大" size="sm" variant="ghost" onClick={() => setZoom((z) => Math.min(4, z + 0.5))} isDisabled={zoom >= 4} />
      </div>
      {err && <div className="map-note inline"><Banner status="error" title="フロア図を表示できません" description={err} collapsible={false} /></div>}
      <div className="floor-scroll">
        <div className="floor-img" style={{ width: `${zoom * 100}%` }}>
          {!url && !err && <p className="empty-line">フロア図を読み込み中…</p>}
          {url && <img src={url} alt={`${floorLabel(props.map.level)} ${props.map.name}`} onClick={tap} draggable={false} />}
          {checkins.filter((e) => latest.get(e.id) !== e).map((e) => (
            <span key={`${e.id}${e.ts}`} className="trail-dot" style={{ left: `${e.x! * 100}%`, top: `${e.y! * 100}%`, background: props.colorOf(e.id) }} />
          ))}
          {[...latest.values()].map((e) => (
            <span key={e.id} className={`pin ${e.x! > 0.45 ? 'label-left' : ''}`} style={{ left: `${e.x! * 100}%`, top: `${e.y! * 100}%`, ['--c' as string]: props.colorOf(e.id) }} data-testid="floor-pin">
              <span className="pin-head" />
              <span className="pin-label" title={`${props.nameOf(e.id)} · ${ago(e.ts, props.at)}${e.note ? `「${e.note}」` : ''}`}>{props.nameOf(e.id)} · {ago(e.ts, props.at)}{e.note ? `「${e.note}」` : ''}</span>
            </span>
          ))}
          {pending && <span className="pin pending" style={{ left: `${pending.x * 100}%`, top: `${pending.y * 100}%` }}><span className="pin-head" /></span>}
        </div>
      </div>
      <p className="floor-hint"><AppIcon name="pin" size={16} color="secondary" /><Text size="xsm" color="secondary">いる場所をタップしてチェックイン</Text></p>
      <BottomSheet isOpen={!!pending} onOpenChange={(o) => { if (!o) setPending(null); }} label="チェックイン" height="hug" purpose="form">
        <div className="sheet-col" data-testid="checkin-sheet">
          <Text as="h3" type="large" weight="semibold"><span className="with-icon"><AppIcon name="pin" size={20} color="accent" />{floorLabel(props.map.level)} のここにチェックイン</span></Text>
          <TextInput label="ひとこと" value={note} onChange={setNote} placeholder="ひとこと (例: Hall D 入口)" width="100%" data-testid="checkin-note" />
          <div className="row">
            <Button label="キャンセル" onClick={() => setPending(null)} />
            <Button label="チェックイン" variant="primary" icon={iconEl('pin')} onClick={confirmCheckin} data-testid="checkin-confirm" />
          </div>
        </div>
      </BottomSheet>
    </div>
  );
}
