import { useEffect, useRef, useState } from 'react';
import type { Runtime } from './runtime';
import type { AuthController } from '../../mobile/src/auth/controller';
import type { StreetFilter, StreetSort } from '../../mobile/src/api/cities';
import { useStore } from './hooks';
import { Icon } from './icons';
import type { IconName } from './icons';
import { ExploreMap } from './Map';
import { Imports } from './Imports';
import { Planner } from './Planner';
import { NodeHunter, nodeKey, type RunStart, type RunStartMode } from './NodeHunter';
import { ActivityImpact } from './ActivityImpact';
import { ActivityStatistics } from './ActivityStatistics';
import { ActivitySources } from './ActivitySources';
import { Modal } from './Modal';
import { ActivityFilters } from './ActivityFilters';
import { Account } from './Account';
import { Sources } from './Sources';
import { Insights } from './Insights';
import { insightLink, insightOwner } from './insightLinks';
import { CoveragePreparation } from './CoveragePreparation';
import { VisitedCities } from './VisitedCities';
import { BrowserViewports } from './viewports';
import type { MissingNode, RouteSuggestion } from '../../mobile/src/api/generated';

type Tab = 'explore' | 'activities' | 'cities' | 'imports' | 'routes' | 'sources' | 'account' | 'insights';
const TABS: { id: Tab; name: string; icon: IconName }[] = [
  { id: 'explore', name: 'Explore', icon: 'compass' }, { id: 'activities', name: 'Activities', icon: 'route' },
  { id: 'cities', name: 'Cities & streets', icon: 'city' }, { id: 'imports', name: 'Imports', icon: 'upload' },
  { id: 'routes', name: 'Routes', icon: 'route' },
  { id: 'sources', name: 'Sources & sync', icon: 'refresh' },
  { id: 'insights', name: 'Insights', icon: 'layers' },
  { id: 'account', name: 'Account', icon: 'layers' },
];
const count = (value: number | null | undefined) => value == null ? '—' : value.toLocaleString();
const date = (value: string) => value === 'unknown' ? 'Date unknown' : new Date(`${value}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

export function App({ runtime, auth, developmentAccount = false }: { runtime: Runtime; auth: AuthController; developmentAccount?: boolean }) {
  const authState = useStore(auth); const activities = useStore(runtime.activities); const explore = useStore(runtime.explore);
  const cities = useStore(runtime.cities); const corrections = useStore(runtime.corrections);
  const sync = useStore(runtime.sync);
  const activitySources = useStore(runtime.activitySources);
  const [tab, setTab] = useState<Tab>('explore'); const [loginOpen, setLoginOpen] = useState(false);
  const [reason, setReason] = useState(''); const [deleteOpen, setDeleteOpen] = useState(false);
  const [showMissing, setShowMissing] = useState(false);
  const [nodeZoomRequest, setNodeZoomRequest] = useState(0);
  const [runStart, setRunStart] = useState<{ accountId: string; start: RunStart } | null>(null);
  const [startMode, setStartMode] = useState<RunStartMode>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const [suggestion, setSuggestion] = useState<{ accountId: string; route: RouteSuggestion } | null>(null);
  const [selectedNodeKey, setSelectedNodeKey] = useState<string | null>(null);
  const [streetFocusRequest, setStreetFocusRequest] = useState(0);
  const [impactStreetId, setImpactStreetId] = useState<string | null>(null);
  const [focus, setFocus] = useState<[number, number] | null>(null);
  const [online, setOnline] = useState(navigator.onLine);
  const [deletedNotice, setDeletedNotice] = useState<string | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const accountId = authState.status === 'signed-in' ? authState.account.id : null;
  const suggestedRoute = suggestion?.accountId === accountId ? suggestion.route : null;
  const start = runStart?.accountId === accountId ? runStart.start : null;
  useEffect(() => { void auth.restore(); return () => { clearTimeout(searchTimer.current); }; }, [auth]);
  useEffect(() => {
    clearTimeout(searchTimer.current); setTab('explore'); setLoginOpen(false); setDeleteOpen(false); setReason(''); setShowMissing(false); setNodeZoomRequest(0); setSelectedNodeKey(null); setFocus(null); setSuggestion(null); setRunStart(null); setStartMode(null); setStartError(null);
    setLinkError(null);
    if (!accountId) return;
    setDeletedNotice(null);
    runtime.explore.setConnection(navigator.onLine);
  }, [accountId, runtime]);
  useEffect(() => {
    const link = insightLink(window.location.search);
    if (!accountId || !link) return;
    let active = true;
    const generation = runtime.activities.getAccountGeneration();
    void insightOwner(accountId).then((owner) => {
      if (!active || generation !== runtime.activities.getAccountGeneration()) return;
      if (owner !== link.owner) { setLinkError('This Insights link belongs to another account. Sign in to that account to open it.'); return; }
      if (link.activity) { setTab('activities'); void runtime.activities.selectActivity(link.activity); }
      else if (link.street) { setTab('cities'); void runtime.cities.openMapStreet(link.street.dataset, link.street.city, link.street.id); }
    }).catch(() => { if (active) setLinkError('This Insights link could not be opened.'); });
    return () => { active = false; };
  }, [accountId, runtime]);
  useEffect(() => {
    const disconnected = () => { setOnline(false); runtime.explore.setConnection(false); runtime.sync.setEligible(false); };
    const connected = () => { setOnline(true); runtime.explore.setConnection(true); runtime.sync.setEligible(Boolean(accountId) && document.visibilityState === 'visible'); void runtime.sync.pollIfDue(); };
    window.addEventListener('offline', disconnected); window.addEventListener('online', connected);
    return () => { window.removeEventListener('offline', disconnected); window.removeEventListener('online', connected); };
  }, [runtime, accountId]);
  useEffect(() => { setSelectedNodeKey(null); setFocus(null); setImpactStreetId(null); }, [explore.filters, explore.coverageScope]);
  useEffect(() => {
    const eligibility = () => {
      runtime.sync.setEligible(Boolean(accountId) && document.visibilityState === 'visible' && navigator.onLine);
      void runtime.sync.pollIfDue();
    };
    eligibility();
    document.addEventListener('visibilitychange', eligibility);
    const timer = setInterval(() => { void runtime.sync.pollIfDue(); }, 2500);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', eligibility); runtime.sync.setEligible(false); };
  }, [accountId, runtime]);
  useEffect(() => { setReason(''); }, [cities.selectedStreetId]);
  useEffect(() => { if (!showMissing || explore.mapStatus !== 'ready') setSelectedNodeKey(null); }, [showMissing, explore.mapStatus]);
  useEffect(() => { setImpactStreetId(null); }, [accountId, activities.selectedId, activities.impactDatasetId, activities.impactRule]);
  useEffect(() => { setDeleteOpen(false); }, [activities.selectedId]);
  useEffect(() => { if (!showMissing || tab !== 'explore') { setSuggestion(null); setRunStart(null); setStartMode(null); setStartError(null); } }, [showMissing, tab]);
  const impactStreet = activities.impact?.streets.find((street) => street.street_id === impactStreetId) ?? null;
  const login = () => { setLoginOpen(true); void auth.signIn(); };
  const cancelLogin = () => { if (auth.cancelSignIn()) setLoginOpen(false); else if (authState.status !== 'signing-in') setLoginOpen(false); };
  const regionOptions = cities.datasets.map(dataset => ({ id: dataset.dataset_id, region: dataset.region, state: dataset.state }));
  if (cities.selectedDatasetId && !regionOptions.some(option => option.id === cities.selectedDatasetId)) {
    regionOptions.push({ id: cities.selectedDatasetId, region: cities.selectedDataset?.region ?? explore.map?.datasets.find(dataset => dataset.id === cities.selectedDatasetId)?.region ?? 'Selected map region', state: cities.selectedDataset?.state ?? 'ready' });
  }
  const country = (region: string) => region.match(/, ([A-Z]{2})$/)?.[1] ?? 'ZZZ';
  regionOptions.sort((a, b) => country(a.region).localeCompare(country(b.region)) || a.region.localeCompare(b.region));
  const regionId = cities.selectedDatasetId ?? explore.map?.datasets[0]?.id;
  const region = regionId ? explore.progress?.datasets.find((dataset) => dataset.dataset_id === regionId) ?? (explore.coverageScope === 'lifetime' && cities.selectedDataset?.dataset_id === regionId ? cities.selectedDataset : null) : explore.progress?.datasets[0];
  const known = region?.state === 'ready' || region?.state === 'not-matched';
  const targetsAvailable = online && (explore.mapStatus === 'ready' || explore.mapStatus === 'empty') && cities.detailStatus === 'ready';
  const percent = known && region.eligible_streets && region.completed_streets !== null ? Math.round(region.completed_streets / region.eligible_streets * 100) : null;
  const onSearch = (value: string) => {
    clearTimeout(searchTimer.current);
    const generation = runtime.imports.getAccountGeneration();
    searchTimer.current = setTimeout(() => { if (generation !== runtime.imports.getAccountGeneration()) return; void runtime.activities.loadPage(value); }, 250);
  };
  const openActivity = (id: string) => { setTab('activities'); void runtime.activities.selectActivity(id); };
  const selectedNode = showMissing && explore.mapStatus === 'ready' ? explore.map?.missing_nodes.find((node) => nodeKey(node) === selectedNodeKey) ?? null : null;
  const selectNode = (node: MissingNode) => { if (runtime.explore.getState().mapStatus !== 'ready') return; setSelectedNodeKey(nodeKey(node)); setTab(tab === 'routes' ? 'routes' : 'explore'); };
  const addNode = (node: MissingNode) => {
    const view = runtime.explore.getState();
    const current = view.mapStatus === 'ready' ? view.map?.missing_nodes.find((item) => nodeKey(item) === nodeKey(node)) : null;
    if (!current) return;
    if (runtime.planner.addWaypoint([current.longitude, current.latitude])) { setTab('routes'); setSelectedNodeKey(null); }
  };
  const chooseStartMode = (mode: RunStartMode) => {
    setStartMode(mode); setStartError(null); setSuggestion(null); if (mode) setRunStart(null);
  };
  const chooseStart = (point: RunStart) => {
    if (!accountId) return;
    setStartMode(null); setStartError(null); setFocus(null); setSuggestion(null); setRunStart({ accountId, start: point });
  };
  const hunter = showMissing ? <NodeHunter key={accountId} runtime={runtime} start={start} startMode={startMode} startError={startError} onStartMode={chooseStartMode} suggestedRoute={suggestedRoute} onSuggestion={tab === 'explore' ? (route) => { setFocus(null); setSuggestion(route && accountId ? { accountId, route } : null); } : undefined} selected={selectedNode} onSelect={selectNode} onAdd={addNode} onZoom={() => setNodeZoomRequest((value) => value + 1)} /> : null;
  const refresh = () => { if (navigator.onLine) void runtime.sync.retryRefresh(); };
  const accountDeleted = (owner: string, status: 'cleanup-pending' | 'complete') => {
    try { new BrowserViewports(window.localStorage).forget(owner); } catch { /* Storage can be denied. */ }
    void runtime.sessions.getToken().then((token) => { if (token === null) setDeletedNotice(status === 'complete' ? 'Your account and original files have been removed.' : 'Your account has been removed. Original files are queued for removal.'); }).catch(() => { /* Avoid showing an old account notice when session storage is unavailable. */ });
  };
  return <div className="app-shell">
    <header className="topbar"><a className="brand" href="/" aria-label="City Runner home"><span className="brand-mark"><Icon name="route" size={22} /></span><span>CITY<span className="brand-light">RUNNER</span></span></a>
      <nav className="top-nav" aria-label="Main navigation">{TABS.map((item) => <button key={item.id} className={tab === item.id ? 'active' : ''} disabled={!accountId && item.id !== 'explore'} onClick={() => setTab(item.id)}>{item.name}</button>)}</nav>
      <div className="account-actions">{developmentAccount && accountId === 'web-test-alice' && <span className="pill">Test account</span>}{accountId ? <><button className="account-avatar" title="Your account" aria-label="Open account settings" onClick={() => setTab('account')}>CR</button><button className="icon-button" title="Sign out" aria-label="Sign out" onClick={() => { runtime.following.stop(); window.google?.accounts.id.disableAutoSelect(); void auth.logout(); }}><Icon name="logout" size={19} /></button></> : <button className="primary compact" onClick={login} disabled={authState.status === 'restoring' || authState.status === 'signing-in'}>Sign in<Icon name="arrow" size={16} /></button>}</div>
    </header>
    <div className="workspace"><aside className="sidebar"><div className="panel-content">{!accountId && deletedNotice && <div className="success-message" role="status">{deletedNotice}</div>}
      {!accountId ? <><div className="panel-heading welcome"><span className="eyebrow">GO A LITTLE FURTHER</span><h1>Your city.<br />A new perspective.</h1><p>Turn everyday runs into a map of everywhere you’ve been — and everything still waiting.</p></div><div className="welcome-art"><svg viewBox="0 0 300 150" aria-hidden="true"><path d="M-20 25H60V65H125V20H190V100H320M-20 110H100V140H225V50H320M45-20V170M155-20V170M270-20V170" fill="none" stroke="#dfe8d8" strokeWidth="18" /><path d="M45 140V65H125V20H190V100H270V50" fill="none" stroke="#276b55" strokeWidth="4" strokeLinecap="round" /><circle cx="45" cy="140" r="7" fill="#276b55" stroke="#fff" strokeWidth="3" /><circle cx="270" cy="50" r="8" fill="#e4ae60" stroke="#fff" strokeWidth="3" /></svg><span className="art-label"><span className="live-dot" />Your next street is out there.</span></div><div className="welcome-feature"><Icon name="route" /><div><h3>Your runs, connected</h3><p>Import GPX or FIT activities and keep your history in one place.</p></div></div><div className="welcome-feature"><Icon name="compass" /><div><h3>Find a fresh direction</h3><p>See your coverage and discover the streets you haven’t explored.</p></div></div><button className="primary full" onClick={login} disabled={authState.status === 'restoring' || authState.status === 'signing-in'}>{authState.status === 'restoring' ? 'Restoring your session…' : 'Start exploring'}<Icon name="arrow" size={18} /></button><p className="privacy-note">Your activity history is private to your account.</p>{'error' in authState && authState.error && <div className="alert" role="alert">{authState.error}<button className="text-button" onClick={() => void auth.restore()}>Retry</button></div>}</>
      : <>
        {linkError && <div className="alert" role="alert">{linkError}</div>}
        {(!online || explore.mapStatus === 'offline' || explore.progressStatus === 'offline') && <div className="connection-status" role="status"><strong>{online ? 'Connection interrupted' : 'You’re offline'}</strong><p>{explore.progress ? 'Showing last loaded progress. Map coverage and targets are unavailable until refreshed.' : 'Map coverage and targets are unavailable until you reconnect.'}</p><button className="secondary" disabled={!online} onClick={refresh}>Retry connection</button></div>}
        {online && tab !== 'sources' && sync.error && <div className="alert" role="alert">{sync.error}<button className="text-button" onClick={refresh}>Retry refresh</button></div>}
        {tab === 'explore' && <VisitedCities key={accountId} runtime={runtime} onOpen={(city) => { setTab('cities'); setFocus(null); setImpactStreetId(null); setSelectedNodeKey(null); runtime.cities.openVisitedCity(city); }} />}
        {tab !== 'account' && tab !== 'sources' && tab !== 'insights' && <ActivityFilters runtime={runtime} />}
        {(tab === 'explore' || tab === 'imports' || tab === 'cities') && <CoveragePreparation runtime={runtime} online={online} />}
        {tab === 'explore' && <><div className="progress-card"><div className="progress-caption"><span>{region?.region ?? cities.selectedDataset?.region ?? 'Your coverage'}</span><span className="pill">{known ? explore.coverageScope === 'filtered' ? 'Selection GPS coverage' : 'Lifetime GPS coverage' : region?.state?.replaceAll('-', ' ') ?? (cities.selectedDataset ? 'Coverage unavailable' : 'No dataset yet')}</span></div><div className="progress-number">{percent === null ? '—' : `${percent}%`}<span>streets completed</span></div><div className="progress-track"><i style={{ width: `${percent ?? 0}%` }} /></div><div className="progress-foot"><span>{count(known ? region.completed_streets : null)} / {count(known ? region.eligible_streets : null)} streets</span><Icon name="compass" size={16} /></div>{known && explore.coverageScope === 'lifetime' && region.manual_completed_streets > 0 && <p className="note">{count(region.manual_completed_streets)} manually completed separately.</p>}</div><div className="stat-grid"><div><Icon name="route" /><strong>{count(activities.total)}</strong><span>activities</span></div><div><Icon name="pin" /><strong>{count(known ? region.visited_node_count : null)}</strong><span>GPS nodes visited</span></div></div>{cities.selectedDatasetId && !region && explore.coverageScope === 'filtered' && <p className="note">This region is outside the selection overview limit. Its map still uses your activity filters.</p>}{explore.progressError && <div className="alert" role="alert">{explore.progressError}</div>}{explore.progress?.pending_imports ? <p className="note">{explore.progress.pending_imports} import(s) still processing. Coverage refreshes in the foreground.</p> : null}<button className="secondary full" onClick={() => setShowMissing(!showMissing)}><Icon name="pin" size={17} />{showMissing ? 'Hide Node Hunter' : 'Find missing nodes'}</button>{hunter}<div className="section-title"><h2>Recent activities</h2><button className="text-button" onClick={() => setTab('activities')}>View all<Icon name="arrow" size={14} /></button></div><ActivityRows state={activities} onSelect={openActivity} limit={4} /><button className="secondary full" onClick={() => setTab('imports')}><Icon name="plus" size={17} />Import activities</button><div className="tip"><Icon name="compass" size={20} /><p>Zoom into the map to find the original GPS nodes still waiting to be visited.</p></div></>}
        {tab === 'activities' && <><div className="panel-heading"><span className="eyebrow">YOUR EXPLORATION JOURNAL</span><h1>Activities</h1><p>{count(activities.total)} activities, countless corners.</p></div><label className="search-field"><Icon name="search" size={17} /><input aria-label="Search activities" placeholder="Search activities or dates…" onChange={(event) => onSearch(event.target.value)} defaultValue={activities.query} /></label><ActivityRows state={activities} onSelect={openActivity} />{activities.items.length < activities.total && <button className="secondary full" disabled={activities.listStatus === 'loading-more'} onClick={() => void runtime.activities.loadMore()}>Load more activities</button>}{activities.listError && <div className="alert" role="alert">{activities.listError}<button className="text-button" onClick={() => void runtime.activities.retryList()}>Retry</button></div>}{activities.detailStatus === 'loading' && <p className="note">Loading activity…</p>}{activities.detailError && <div className="alert" role="alert">{activities.detailError}</div>}{activities.detail && <div className="detail-card"><span className="eyebrow">SELECTED ACTIVITY</span><h2>{activities.detail.name}</h2><p>{date(activities.detail.date)} · {activities.detail.type}</p><ActivityStatistics activity={activities.detail} /><ActivityImpact runtime={runtime} selectedStreetId={impactStreetId} onFocus={(street) => { setFocus(null); setImpactStreetId(street.street_id); setStreetFocusRequest((value) => value + 1); }} onDetails={(street) => { setFocus(null); setImpactStreetId(street.street_id); setStreetFocusRequest((value) => value + 1); setTab('cities'); runtime.cities.openMapStreet(street.dataset_id, street.city_id, street.street_id, street.city_name); }} /><details className="recording-details"><summary>Recording details</summary><div className="detail-metrics"><span><strong>{count(activities.detail.tracks.reduce((total, segment) => total + segment.length, 0))}</strong> original GPS samples</span><span><strong>{activities.detail.tracks.length}</strong> track segments</span></div><p className="note">{activities.detail.processed ? 'Coverage processed.' : 'Coverage is pending.'}{activities.detail.unmapped_points > 0 ? ` ${count(activities.detail.unmapped_points)} samples outside supported geography.` : ''}</p></details><ActivitySources key={activities.detail.id} runtime={runtime} activityId={activities.detail.id} /><button className="danger text-button" onClick={() => setDeleteOpen(true)} disabled={corrections.pending !== null || activitySources.removingSourceId !== null}>Delete activity</button></div>}</>}
        {tab === 'cities' && <><div className="panel-heading"><span className="eyebrow">DISCOVER WHAT’S NEXT</span><h1>Cities & streets</h1><p>Choose a region, find a city, explore its remaining streets.</p><p className="note">City and street details use lifetime coverage.</p></div><label className="search-field"><Icon name="search" size={17} /><input aria-label="Search regions" placeholder="Find a region…" value={cities.datasetQuery} maxLength={200} onChange={(event) => runtime.cities.setDatasetQuery(event.target.value)} /></label><label className="field-label">Region<select aria-label="Region" value={cities.selectedDatasetId ?? ''} onChange={(event) => { setImpactStreetId(null); setFocus(null); setSelectedNodeKey(null); runtime.cities.selectDataset(event.target.value || null); }}><option value="">Choose a region</option>{regionOptions.map(option => <option key={option.id} value={option.id}>{option.region}{option.state !== 'ready' ? ` · ${option.state}` : ''}</option>)}</select></label>{cities.datasetStatus === 'loading' && <p className="note">Loading regions…</p>}{cities.datasetStatus === 'empty' && <p className="note">No regions match this search.</p>}{cities.datasets.length < cities.datasetTotal && <button className="secondary full" disabled={cities.datasetStatus === 'loading-more'} onClick={() => void runtime.cities.loadMoreDatasets()}>Load more regions</button>}{cities.selectedDataset?.state === 'pending' && <p className="note" role="status">Matching your activities to this region. Progress will appear when processing finishes.</p>}{cities.selectedDataset?.state === 'failed' && <p className="note" role="status">Coverage processing failed for this region. Check Sources & sync to retry.</p>}{!cities.selectedDatasetId && <div className="empty"><Icon name="city" size={30} /><h3>{cities.datasets.length ? 'A whole city to discover' : 'Coverage is getting started'}</h3><p>{cities.datasets.length ? 'Select an available region to browse its cities.' : 'No supported dataset is available yet. Imported activities remain in your history.'}</p></div>}
          {cities.selectedDatasetId && !cities.selectedCityId && <><label className="search-field"><Icon name="search" size={17} /><input aria-label="Search cities" placeholder="Find a city…" value={cities.cityQuery} onChange={(event) => runtime.cities.setCityQuery(event.target.value)} /></label>{cities.cities.map((city) => <button key={city.id} className="city-row" onClick={() => { setImpactStreetId(null); setFocus(null); setSelectedNodeKey(null); runtime.cities.selectCity(city.id); }}><span className="row-icon"><Icon name="city" size={18} /></span><span className="row-copy"><strong>{city.name}</strong><span>{city.completed_streets === null ? cities.cityCoverage?.status === 'failed' ? 'Coverage processing failed' : 'Coverage processing pending' : `${count(city.completed_streets)} / ${count(city.eligible_streets)} GPS-completed streets`}</span></span><Icon name="arrow" size={16} /></button>)}{cities.cityStatus === 'loading' && <p className="note">Loading cities…</p>}{cities.cityStatus === 'empty' && <p className="note">No matching cities in this region.</p>}{cities.cities.length < cities.cityTotal && <button className="secondary full" onClick={() => void runtime.cities.loadMoreCities()}>Load more cities</button>}</>}
          {cities.selectedCityId && !cities.selectedStreetId && <><button className="text-button back-link" onClick={() => runtime.cities.backToCities()}><Icon name="back" size={15} />Choose another city</button><h2>{cities.selectedCityName ?? cities.cities.find((city) => city.id === cities.selectedCityId)?.name ?? 'Streets'}</h2><label className="search-field"><Icon name="search" size={17} /><input aria-label="Search streets" placeholder="Find a street…" value={cities.streetQuery} onChange={(event) => runtime.cities.setStreetQuery(event.target.value)} /></label><div className="filter-tabs">{(['all', 'incomplete', 'missing', 'partial', 'nearly-complete', 'completed'] as StreetFilter[]).map((filter) => <button key={filter} className={cities.streetFilter === filter ? 'active' : ''} aria-pressed={cities.streetFilter === filter} onClick={() => runtime.cities.setStreetFilter(filter)}>{filter === 'nearly-complete' ? 'Nearly done' : filter === 'incomplete' ? 'Remaining' : filter === 'completed' ? 'Done' : filter === 'missing' ? 'Unvisited' : filter[0].toUpperCase() + filter.slice(1)}</button>)}</div><label className="field-label">Sort streets<select aria-label="Sort streets" value={cities.streetSort} onChange={(event) => runtime.cities.setStreetSort(event.target.value as StreetSort)}><option value="status">Status · unvisited first</option><option value="name">Name A–Z</option><option value="completion-desc">Most explored first</option><option value="completion-asc">Least explored first</option><option value="remaining-asc">Fewest missing nodes first</option></select></label>{cities.streetFilter === 'nearly-complete' && <p className="note">At least 80% GPS coverage, still below completion. Manually completed streets are excluded.</p>}{cities.streetCoverage && !cities.streetSortApplied && <p className="note">Coverage is unavailable; streets are shown by name until progress sorting is available.</p>}{!cities.streetFilterApplied && <p className="note">Coverage is unavailable; the completion filter is not applied yet.</p>}{['ready', 'empty'].includes(cities.streetStatus) && <p className="note">{count(cities.streetTotal)} streets</p>}{cities.streets.map((street) => <button className="street-row" key={street.id} onClick={() => { setImpactStreetId(null); runtime.cities.selectStreet(street.id); }}><span className={`street-state ${street.effective_state ?? 'pending'}`}><Icon name={street.effective_state === 'complete' ? 'check' : 'route'} size={17} /></span><span className="row-copy"><strong>{street.name}</strong><span>{street.state ? `${street.effective_state === 'complete' ? 'Completed' : street.state === 'missing' ? 'Unvisited' : 'Partial'} · ${Math.floor((street.visited_nodes ?? 0) / (street.eligible_nodes || 1) * 100)}% GPS · ${count(street.visited_nodes)} / ${count(street.eligible_nodes)} nodes${street.manual_completed ? ' · manual completion' : ''}` : 'Coverage pending'}</span></span><Icon name="arrow" size={15} /></button>)}{cities.streetStatus === 'loading' && <p className="note">Loading streets…</p>}{cities.streetStatus === 'empty' && <p className="note">No streets match this filter.</p>}{cities.streets.length < cities.streetTotal && <button className="secondary full" onClick={() => void runtime.cities.loadMoreStreets()}>Load more streets</button>}</>}
          {cities.selectedStreetId && <><button className="text-button back-link" onClick={() => { setImpactStreetId(null); runtime.cities.backToStreets(); }}><Icon name="back" size={15} />Back to streets</button>{cities.detail ? <><h2>{cities.detail.name}</h2><div className="detail-card"><div className="detail-metrics"><span><strong>{count(cities.detail.visited_nodes)} / {count(cities.detail.eligible_nodes)}</strong> GPS nodes visited</span><span><strong>{cities.detail.effective_state ?? 'Pending'}</strong>effective completion</span></div>{cities.detail.manual_completed && <p className="note">Manual completion: {cities.detail.manual_reason}</p>}<p className="note">{cities.remainingNodes === null ? 'Remaining nodes are pending coverage processing.' : `${count(cities.detail.remaining_nodes_page.total)} original GPS nodes remain.`}</p>{cities.remainingNodes?.map((node, index) => <div className="node-planner-row" key={node.id}><button className="node-row" disabled={!targetsAvailable} onClick={() => { if (targetsAvailable) setFocus([node.longitude, node.latitude]); }}><Icon name="pin" size={15} /><span>Remaining node {index + 1}</span><Icon name="arrow" size={14} /></button><button className="icon-button" aria-label={`Add remaining node ${index + 1} to route`} disabled={!targetsAvailable} onClick={() => { if (targetsAvailable && runtime.planner.addWaypoint([node.longitude, node.latitude])) { setTab('routes'); setFocus([node.longitude, node.latitude]); } }}><Icon name="plus" size={15} /></button></div>)}{cities.remainingNodes && cities.remainingNodes.length < (cities.detail.remaining_nodes_page.total ?? 0) && <button className="text-button" onClick={() => void runtime.cities.loadMoreNodes()}>Load more remaining nodes</button>}</div><h3>Contributing activities</h3>{cities.contributionAvailable ? cities.contributions.length ? cities.contributions.map((activity) => <button className="activity-row" key={activity.id} onClick={() => openActivity(activity.id)}><span className="row-icon"><Icon name="route" size={18} /></span><span className="row-copy"><strong>{activity.name}</strong><span>{activity.supported_nodes} supported nodes · {date(activity.date)}</span></span><Icon name="arrow" size={15} /></button>) : <p className="note">No activities contribute to this street yet.</p> : <p className="note">Contributions are pending.</p>}{cities.contributionAvailable && cities.contributions.length < (cities.contributionTotal ?? 0) && <button className="text-button" onClick={() => void runtime.cities.loadMoreContributions()}>Load more activities</button>}<div className="manual-section"><h3>Manual completion</h3><p className="note">Keep a separate label when a street cannot be explored. GPS visits stay unchanged.</p>{cities.detail.manual_completed ? <button className="secondary full" disabled={corrections.pending !== null} onClick={() => void runtime.corrections.undoManualCompletion(cities.detail!.id, cities.detail!.dataset_id)}>Undo manual completion</button> : <form onSubmit={(event) => { event.preventDefault(); void runtime.corrections.markComplete(cities.detail!.id, cities.detail!.dataset_id, reason); }}><textarea aria-label="Manual completion reason" placeholder="Why are you marking this street complete?" value={reason} maxLength={500} onChange={(event) => setReason(event.target.value)} required /><button className="secondary full" disabled={corrections.pending !== null || !reason.trim()}>Mark manually complete</button></form>}</div></> : <p className="note">Loading street details…</p>}</>}
          {[cities.progressError, cities.datasetError, cities.cityError, cities.streetError, cities.detailError, cities.contributionError].filter(Boolean).map((error, index) => <div className="alert" role="alert" key={index}>{error}<button className="text-button" onClick={() => void runtime.cities.retry()}>Retry</button></div>)}
        </>}
        {tab === 'imports' && <Imports runtime={runtime} onOpenActivity={openActivity} />}
        {tab === 'account' && <Account key={accountId} runtime={runtime} accountId={accountId} onDeleted={accountDeleted} />}
        {tab === 'sources' && <Sources runtime={runtime} online={online} onImports={() => setTab('imports')} onActivity={openActivity} />}
        {tab === 'insights' && <Insights key={accountId} runtime={runtime} />}
        {tab === 'routes' && <><Planner runtime={runtime} onFocus={setFocus} />{hunter}</>}
        {corrections.error && <div className="alert" role="alert">{corrections.error}</div>}{corrections.message && <p className="success-message" role="status">{corrections.message}</p>}
      </>}
    </div><footer className="sidebar-footer"><span className="live-dot" />{accountId ? 'Your history. Your pace.' : 'Explore a little more.'}{accountId && <button className="icon-button" title="Refresh your data" aria-label="Refresh your data" onClick={refresh}><Icon name="refresh" size={15} /></button>}</footer></aside>
    <ExploreMap runtime={runtime} enabled={Boolean(accountId)} accountId={accountId} planning={tab === 'routes'} routeStart={tab === 'explore' && showMissing ? start : null} routeStartMode={tab === 'explore' && showMissing ? startMode : null} onRouteStart={chooseStart} onRouteStartError={(message) => { setStartError(message); setStartMode(null); }} suggestedRoute={tab === 'explore' && showMissing ? suggestedRoute : null} highlightCity={tab === 'cities'} streetFocusRequest={streetFocusRequest} selectedStreet={tab === 'activities' || tab === 'cities' && cities.selectedStreetId === impactStreet?.street_id ? impactStreet : null} selected={tab === 'activities' ? activities.detail : null} focus={focus} showMissing={showMissing} onMissingChange={setShowMissing} selectedNode={selectedNode} onNode={selectNode} nodeZoomRequest={nodeZoomRequest} onStreet={(feature) => { const p = feature.properties; if (!p) return; setImpactStreetId(null); setTab('cities'); runtime.cities.openMapStreet(String(p.dataset_id), String(p.city_id), String(p.id), explore.map?.cities.find((city) => city.id === String(p.city_id) && city.dataset_id === String(p.dataset_id))?.name); }} />
    </div>
    {loginOpen && !accountId && <Modal labelledBy="login-title" onClose={cancelLogin}><button className="modal-close icon-button" aria-label="Close sign-in" disabled={authState.status === 'signing-in' && authState.step === 'exchange'} onClick={cancelLogin}><Icon name="close" /></button><span className="brand-mark large"><Icon name="route" size={28} /></span><span className="eyebrow">WELCOME TO CITY RUNNER</span><h2 id="login-title">Your next chapter<br />starts here.</h2><p>Sign in to import activities and explore your personal coverage map.</p><div id="google-signin-button" />{authState.status === 'signing-in' && authState.step !== 'provider' && <p className="note" role="status">{authState.step === 'exchange' ? 'Completing sign-in…' : 'Preparing secure sign-in…'}</p>}{'error' in authState && authState.error && <><div className="alert" role="alert">{authState.error}</div><button className="secondary full" onClick={() => void auth.signIn()}>Retry sign-in</button></>}<p className="privacy-note">Your activity history stays private.</p></Modal>}
    {deleteOpen && accountId && activities.detail && <Modal labelledBy="delete-title" onClose={() => { if (!corrections.pending) setDeleteOpen(false); }}><h2 id="delete-title">Delete this activity?</h2><p>{activities.detail.name} and all its imported files and coverage support will be removed. Other activities keep their coverage.</p><div className="modal-actions"><button className="secondary" disabled={corrections.pending !== null} onClick={() => setDeleteOpen(false)}>Keep activity</button><button className="primary destructive" disabled={corrections.pending !== null} onClick={() => { const id = activities.detail!.id; const generation = runtime.activities.getAccountGeneration(); void runtime.corrections.deleteActivity(id).then(() => { if (generation === runtime.activities.getAccountGeneration() && runtime.activities.getState().selectedId === id && !runtime.corrections.getState().error) setDeleteOpen(false); }); }}>Delete activity</button></div>{corrections.error && <div className="alert" role="alert">{corrections.error}</div>}</Modal>}
  </div>;
}

function ActivityRows({ state, onSelect, limit }: { state: ReturnType<Runtime['activities']['getState']>; onSelect: (id: string) => void; limit?: number }) {
  const filtered = Boolean(state.filters.date_from || state.filters.date_to || state.filters.activity_type || state.filters.source !== 'all');
  if (!state.items.length) return <div className="empty"><Icon name="route" size={30} /><h3>{state.listStatus === 'loading' ? 'Loading your history…' : state.query || filtered ? 'No matching activities' : 'An open road ahead'}</h3><p>{state.query || filtered ? 'Try another search or reset the activity filters.' : 'Import your first activity to start filling in your map.'}</p></div>;
  return <div className="activity-list">{state.items.slice(0, limit).map((activity) => <button key={activity.id} className={`activity-row ${state.selectedId === activity.id ? 'selected' : ''}`} onClick={() => onSelect(activity.id)}><span className="row-icon"><Icon name="route" size={18} /></span><span className="row-copy"><strong>{activity.name}</strong><span>{date(activity.date)} · {activity.type}</span><ActivityStatistics activity={activity} compact /></span>{activity.processed ? <span className="tiny-dot" title="Coverage processed" /> : <span className="pill muted">Pending</span>}</button>)}</div>;
}
