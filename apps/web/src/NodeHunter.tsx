import { useEffect, useRef, useState } from 'react';
import type { MissingNode, RouteSuggestion, RouteSuggestions } from '../../mobile/src/api/generated';
import type { Runtime } from './runtime';
import { useStore } from './hooks';
import { Icon } from './icons';

export const nodeKey = (node: MissingNode) => `${node.dataset_id}:${node.node_id}`;

export type RunStart = { coordinate: [number, number]; source: 'location' | 'map' };
export type RunStartMode = RunStart['source'] | null;

export function NodeHunter({ runtime, selected, onSelect, onAdd, onZoom, suggestedRoute, onSuggestion, start, startMode, startError, onStartMode }: { runtime: Runtime; selected: MissingNode | null; onSelect: (node: MissingNode) => void; onAdd: (node: MissingNode) => void; onZoom: () => void; suggestedRoute?: RouteSuggestion | null; onSuggestion?: (route: RouteSuggestion | null) => void; start: RunStart | null; startMode: RunStartMode; startError: string | null; onStartMode: (mode: RunStartMode) => void }) {
  const state = useStore(runtime.explore); const planner = useStore(runtime.planner);
  const activities = useStore(runtime.activities);
  const [shown, setShown] = useState(20);
  const [customDistance, setCustomDistance] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<RouteSuggestions | null>(null);
  const [suggesting, setSuggesting] = useState(false);
  const [suggestionError, setSuggestionError] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  const selection = useRef<HTMLDivElement>(null);
  const snapshot = state.mapStatus === 'ready' || state.mapStatus === 'empty' ? state.map : null;
  const nodes = snapshot?.missing_nodes ?? [];
  const recentDistances = activities.items.slice(0, 20).filter(activity => /run/i.test(activity.type))
    .map(activity => Math.round((activity.distance_m ?? 0) / 1000)).filter(km => km >= 1 && km <= 50).sort((a, b) => a - b);
  const typical = recentDistances[Math.floor(recentDistances.length / 2)] ?? 5;
  const presets = [...new Set([5, 10, 21.1, typical, recentDistances[Math.floor(recentDistances.length / 4)] ?? 3, recentDistances[Math.floor(recentDistances.length * 3 / 4)] ?? 15])].sort((a, b) => a - b);
  const distance = customDistance ?? String(typical);
  const targetM = Math.round(Number(distance) * 1000);
  const validDistance = Number.isFinite(targetM) && targetM >= 500 && targetM <= 50000;
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => { request.current?.abort(); setSuggesting(false); setSuggestions(null); setSuggestionError(null); }, [start, startMode]);
  useEffect(() => { setShown(20); }, [snapshot]);
  useEffect(() => { selection.current?.scrollIntoView({ block: 'nearest' }); }, [selected?.dataset_id, selected?.node_id]);
  const zoomed = (state.viewport?.zoom ?? 0) >= 16;
  const chooseDistance = (value: string) => {
    if (value === distance) return;
    request.current?.abort(); setCustomDistance(value); setSuggesting(false); setSuggestions(null); setSuggestionError(null); onSuggestion?.(null);
  };
  const suggest = async () => {
    if (!start || !validDistance || !onSuggestion) return;
    setCustomDistance(distance);
    request.current?.abort();
    const controller = new AbortController(); request.current = controller;
    const generation = runtime.explore.getAccountGeneration();
    const current = () => !controller.signal.aborted && generation === runtime.explore.getAccountGeneration();
    setSuggesting(true); setSuggestions(null); setSuggestionError(null); onSuggestion(null);
    try {
      const result = await runtime.routeSuggestions(start.coordinate, targetM, controller.signal);
      if (!current()) return;
      setSuggestions(result);
      onSuggestion(result.items[0] ?? null);
    } catch (error) {
      if (current()) setSuggestionError(error instanceof Error ? error.message : 'Route suggestions could not load.');
    } finally { if (current()) setSuggesting(false); }
  };
  return <section className="node-hunter" aria-label="Node Hunter">
    <div className="section-title"><h2>Node Hunter</h2><span className="pill">{snapshot && snapshot.node_state !== 'not-requested' ? `${snapshot.limits.missing_nodes.truncated ? 'At least ' : ''}${nodes.length.toLocaleString()} in view` : 'Visible area'}</span></div>
    {onSuggestion && <div className="hunter-routes">
      <h3>Suggested runs</h3>
      <label className="field-label">Run distance (km)<input type="number" min={0.5} max={50} step="any" value={distance} onChange={(event) => chooseDistance(event.target.value)} /></label>
      <div className="filter-tabs route-distance-presets">{presets.map(km => <button key={km} className={Number(distance) === km ? 'active' : ''} aria-pressed={Number(distance) === km} onClick={() => chooseDistance(String(km))}>{km} km</button>)}</div>
      <span className="field-label">Starting point</span>
      <div className="hunter-start-actions">
        <button className="secondary" aria-pressed={startMode === 'location' || start?.source === 'location'} disabled={startMode === 'location'} onClick={() => onStartMode('location')}><Icon name="pin" size={16} />{startMode === 'location' ? 'Locating…' : 'Use my location'}</button>
        <button className="secondary" aria-pressed={startMode === 'map' || start?.source === 'map'} onClick={() => onStartMode('map')}><Icon name="pin" size={16} />Choose on map</button>
      </div>
      {startMode && <p className="note" role="status">{startMode === 'map' ? 'Click your starting point on the map.' : 'Waiting for your GPS location.'} <button className="text-button" onClick={() => onStartMode(null)}>Cancel</button></p>}
      {start && <p className="note">{start.source === 'location' ? 'Current location' : 'Map start selected'} · {start.coordinate[1].toFixed(5)}, {start.coordinate[0].toFixed(5)}</p>}
      {startError && <p className="alert" role="alert">{startError}</p>}
      <button className="primary full" disabled={!start || !validDistance || suggesting} onClick={() => void suggest()}><Icon name="route" size={17} />{suggesting ? 'Finding routes…' : 'Suggest routes'}</button>
      {suggestionError && <p className="alert" role="alert">{suggestionError}</p>}
      {suggestions && <><p className="note">{suggestions.items.length ? `${suggestions.items.length} route options · mapped start ${Math.round(suggestions.start_offset_m)} m from your chosen point.` : 'No route with new nodes is reachable from this start at the requested distance.'}</p>
        {suggestions.items.map((route, index) => <button key={index} className={`activity-row ${suggestedRoute === route ? 'selected' : ''}`} aria-pressed={suggestedRoute === route} onClick={() => onSuggestion(route)}><span className="row-icon"><Icon name="route" size={18} /></span><span className="row-copy"><strong>{(route.distance_m / 1000).toFixed(2)} km</strong><span>+{route.new_nodes.toLocaleString()} new nodes</span></span><Icon name="arrow" size={15} /></button>)}
        {suggestions.items.length > 0 && <p className="note">Estimated node gains. Check local access and closures.</p>}
        {suggestedRoute && <button className="text-button" onClick={() => onSuggestion(null)}>Hide suggested route</button>}
      </>}
    </div>}
    <p className="note">{state.coverageScope === 'filtered' ? 'Find original GPS nodes missing in this selection. They may already be visited in your lifetime history.' : 'Find original GPS nodes you haven’t visited. GPS gaps can remain on normally or manually completed streets.'}</p>
    {state.mapError ? <div className="alert" role="alert">{state.mapError}<button className="text-button" onClick={() => void runtime.explore.retry()}>Retry</button></div> : state.mapStatus === 'loading' ? <p className="note" role="status">Updating missing nodes for this view…</p> : !zoomed ? <><p className="note">Zoom closer to select individual missing nodes.</p><button className="secondary full" onClick={onZoom}>Zoom to missing nodes</button></> : !snapshot || snapshot.geography_state === 'geography_pending' ? <p className="note">Missing-node coverage is not available in this area yet.</p> : <>
      {snapshot.node_state === 'pending' && <p className="note">Some coverage is unavailable or still processing. Only nodes from ready datasets appear.</p>}
      {snapshot.limits.missing_nodes.truncated && <p className="note">This view is limited to {snapshot.limits.missing_nodes.limit.toLocaleString()} missing nodes. Zoom in to see a smaller area.</p>}
      {selected && <div className="hunter-selection" ref={selection}><strong>Missing node {selected.node_id}</strong><span>{selected.latitude.toFixed(6)}, {selected.longitude.toFixed(6)}</span><button className="primary full" disabled={planner.waypoints.length >= 20} onClick={() => onAdd(selected)}><Icon name="plus" size={16} />Add node to route</button>{planner.waypoints.length >= 20 && <p className="note">Your route already has 20 waypoints. Remove one to add this node.</p>}</div>}
      {!nodes.length && <p className="note">{snapshot.node_state === 'pending' ? 'No missing nodes in the ready coverage shown so far.' : 'No missing GPS nodes in the supported area of this view.'}</p>}
      <div className="hunter-list">{nodes.slice(0, shown).map((node) => <button key={nodeKey(node)} className={`node-row ${selected && nodeKey(selected) === nodeKey(node) ? 'selected' : ''}`} aria-pressed={Boolean(selected && nodeKey(selected) === nodeKey(node))} onClick={() => onSelect(node)}><Icon name="pin" size={16} /><span>Node {node.node_id}<small>{node.latitude.toFixed(5)}, {node.longitude.toFixed(5)}</small></span><Icon name="arrow" size={14} /></button>)}</div>
      {shown < nodes.length && <button className="secondary full" onClick={() => setShown(shown + 20)}>Show more nodes</button>}
    </>}
  </section>;
}
