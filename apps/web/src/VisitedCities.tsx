import { useEffect, useState } from 'react';
import type { VisitedCityItem, VisitedCityPage } from '../../mobile/src/api/generated';
import type { Runtime } from './runtime';
import { useStore } from './hooks';
import { Icon } from './icons';

export function VisitedCities({ runtime, onOpen }: { runtime: Runtime; onOpen: (city: VisitedCityItem) => void }) {
  const { rule } = useStore(runtime.cities);
  const { data: sync } = useStore(runtime.sync);
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<VisitedCityPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  useEffect(() => { setResult(null); }, [page, rule]);
  useEffect(() => {
    const controller = new AbortController();
    setError(null);
    void runtime.visitedCities(page, rule, controller.signal).then(data => {
      if (!controller.signal.aborted) setResult(data);
    }).catch(err => {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'Could not load visited cities.');
    });
    return () => controller.abort();
  }, [runtime, page, rule, sync?.change_token, retry]);

  return <section className="visited-cities" aria-label="Visited cities">
    <div className="section-title"><h2>Visited cities</h2>{result && <span className="pill">{result.total.toLocaleString()}</span>}</div>
    {error ? <div className="alert">{error}<button className="text-button" onClick={() => setRetry(value => value + 1)}>Retry</button></div>
      : !result ? <p className="note" role="status">Loading city progress…</p>
      : !result.items.length ? <p className="note">City results appear as your activities are matched to street data.</p>
      : result.items.map(city => {
        const percent = city.completed_streets === null || !city.eligible_streets ? null : city.completed_streets / city.eligible_streets * 100;
        return <button className="visited-city-card" key={`${city.dataset_id}:${city.id}`} onClick={() => onOpen(city)}>
          <div className="visited-city-title"><strong>{city.name}</strong><span>{percent === null ? city.coverage_state : `${percent.toFixed(1)}%`}</span><Icon name="arrow" size={15} /></div>
          {percent !== null && <><div className="progress-track"><i style={{ width: `${percent}%` }} /></div>
            <div className="visited-city-counts"><span>{city.completed_streets?.toLocaleString()} / {city.eligible_streets?.toLocaleString()} streets</span>
              <span>{city.visited_nodes?.toLocaleString()} / {city.eligible_nodes?.toLocaleString()} nodes</span></div></>}
        </button>;
      })}
    {result && result.total > result.page_size && <div className="visited-city-pagination">
      <button className="secondary" disabled={page === 1} onClick={() => setPage(value => value - 1)}>Previous</button>
      <button className="secondary" disabled={page * result.page_size >= result.total} onClick={() => setPage(value => value + 1)}>Next</button>
    </div>}
  </section>;
}
