import type { ActivityFilters, MapLimits, MapResponse, ProgressResponse, TrackFeature, TrackPage, UploadResponse, UploadStatusResponse } from './generated';
import { appendActivityFilters, createApiRequest } from './client';
import type { SessionStore } from './client';

export interface GpxFile {
  uri: string;
  name: string;
  mimeType?: string | null;
  size?: number | null;
}

export type CoverageScope = 'lifetime' | 'filtered';
export interface MapLayers { missing: boolean; visited: boolean; streets?: boolean }

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface ExploreApi {
  getMap(bbox: [number, number, number, number], zoom: number, rule: 'normal' | 'strict', signal?: AbortSignal, filters?: ActivityFilters, coverageScope?: CoverageScope, layers?: MapLayers): Promise<MapResponse>;
  getProgress(rule: 'normal' | 'strict', signal?: AbortSignal, filters?: ActivityFilters, coverageScope?: CoverageScope): Promise<ProgressResponse>;
  upload(file: GpxFile, signal?: AbortSignal): Promise<UploadResponse>;
  getUpload(id: string, signal?: AbortSignal): Promise<UploadStatusResponse>;
}

export function createFixtureExploreApi(): ExploreApi {
  const emptyLimit = { returned: 0, limit: 0, truncated: false };
  const limits: MapLimits = { tracks: emptyLimit, streets: emptyLimit, missing_nodes: emptyLimit,
    cities: emptyLimit, points: emptyLimit, geometry_bytes: emptyLimit };
  return {
    async getMap(bbox, zoom) {
      return { bbox, zoom, geography_state: 'geography_pending', pending_imports: 0, dataset_truncated: false,
        datasets: [], cities: [], tracks: [], streets: [], missing_nodes: [], node_state: 'geography_pending',
        limits };
    },
    async getProgress(rule) {
      return { state: 'unsupported-geography', rule, datasets: [], datasets_truncated: false, unmapped_points: 0, pending_imports: 0 };
    },
    async upload() { throw new Error('Uploads are disabled in fixture mode.'); },
    async getUpload() { throw new Error('Uploads are disabled in fixture mode.'); },
  };
}

export function createExploreApi(options: {
  baseUrl: string;
  sessionStore: SessionStore;
  fetchImpl?: FetchLike;
  overviewNodes?: boolean;
}): ExploreApi {
  const baseUrl = options.baseUrl.replace(/\/+$/, '');
  const sessionStore = options.sessionStore;
  const request = createApiRequest({ baseUrl, sessionStore, fetchImpl: options.fetchImpl });
  const uploadRequest = createApiRequest({ baseUrl, sessionStore, fetchImpl: options.fetchImpl, timeoutMs: 120_000 });

  return {
    async getMap(bbox, zoom, rule, signal, filters, coverageScope = 'lifetime', layers) {
      const query = new URLSearchParams({ bbox: bbox.join(','), zoom: String(zoom), rule });
      appendActivityFilters(query, filters);
      if (coverageScope !== 'lifetime') query.set('coverage_scope', coverageScope);
      if (options.overviewNodes) query.set('overview_nodes', 'true');
      if (layers && !layers.missing) query.set('include_missing', 'false');
      if (layers && !layers.visited) query.set('include_visited', 'false');
      if (layers?.streets === false) query.set('include_streets', 'false');
      const map = await request<MapResponse>(`/api/map?${query}`, { signal });
      if (!map.limits.tracks?.truncated) return map;
      const tracks: TrackFeature[] = [];
      let cursor: string | null = null;
      let truncated = false;
      // shortcut: bound a single viewport to 2,000 candidates; use vector tiles for larger histories.
      const maxPages = options.overviewNodes ? (zoom < 12 ? 4 : 8) : 40;
      for (let page = 0; page < maxPages; page++) {
        if (cursor !== null) query.set('before', cursor);
        const result = await request<TrackPage>(`/api/map/tracks?${query}`, { signal });
        tracks.push(...result.tracks);
        truncated ||= result.truncated;
        cursor = result.next_cursor;
        if (cursor === null) break;
      }
      return { ...map, tracks, limits: { ...map.limits,
        tracks: { returned: tracks.length, limit: maxPages * map.limits.tracks.limit, truncated: truncated || cursor !== null } } };
    },
    getProgress(rule, signal, filters, coverageScope = 'lifetime') {
      const query = new URLSearchParams({ rule });
      appendActivityFilters(query, filters);
      if (coverageScope !== 'lifetime') query.set('coverage_scope', coverageScope);
      return request<ProgressResponse>(`/api/progress?${query}`, { signal });
    },
    upload(file, signal) {
      const form = new FormData();
      form.append('file', { uri: file.uri, name: file.name, type: file.mimeType ?? 'application/gpx+xml' } as unknown as Blob);
      return uploadRequest<UploadResponse>('/api/uploads', { method: 'POST', body: form, signal });
    },
    getUpload(id, signal) {
      return request<UploadStatusResponse>(`/api/uploads/${encodeURIComponent(id)}`, { signal });
    },
  };
}
