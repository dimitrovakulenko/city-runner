import type { Runtime } from './runtime';
import { useStore } from './hooks';

const countryNames = new Intl.DisplayNames(['en'], { type: 'region' });
const errorMessages: Record<string, string> = {
  city_provider_timeout: 'map provider timed out',
  city_provider_unavailable: 'map provider unavailable',
  city_provider_region_unavailable: 'map provider has no regional coverage',
  invalid_city_provider_response: 'invalid map provider response',
  city_boundary_unavailable: 'city boundary unavailable from map provider',
  city_country_boundary_unavailable: 'country boundary unavailable from map provider',
  city_provider_rate_limited: 'map provider rate limit',
  city_catalog_limit: 'country catalog exceeds the download limit',
  city_provider_response_limit: 'map download exceeds the size limit',
  city_import_failed: 'map import failed',
};
function reason(error: string | null) { return error ? ` · ${errorMessages[error] ?? 'preparation failed'}` : ''; }


export function CoveragePreparation({ runtime, online }: { runtime: Runtime; online: boolean }) {
  const state = useStore(runtime.preparation); const data = state.data;
  if (!state.error && (!data?.enabled || data.state === 'ready')) return null;
  const retry = async () => {
    const generation = runtime.preparation.getAccountGeneration();
    if (await runtime.preparation.retry() && generation === runtime.preparation.getAccountGeneration()) void runtime.sync.retryRefresh();
  };
  const paused = data?.provider_limit_reached && data.pending_sources > 0;
  const catalogErrors = data?.countries?.filter(country => country.error).length ?? 0;
  const status = [
    !online ? 'Offline' : null,
    data?.pending_sources ? `${data.pending_sources.toLocaleString()} activities pending` : null,
    data?.failed_sources ? `${data.failed_sources.toLocaleString()} need retry` : null,
    data?.unsupported_sources ? `${data.unsupported_sources.toLocaleString()} unsupported` : null,
    catalogErrors ? `${catalogErrors} catalog errors` : null,
    paused ? 'Resumes at 00:00 UTC' : null,
  ].filter(Boolean).join(' · ');
  return <section className="source-card coverage-preparation" aria-label="City preparation">
    <details>
      <summary className="coverage-preparation-summary">
        <strong>{data?.state === 'failed' ? 'City preparation needs attention' : data?.state === 'unsupported' ? 'Some locations need city coverage' : paused ? 'City coverage paused' : 'Preparing city coverage'}</strong>
        {status && <span role="status">{status}</span>}
      </summary>
      <p className="note" role="status">{!online ? 'Offline · showing last loaded city preparation.' : data?.state === 'unsupported' ? 'Some activity locations do not have supported city coverage yet. Your activities are saved.' : 'Your activities are saved. City coverage is updated as map data becomes available.'}</p>
      {paused && <p className="note">Today's map-download quota is exhausted. Queued downloads resume after midnight UTC.</p>}
      {data?.cities.filter(city => city.state !== 'ready').map(city => <p className="note" key={city.osm_relation_id}>{city.state === 'failed' ? `${city.name} preparation failed${reason(city.error)}` : city.state === 'importing' ? `Checking activity coverage in ${city.name}` : `Preparing ${city.name} coverage · ${city.state === 'fetching' ? 'downloading' : 'queued'}${reason(city.error)}`}</p>)}
      {data?.cities_truncated && data.cities.every(city => city.state !== 'ready') && <p className="note">Additional city preparation tasks are queued.</p>}
      {data?.countries && data.countries.length > 0 && <details><summary>Country map catalogs ({data.countries.length}) · {catalogErrors} last-attempt errors</summary>{data.countries.map(country => <p className="note" key={`${country.country_code}:${country.state}:${country.error}`}>{countryNames.of(country.country_code) ?? country.country_code} · {country.state === 'failed' ? 'failed' : country.state === 'fetching' ? 'downloading' : 'queued'}{reason(country.error)}</p>)}</details>}
    </details>
    {state.error && <div className="alert" role="alert">{state.error}<button className="text-button" disabled={!online || state.status === 'loading'} onClick={() => void runtime.sync.retryRefresh()}>Retry city status</button></div>}
    {data?.state === 'failed' && <button className="secondary full" disabled={!online || state.retrying || state.status === 'loading'} onClick={() => void retry()}>{state.retrying ? 'Retrying city preparation…' : 'Retry city preparation'}</button>}
  </section>;
}
