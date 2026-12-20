import { useEffect, useRef, useState } from 'react';
import { Map as MapLibre, Marker, NavigationControl, AttributionControl, LngLatBounds, setWorkerUrl } from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import type { GeoJSONSource, MapGeoJSONFeature } from 'maplibre-gl';
import type { FeatureCollection, Feature, Geometry } from 'geojson';
import type { ActivityDetail, ActivityImpactStreet, MissingNode, RouteSuggestion, StreetHighlightPage } from '../../mobile/src/api/generated';
import type { Runtime } from './runtime';
import { useStore } from './hooks';
import type { RunStart, RunStartMode } from './NodeHunter';
import { Icon } from './icons';
import { BrowserViewports, DEFAULT_POSITION, MIN_MAP_ZOOM, WORLD_OVERVIEW_ZOOM } from './viewports';
import { RouteFollowingControls } from './RouteFollowingControls';
import { changedFeatures, type KeyedFeature } from './mapFeatures';
import 'maplibre-gl/dist/maplibre-gl.css';

const EMPTY: FeatureCollection = { type: 'FeatureCollection', features: [] };
function viewport(map: MapLibre) {
  const b = map.getBounds();
  const bbox: [number, number, number, number] = [Math.max(-180, b.getWest()), Math.max(-90, b.getSouth()), Math.min(180, b.getEast()), Math.min(90, b.getNorth())];
  if (bbox[0] >= bbox[2]) { bbox[0] = -180; bbox[2] = 180; }
  return { bbox, zoom: map.getZoom() };
}
export function ExploreMap({ runtime, enabled, accountId, planning, routeStart, routeStartMode, onRouteStart, onRouteStartError, suggestedRoute, highlightCity, selected, selectedStreet, streetFocusRequest, focus, onStreet, showMissing, onMissingChange, selectedNode, onNode, nodeZoomRequest }: { runtime: Runtime; enabled: boolean; accountId: string | null; planning: boolean; routeStart: RunStart | null; routeStartMode: RunStartMode; onRouteStart: (start: RunStart) => void; onRouteStartError: (message: string) => void; suggestedRoute: RouteSuggestion | null; highlightCity: boolean; selected: ActivityDetail | null; selectedStreet: ActivityImpactStreet | null; streetFocusRequest: number; focus: [number, number] | null; onStreet: (feature: MapGeoJSONFeature) => void; showMissing: boolean; onMissingChange: (show: boolean) => void; selectedNode: MissingNode | null; onNode: (node: MissingNode) => void; nodeZoomRequest: number }) {
  const host = useRef<HTMLDivElement>(null); const mapRef = useRef<MapLibre | null>(null);
  const renderedFeatures = useRef(new Map<string, Map<string, KeyedFeature>>());
  const enabledRef = useRef(enabled); enabledRef.current = enabled;
  const accountRef = useRef(accountId); accountRef.current = accountId;
  const restoredAccount = useRef<string | null>(null); const positions = useRef<BrowserViewports | null>(null);
  const restoredGeneration = useRef<number | null>(null);
  const followingView = useRef(false);
  const locationRequest = useRef(0); const locationTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [locating, setLocating] = useState(false); const [locationError, setLocationError] = useState<string | null>(null);
  const [location, setLocation] = useState<{ accountId: string; coordinate: [number, number]; accuracy: number | null } | null>(null);
  const planningRef = useRef(planning); planningRef.current = planning;
  const startModeRef = useRef(routeStartMode); startModeRef.current = routeStartMode;
  const startRef = useRef(onRouteStart); startRef.current = onRouteStart;
  const startErrorRef = useRef(onRouteStartError); startErrorRef.current = onRouteStartError;
  const streetRef = useRef(onStreet); streetRef.current = onStreet;
  const nodeRef = useRef(onNode); nodeRef.current = onNode;
  const missingRef = useRef(showMissing); missingRef.current = showMissing;
  const [ready, setReady] = useState(false); const [error, setError] = useState<string | null>(null);
  const [showTracks, setShowTracks] = useState(true);
  const [showVisited, setShowVisited] = useState(true);
  const layers = useRef({ missing: showMissing, visited: showVisited, streets: highlightCity });
  layers.current = { missing: showMissing, visited: showVisited, streets: highlightCity };
  const [showStreetHighlights, setShowStreetHighlights] = useState(true);
  const [streetHighlights, setStreetHighlights] = useState<{ key: string; page: StreetHighlightPage | null } | null>(null);
  const state = useStore(runtime.explore);
  const displayMap = enabled && ['ready', 'empty', 'loading', 'error'].includes(state.mapStatus) ? state.map : null;
  const planner = useStore(runtime.planner);
  const following = useStore(runtime.following);
  const activeRoute = planning ? planner.preview : suggestedRoute;
  const canFollow = enabled && (planning || Boolean(suggestedRoute));
  useEffect(() => { runtime.following.setRoute(enabled ? activeRoute : null); }, [runtime, enabled, activeRoute]);
  const followingActive = following.status !== 'idle';
  const currentPosition = followingActive ? following.position?.coordinate ?? null : enabled && location?.accountId === accountId ? location.coordinate : null;
  const cities = useStore(runtime.cities);
  const { selectedCityId, selectedDatasetId, streetFilter, streetQuery, rule, streetCoverage } = cities;
  const highlightKey = enabled && highlightCity && showStreetHighlights && accountId && selectedCityId && selectedDatasetId
    ? JSON.stringify([accountId, selectedCityId, selectedDatasetId, rule, streetFilter, streetQuery]) : null;
  const highlights = highlightKey && streetHighlights?.key === highlightKey ? streetHighlights.page : null;
  const consumedBoundsFocus = useRef<string | null>(null);
  useEffect(() => {
    if (!host.current) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let map: MapLibre;
    try {
      try { positions.current = new BrowserViewports(window.localStorage); } catch { positions.current = null; }
      setWorkerUrl(workerUrl);
      map = new MapLibre({ container: host.current, style: import.meta.env.VITE_MAP_STYLE ?? 'https://tiles.openfreemap.org/styles/liberty',
        ...DEFAULT_POSITION, minZoom: MIN_MAP_ZOOM, maxZoom: 19, renderWorldCopies: false, attributionControl: false });
    } catch (error) { if (import.meta.env.DEV) console.warn('Map initialization failed:', error); setError('Your browser could not start the map. Try a browser with WebGL enabled.'); return; }
    mapRef.current = map;
    renderedFeatures.current.clear();
    map.addControl(new NavigationControl({ showCompass: false }), 'bottom-right');
    map.addControl(new AttributionControl({ compact: false }), 'bottom-right');
    const refresh = () => {
      if (!enabledRef.current) return;
      void runtime.explore.refreshViewport({ ...viewport(map), layers: { ...layers.current, streets: layers.current.streets || map.getZoom() >= 14 } }, false);
    };
    map.on('load', () => {
      for (const id of ['streets', 'tracks', 'activity-locations', 'visited', 'missing', 'selected-node', 'selected', 'highlighted-street', 'city-street-highlights', 'plan', 'current-location']) map.addSource(id, { type: 'geojson', data: EMPTY });
      // Keep street hit-testing for inspection without painting the capped street sample.
      map.addLayer({ id: 'street-coverage', type: 'line', source: 'streets', minzoom: 12, paint: { 'line-opacity': 0, 'line-width': 8 } });
      map.addLayer({ id: 'activity-track-outline', type: 'line', source: 'tracks', minzoom: WORLD_OVERVIEW_ZOOM, layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#fff', 'line-width': ['interpolate', ['linear'], ['zoom'], 9, 1, 12, 2, 16, 5, 19, 8], 'line-opacity': ['interpolate', ['linear'], ['zoom'], 12, 0, 16, 0.95] } });
      map.addLayer({ id: 'activity-tracks', type: 'line', source: 'tracks', minzoom: WORLD_OVERVIEW_ZOOM, layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#7c3aed', 'line-width': ['interpolate', ['linear'], ['zoom'], 9, 0.7, 12, 1.5, 16, 3, 19, 5], 'line-opacity': ['interpolate', ['linear'], ['zoom'], 12, 0.7, 16, 1] } });
      map.addLayer({ id: 'activity-locations', type: 'circle', source: 'activity-locations', maxzoom: WORLD_OVERVIEW_ZOOM, paint: { 'circle-color': '#7c3aed', 'circle-radius': ['interpolate', ['linear'], ['sqrt', ['get', 'count']], 1, 4, 10, 12, 30, 22], 'circle-stroke-width': 1.5, 'circle-stroke-color': '#fff', 'circle-opacity': 0.9 } });
      map.addLayer({ id: 'city-street-highlight-outline', type: 'line', source: 'city-street-highlights', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#fff', 'line-width': ['interpolate', ['linear'], ['zoom'], 9, 3, 14, 7, 19, 12] } });
      map.addLayer({ id: 'city-street-highlight', type: 'line', source: 'city-street-highlights', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ['match', ['get', 'state'], 'missing', '#c43220', 'partial', '#d98a09', '#21856e'], 'line-width': ['interpolate', ['linear'], ['zoom'], 9, 1.5, 14, 5, 19, 10] } });
      map.addLayer({ id: 'visited-nodes', type: 'circle', source: 'visited', minzoom: 12, paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 0.7, 12, 1.5, 14, 2.5, 16, 4, 19, 6], 'circle-color': '#21856e', 'circle-stroke-color': '#fff', 'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 9, 0, 12, 0.3, 16, 1.5] } });
      map.addLayer({ id: 'missing-nodes', type: 'circle', source: 'missing', minzoom: 12, layout: { visibility: 'none' }, paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 0.7, 12, 1.5, 14, 2.5, 16, 4, 19, 6], 'circle-color': '#c54832', 'circle-stroke-color': '#fff', 'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 9, 0, 12, 0.3, 16, 1.5] } });
      map.addLayer({ id: 'selected-track-outline', type: 'line', source: 'selected', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#fff', 'line-width': 11 } });
      map.addLayer({ id: 'selected-track', type: 'line', source: 'selected', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#4c1d95', 'line-width': 7 } });
      map.addLayer({ id: 'highlighted-street-outline', type: 'line', source: 'highlighted-street', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#fff', 'line-width': 11 } });
      map.addLayer({ id: 'highlighted-street', type: 'line', source: 'highlighted-street', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#087f8c', 'line-width': 7 } });
      map.addLayer({ id: 'planned-route-outline', type: 'line', source: 'plan', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#fff', 'line-width': 10 } });
      map.addLayer({ id: 'planned-route', type: 'line', source: 'plan', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#176bb3', 'line-width': 6 } });
      map.addLayer({ id: 'current-location', type: 'circle', source: 'current-location', paint: { 'circle-radius': 8, 'circle-color': '#176bb3', 'circle-stroke-color': '#fff', 'circle-stroke-width': 3 } });
      map.addLayer({ id: 'selected-missing-node', type: 'circle', source: 'selected-node', minzoom: 16, paint: { 'circle-radius': 10, 'circle-color': '#c54832', 'circle-stroke-color': '#fff', 'circle-stroke-width': 3 } });
      map.on('click', (event) => {
        if (!enabledRef.current) return;
        if (startModeRef.current === 'map') { startRef.current({ coordinate: [event.lngLat.lng, event.lngLat.lat], source: 'map' }); return; }
        const snapshot = runtime.explore.getState(); if (!['ready', 'empty'].includes(snapshot.mapStatus) || !snapshot.map) return;
        const missing = missingRef.current && map.getZoom() >= 16 ? map.queryRenderedFeatures(event.point, { layers: ['selected-missing-node', 'missing-nodes'] })[0] : null;
        if (missing) {
          const node = snapshot.map.missing_nodes.find((item) => item.node_id === missing.properties?.node_id && item.dataset_id === missing.properties?.dataset_id);
          if (node) nodeRef.current(node);
          return;
        }
        if (runtime.following.getState().status !== 'idle') return;
        if (planningRef.current) runtime.planner.addWaypoint([event.lngLat.lng, event.lngLat.lat]);
        else { const street = map.queryRenderedFeatures(event.point, { layers: ['street-coverage'] })[0]; if (street && snapshot.map.streets.some((item) => item.street_id === street.properties?.id && item.dataset_id === street.properties?.dataset_id && item.city_id === street.properties?.city_id)) streetRef.current(street); }
      });
      map.on('mouseenter', 'street-coverage', () => { map.getCanvas().style.cursor = 'pointer'; });
      map.on('mouseleave', 'street-coverage', () => { map.getCanvas().style.cursor = ''; });
      map.on('mouseenter', 'missing-nodes', () => { map.getCanvas().style.cursor = 'pointer'; });
      map.on('mouseleave', 'missing-nodes', () => { map.getCanvas().style.cursor = ''; });
      setReady(true); refresh();
    });
    map.on('dragstart', () => { if (runtime.following.getState().status !== 'idle') runtime.following.setCentered(false); });
    map.on('resize', () => {
      const following = runtime.following.getState();
      if (following.position && following.centered) {
        followingView.current = true;
        map.jumpTo({ center: following.position.coordinate, zoom: Math.max(16, map.getZoom()) });
      }
    });
    map.on('movestart', (event) => { if (event.originalEvent) followingView.current = false; if (enabledRef.current) runtime.explore.invalidateViewport(); });
    map.on('moveend', () => {
      const account = accountRef.current;
      if (!followingView.current && runtime.following.getState().status === 'idle' && enabledRef.current && account && restoredAccount.current === account && restoredGeneration.current === runtime.imports.getAccountGeneration()) { const center = map.getCenter(); positions.current?.write(account, { center: [center.lng, center.lat], zoom: map.getZoom() }); }
      clearTimeout(timer); timer = setTimeout(refresh, 150);
    });
    map.on('error', () => setError('Some map tiles could not load. Check your connection.'));
    return () => { clearTimeout(timer); clearTimeout(locationTimer.current); locationRequest.current++; map.remove(); mapRef.current = null; };
  }, [runtime]);
  useEffect(() => {
    locationRequest.current++; clearTimeout(locationTimer.current); setLocating(false); setLocation(null); setLocationError(null);
    const map = mapRef.current; if (!ready || !map) return;
    followingView.current = false;
    restoredAccount.current = accountId;
    restoredGeneration.current = runtime.imports.getAccountGeneration();
    map.jumpTo(accountId ? positions.current?.read(accountId) ?? DEFAULT_POSITION : DEFAULT_POSITION);
  }, [accountId, ready]);
  useEffect(() => {
    const map = mapRef.current; const focus = cities.mapFocus;
    if (!ready || !map || !enabled || !accountId || !focus) return;
    const key = `${accountId}:${runtime.imports.getAccountGeneration()}:${focus.revision}`;
    if (consumedBoundsFocus.current === key) return;
    consumedBoundsFocus.current = key;
    map.stop();
    const [west, south, east, north] = focus.bounds;
    map.fitBounds([[west, south], [east, north]], { padding: 70, maxZoom: 15, duration: 700 });
  }, [cities.mapFocus, ready, enabled, accountId, runtime]);
  useEffect(() => {
    const map = mapRef.current; if (!ready || !map) return;
    (map.getSource('current-location') as GeoJSONSource).setData(enabled && currentPosition ? { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: currentPosition } }] } : EMPTY);
  }, [enabled, currentPosition, ready]);
  useEffect(() => {
    const map = mapRef.current; if (!ready || !map) return;
    const feature = (id: string, geometry: Record<string, unknown>, properties: Record<string, unknown>): KeyedFeature => ({ type: 'Feature', id, geometry: geometry as unknown as Geometry, properties });
    const nodeFeature = (node: MissingNode): KeyedFeature => ({ type: 'Feature', id: `${node.dataset_id}:${node.node_id}`, properties: { node_id: node.node_id, dataset_id: node.dataset_id }, geometry: { type: 'Point', coordinates: [node.longitude, node.latitude] } });
    const set = (id: string, features: KeyedFeature[]) => {
      const source = map.getSource(id) as GeoJSONSource;
      const old = renderedFeatures.current.get(id);
      if (!displayMap) { renderedFeatures.current.delete(id); void source.setData(EMPTY); return; }
      const next = new Map(features.map(item => [item.id, item]));
      renderedFeatures.current.set(id, next);
      if (!old) { void source.setData({ type: 'FeatureCollection', features }); return; }
      const diff = changedFeatures(old, next);
      if (diff.add.length || diff.remove.length) void source.updateData(diff).catch(() => {
        if (mapRef.current === map) void source.setData({ type: 'FeatureCollection', features: [...(renderedFeatures.current.get(id)?.values() ?? [])] });
      });
    };
    set('streets', displayMap?.streets.map((street) => feature(`${street.dataset_id}:${street.city_id}:${street.street_id}:${street.way_id}`, street.geometry, { id: street.street_id, city_id: street.city_id, dataset_id: street.dataset_id, name: street.name, complete: street.effective_completed, known: street.effective_completed !== null })) ?? []);
    set('tracks', displayMap?.tracks.map((track) => feature(track.activity_id, track.geometry, { id: track.activity_id })) ?? []);
    set('activity-locations', displayMap?.activity_locations?.map(({ longitude, latitude, activity_count }) => feature(`${longitude}:${latitude}`, { type: 'Point', coordinates: [longitude, latitude] }, { count: activity_count })) ?? []);
    set('visited', displayMap?.visited_nodes?.map(nodeFeature) ?? []);
    set('missing', displayMap?.missing_nodes.map(nodeFeature) ?? []);
  }, [displayMap, ready]);
  useEffect(() => {
    if (!highlightKey || !selectedCityId || !selectedDatasetId || streetCoverage?.status !== 'ready') return;
    const controller = new AbortController();
    runtime.streetHighlights(selectedCityId, selectedDatasetId, rule, streetFilter, streetQuery, controller.signal).then(page => {
      if (!controller.signal.aborted) setStreetHighlights({ key: highlightKey, page });
    }).catch(() => {
      if (!controller.signal.aborted) setStreetHighlights({ key: highlightKey, page: null });
    });
    return () => controller.abort();
  }, [runtime, highlightKey, selectedCityId, selectedDatasetId, rule, streetFilter, streetQuery, streetCoverage?.status, streetCoverage?.progress_revision]);
  useEffect(() => {
    const map = mapRef.current; if (!ready || !map) return;
    const features: Feature[] = highlights?.items.map(street => ({ type: 'Feature', geometry: street.geometry as unknown as Geometry, properties: { state: street.state } })) ?? [];
    void (map.getSource('city-street-highlights') as GeoJSONSource).setData({ type: 'FeatureCollection', features });
  }, [highlights, ready]);
  useEffect(() => {
    const map = mapRef.current; if (!ready || !map) return;
    const features: Feature[] = displayMap?.streets.filter(street => street.street_id === selectedStreet?.street_id && street.dataset_id === selectedStreet.dataset_id).map(street => ({ type: 'Feature', geometry: street.geometry as unknown as Geometry, properties: { id: street.street_id, dataset_id: street.dataset_id } })) ?? [];
    void (map.getSource('highlighted-street') as GeoJSONSource).setData({ type: 'FeatureCollection', features });
  }, [displayMap, ready, selectedStreet]);
  useEffect(() => { const map = mapRef.current; if (ready && map) (map.getSource('selected-node') as GeoJSONSource).setData(enabled && showMissing && selectedNode ? { type: 'FeatureCollection', features: [{ type: 'Feature', properties: { node_id: selectedNode.node_id, dataset_id: selectedNode.dataset_id }, geometry: { type: 'Point', coordinates: [selectedNode.longitude, selectedNode.latitude] } }] } : EMPTY); }, [selectedNode, ready, enabled, showMissing]);
  useEffect(() => {
    const map = mapRef.current; if (!ready || !map) return;
    (map.getSource('selected') as GeoJSONSource).setData(enabled && selected ? { type: 'FeatureCollection', features: selected.tracks.filter((segment) => segment.length > 1).map((segment) => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: segment } })) } : EMPTY);
    if (enabled && !selectedStreet && selected?.bounds) map.fitBounds(new LngLatBounds(selected.bounds), { padding: 80, maxZoom: 17, duration: 700 });
  }, [selected, selectedStreet, ready, enabled]);
  useEffect(() => {
    const map = mapRef.current; if (!ready || !map || !enabled || !selectedStreet) return;
    const [west, south, east, north] = selectedStreet.bounds;
    map.fitBounds([[west, south], [east, north]], { padding: 80, maxZoom: 18, duration: 700 });
  }, [selectedStreet, streetFocusRequest, ready, enabled]);
  useEffect(() => {
    const map = mapRef.current; if (!ready || !map) return;
    (map.getSource('plan') as GeoJSONSource).setData(enabled && activeRoute ? { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: activeRoute.geometry }] } : EMPTY);
  }, [activeRoute, ready, enabled]);
  useEffect(() => {
    const map = mapRef.current; if (!ready || !map || !enabled || !routeStart || suggestedRoute) return;
    const element = document.createElement('span'); element.className = 'planner-marker chosen-start'; element.textContent = 'S'; element.title = 'Chosen start';
    const marker = new Marker({ element }).setLngLat(routeStart.coordinate).addTo(map);
    return () => { marker.remove(); };
  }, [routeStart, suggestedRoute, ready, enabled]);
  useEffect(() => {
    const map = mapRef.current; if (!ready || !map || !enabled || !suggestedRoute) return;
    const bounds = new LngLatBounds(); for (const point of suggestedRoute.geometry.coordinates) bounds.extend(point);
    map.fitBounds(bounds, { padding: 80, maxZoom: 17, duration: 700 });
    const element = document.createElement('span'); element.className = 'planner-marker suggested-start'; element.textContent = 'S'; element.title = 'Suggested route start';
    const marker = new Marker({ element }).setLngLat(suggestedRoute.geometry.coordinates[0]).addTo(map);
    return () => { marker.remove(); };
  }, [suggestedRoute, ready, enabled]);
  useEffect(() => {
    const map = mapRef.current; if (!ready || !map || !enabled || !planning) return;
    const markers = planner.waypoints.map((point, index) => {
      const element = document.createElement('button'); element.type = 'button'; element.className = 'planner-marker'; element.textContent = String(index + 1); element.setAttribute('aria-label', `Waypoint ${index + 1}`); element.title = `Drag waypoint ${index + 1}`;
      element.addEventListener('click', (event) => event.stopPropagation());
      const marker = new Marker({ element, draggable: !followingActive }).setLngLat(point).addTo(map);
      marker.on('dragend', () => { const next = marker.getLngLat(); runtime.planner.moveWaypoint(index, [next.lng, next.lat]); });
      return marker;
    });
    return () => { for (const marker of markers) marker.remove(); };
  }, [planner.waypoints, planning, ready, enabled, runtime, followingActive]);
  useEffect(() => {
    const map = mapRef.current; if (!ready || !map || !enabled || !planning || !planner.selectedRoute) return;
    const bounds = new LngLatBounds(); for (const point of planner.selectedRoute.geometry.coordinates) bounds.extend(point);
    map.fitBounds(bounds, { padding: 80, maxZoom: 17, duration: 700 });
  }, [planner.selectedRoute, ready, enabled, planning]);
  useEffect(() => {
    const map = mapRef.current; if (!ready || !map || !enabled) return;
    void runtime.explore.refreshViewport({ ...viewport(map), layers: { ...layers.current, streets: layers.current.streets || map.getZoom() >= 14 } }, false);
  }, [enabled, ready, runtime, showMissing, showVisited, highlightCity]);
  useEffect(() => { const map = mapRef.current; if (ready && map) { for (const layer of ['activity-track-outline', 'activity-tracks', 'activity-locations']) map.setLayoutProperty(layer, 'visibility', showTracks ? 'visible' : 'none'); map.setLayoutProperty('missing-nodes', 'visibility', showMissing ? 'visible' : 'none'); map.setLayoutProperty('visited-nodes', 'visibility', showVisited ? 'visible' : 'none'); } }, [ready, showTracks, showMissing, showVisited]);
  useEffect(() => { if (ready && enabled && focus) { onMissingChange(true); mapRef.current?.flyTo({ center: focus, zoom: 18, duration: 700 }); } }, [ready, enabled, focus, onMissingChange]);
  useEffect(() => { if (ready && enabled && nodeZoomRequest > 0 && mapRef.current) mapRef.current.flyTo({ zoom: Math.max(16, mapRef.current.getZoom()), duration: 700 }); }, [ready, enabled, nodeZoomRequest]);
  useEffect(() => {
    if (!canFollow) runtime.following.stop();
    const visibility = () => { if (document.visibilityState !== 'visible') runtime.following.pause(); };
    const pause = () => runtime.following.pause();
    document.addEventListener('visibilitychange', visibility); window.addEventListener('pagehide', pause);
    return () => { document.removeEventListener('visibilitychange', visibility); window.removeEventListener('pagehide', pause); runtime.following.stop(); };
  }, [runtime, canFollow, accountId]);
  useEffect(() => {
    if (followingActive) { locationRequest.current++; clearTimeout(locationTimer.current); setLocating(false); setLocation(null); setLocationError(null); }
  }, [followingActive]);
  useEffect(() => {
    const map = mapRef.current;
    if (ready && canFollow && map && following.position && following.centered) { followingView.current = true; map.easeTo({ center: following.position.coordinate, zoom: Math.max(16, map.getZoom()), duration: 500 }); }
  }, [ready, canFollow, following.position, following.centered]);
  const cancelLocation = () => { locationRequest.current++; clearTimeout(locationTimer.current); setLocating(false); setLocationError(null); };
  const locate = (forStart = false) => {
    const account = accountRef.current; if (!enabled || !account || !mapRef.current || !ready) return;
    cancelLocation(); setLocation(null);
    if (!navigator.geolocation) { const message = 'Current location is unavailable in this browser.'; setLocationError(message); if (forStart) startErrorRef.current(message); return; }
    const request = ++locationRequest.current; setLocating(true);
    const current = () => request === locationRequest.current && account === accountRef.current && enabledRef.current && Boolean(mapRef.current) && (!forStart || startModeRef.current === 'location');
    const fail = (message: string) => { if (!current()) return; locationRequest.current++; clearTimeout(locationTimer.current); setLocating(false); setLocationError(message); if (forStart) startErrorRef.current(message); };
    locationTimer.current = setTimeout(() => fail('Location timed out. Try again when GPS is available.'), 10_000);
    try { navigator.geolocation.getCurrentPosition((result) => {
      if (!current()) return;
      const { longitude, latitude, accuracy } = result.coords;
      if (!Number.isFinite(longitude) || !Number.isFinite(latitude) || Math.abs(longitude) > 180 || Math.abs(latitude) > 85) { fail('Your location is outside the supported map area.'); return; }
      clearTimeout(locationTimer.current); setLocating(false); setLocationError(null);
      setLocation({ accountId: account, coordinate: [longitude, latitude], accuracy: Number.isFinite(accuracy) && accuracy >= 0 ? accuracy : null });
      if (forStart) startRef.current({ coordinate: [longitude, latitude], source: 'location' });
      mapRef.current?.flyTo({ center: [longitude, latitude], zoom: 17, duration: 700 });
    }, (error) => fail(error.code === 1 ? 'Location permission denied. Allow location in your browser settings and try again.' : error.code === 3 ? 'Location timed out. Try again when GPS is available.' : 'Your location could not be found. Try again.'), { enableHighAccuracy: true, timeout: 10_000, maximumAge: 30_000 }); } catch { fail('Current location is unavailable in this browser.'); }
  };
  useEffect(() => {
    if (routeStartMode !== 'location' || !ready || !enabled) return;
    locate(true);
    return () => { locationRequest.current++; clearTimeout(locationTimer.current); setLocating(false); };
  }, [routeStartMode, ready, enabled, accountId]);
  return <section className="map-area" data-picking-start={routeStartMode === 'map'} aria-label="Exploration map" data-ready={ready} data-located={Boolean(enabled && currentPosition)} data-following={following.status}><div ref={host} className="map-canvas" />
    <div className="map-heading"><span className="live-dot" /><span>{followingActive && enabled ? 'Following walking route' : routeStartMode === 'map' ? 'Click to choose your start' : planning && enabled ? 'Click the map to add waypoints' : 'Your exploration map'}</span><span className="map-heading-divider" />{enabled ? planning ? 'Walking route planner' : state.coverageScope === 'filtered' ? 'Selected activities’ GPS coverage' : 'Lifetime GPS coverage' : 'A new street is a new story'}</div>
    {enabled && <div className="map-layers"><Icon name="layers" size={17} />{highlightCity && selectedCityId && <label><input type="checkbox" checked={showStreetHighlights} onChange={(event) => setShowStreetHighlights(event.target.checked)} />Highlight streets</label>}<label title="Node Hunter: select missing GPS nodes and add them to your route"><input type="checkbox" checked={showMissing} onChange={(event) => onMissingChange(event.target.checked)} />Missing nodes</label><label><input type="checkbox" checked={showVisited} onChange={(event) => setShowVisited(event.target.checked)} />Visited nodes</label><label><input type="checkbox" checked={showTracks} onChange={(event) => setShowTracks(event.target.checked)} />Activity tracks</label></div>}
    {enabled && <div className="map-location">{followingActive ? <RouteFollowingControls store={runtime.following} /> : <><button className="secondary" aria-label="Show current location" disabled={!ready || locating} onClick={() => locate()}><Icon name="pin" size={16} />{locating ? 'Locating…' : 'My location'}</button>{locating && <button className="text-button" onClick={() => { cancelLocation(); if (routeStartMode === 'location') startErrorRef.current('Location request cancelled.'); }}>Cancel location</button>}{location?.accountId === accountId && <span role="status">Your location{location.accuracy !== null && ` · ±${Math.round(location.accuracy)} m`}</span>}{locationError && <span role="alert">{locationError}</span>}{canFollow && <button className="secondary" disabled={!ready || !activeRoute} title={activeRoute ? "Follow this walking route" : "Preview or open a route first"} onClick={() => runtime.following.start()}>Follow route</button>}</>}</div>}
    <div className="map-legend">{enabled && showTracks && <span><i className="legend-line track" />{displayMap && displayMap.zoom < WORLD_OVERVIEW_ZOOM ? 'Activity locations' : 'Activity'}</span>}{enabled && showVisited && <span><i className="legend-dot visited" />Visited node</span>}{enabled && showMissing && <span><i className="legend-dot" />Missing node</span>}{highlightKey && highlights && <><span><i className="legend-line completed" />Completed street</span><span><i className="legend-line" style={{ background: '#c43220' }} />Unvisited street</span><span><i className="legend-line" style={{ background: '#d98a09' }} />Partial street</span></>}{selectedStreet && enabled && <span><i className="legend-line highlight" />Selected street</span>}{canFollow && activeRoute && <span><i className="legend-line plan" />{suggestedRoute ? 'Suggested route' : 'Planned'}</span>}</div>
    {enabled && <div className="map-message" role="status">{state.mapStatus === 'offline' ? 'Map coverage is unavailable offline. Reconnect to refresh this view.' : state.mapStatus === 'loading' ? 'Updating this view…' : state.mapError ?? (selectedStreet ? state.map?.streets.some((street) => street.street_id === selectedStreet.street_id && street.dataset_id === selectedStreet.dataset_id) ? `Highlighted ${selectedStreet.name}. Display geometry is limited to this view.` : `${selectedStreet.name}: display geometry is unavailable in this view. Street details remain available.` : state.map && state.map.zoom < 12 ? 'Zoom in to explore individual streets and GPS nodes.' : state.map?.geography_state === 'geography_pending' ? 'Street coverage is not available in this area yet.' : (showVisited || showMissing) && state.map?.node_state === 'ready' ? `${showVisited ? `${(state.map.visited_nodes?.length ?? 0).toLocaleString()} visited` : ''}${showVisited && showMissing ? ' · ' : ''}${showMissing ? `${state.map.missing_nodes.length.toLocaleString()} missing` : ''} nodes in view` : 'Coverage uses your original GPS samples.')}{(state.mapStatus === 'ready' || state.mapStatus === 'empty') && state.map && (state.map.dataset_truncated || Object.entries(state.map.limits).some(([layer, limit]) => layer !== 'points' && layer !== 'geometry_bytes' && layer !== 'streets' && (layer !== 'tracks' && layer !== 'activity_locations' || showTracks) && (layer !== 'missing_nodes' || showMissing) && (layer !== 'visited_nodes' || showVisited) && limit?.truncated)) && ' Some results are limited; zoom in.'}{highlightKey && (highlights ? ` · ${new Set(highlights.items.map(street => street.street_id)).size.toLocaleString()} of ${highlights.total.toLocaleString()} streets highlighted${highlights.truncated ? ' (limited)' : ''}.` : streetCoverage?.status === 'ready' && streetHighlights?.key === highlightKey ? ' · Street highlighting could not load.' : ' · Loading street highlights…')}</div>}
    {error && <div className="map-error" role="alert">{error}<button aria-label="Dismiss map message" onClick={() => setError(null)}><Icon name="close" size={15} /></button></div>}
  </section>;
}
