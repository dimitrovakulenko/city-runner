// Generated from backend/app/main.py OpenAPI. Do not edit by hand.

export type AccountResponse = {
  id: string;
};

export type ActivitySummary = {
  id: string;
  name: string;
  date: string;
  type: string;
  processed: boolean;
  unmapped_points: number;
  distance_m?: number | null;
  duration_s?: number | null;
  pace_s_per_km?: number | null;
};

export type ActivityPage = {
  items: Array<ActivitySummary>;
  page: number;
  page_size: number;
  total: number;
};

export type ActivityDetail = {
  id: string;
  name: string;
  date: string;
  type: string;
  processed: boolean;
  unmapped_points: number;
  distance_m?: number | null;
  duration_s?: number | null;
  pace_s_per_km?: number | null;
  tracks: Array<Array<[number, number]>>;
  timestamps: Array<Array<string | null>>;
  bounds: [[number, number], [number, number]] | null;
};

export type ChallengeRequest = {
  provider: "google" | "apple";
};

export type ChallengeResponse = {
  id: string;
  nonce: string;
  expires_at: string;
};

export type ExchangeRequest = {
  challenge_id: string;
  id_token: string;
};

export type ExchangeResponse = {
  token: string;
  expires_at: string;
  account: AccountResponse;
};

export type MeResponse = {
  id: string;
};

export type MapResponse = {
  bbox: [number, number, number, number];
  zoom: number;
  geography_state: "supported" | "geography_pending";
  pending_imports: number;
  dataset_truncated: boolean;
  datasets: Array<DatasetStatus>;
  cities: Array<CityScope>;
  tracks: Array<TrackFeature>;
  streets: Array<StreetFeature>;
  missing_nodes: Array<MissingNode>;
  visited_nodes?: Array<MissingNode>;
  activity_locations?: Array<ActivityLocation>;
  node_state: "ready" | "pending" | "not-requested" | "geography_pending";
  limits: MapLimits;
  filters?: ActivityFilters;
  coverage_scope?: "lifetime" | "filtered";
};

export type TrackPage = {
  tracks: Array<TrackFeature>;
  next_cursor: string | null;
  truncated: boolean;
};

export type ProgressResponse = {
  state: "ready" | "pending" | "failed" | "not-matched" | "unsupported-geography";
  rule: "normal" | "strict";
  datasets: Array<ProgressDataset>;
  datasets_truncated: boolean;
  unmapped_points: number;
  pending_imports: number;
  filters?: ActivityFilters;
  coverage_scope?: "lifetime" | "filtered";
};

export type DatasetPage = {
  rule: "normal" | "strict";
  items: Array<DatasetItem>;
  page: number;
  page_size: number;
  total: number;
};

export type DatasetItem = {
  dataset_id: string;
  region: string;
  state: "ready" | "pending" | "failed" | "not-matched";
  progress_revision: string | null;
  visited_node_count: number | null;
  unsupported_sample_count: number | null;
  pending_sources: number | null;
  failed_sources: number | null;
  eligible_streets: number | null;
  completed_streets: number | null;
  manual_completed_streets: number;
  effective_completed_streets: number | null;
  eligible_nodes: number | null;
  bounds: [number, number, number, number];
};

export type UploadResponse = {
  id: string;
  status: "queued" | "processing" | "succeeded" | "failed" | "cancelled";
  job_id: string;
  duplicate: boolean;
};

export type UploadStatusResponse = {
  id: string;
  status: "queued" | "processing" | "succeeded" | "failed" | "cancelled";
  activity_id: string | null;
  job_id: string | null;
  error: string | null;
};

export type CityPage = {
  dataset_id: string;
  dataset_state: "active" | "importing" | "retired";
  rule: "normal" | "strict";
  coverage: DatasetCoverage;
  items: Array<CityItem>;
  page: number;
  page_size: number;
  total: number;
};

export type VisitedCityPage = {
  items: Array<VisitedCityItem>;
  page: number;
  page_size: number;
  total: number;
};

export type StreetPage = {
  dataset_id: string;
  city_id: string;
  dataset_state: "active" | "importing" | "retired";
  rule: "normal" | "strict";
  coverage: DatasetCoverage;
  filter: "all" | "incomplete" | "missing" | "partial" | "completed" | "nearly-complete";
  filter_applied: boolean;
  sort: "name" | "status" | "completion-desc" | "completion-asc" | "remaining-asc";
  sort_applied: boolean;
  items: Array<StreetItem>;
  page: number;
  page_size: number;
  total: number;
};

export type StreetHighlightPage = {
  items: Array<StreetHighlight>;
  total: number;
  truncated: boolean;
};

export type StreetDetail = {
  id: string;
  dataset_id: string;
  city_id: string;
  name: string;
  dataset_state: "active" | "importing" | "retired";
  rule: "normal" | "strict";
  coverage: DatasetCoverage;
  visited_nodes: number | null;
  eligible_nodes: number | null;
  threshold: number | null;
  state: "complete" | "partial" | "missing" | null;
  manual_completed: boolean;
  manual_reason: string | null;
  effective_state: "complete" | "partial" | "missing" | null;
  remaining_nodes: Array<RemainingNode> | null;
  remaining_nodes_page: PageInfo;
};

export type ContributionPage = {
  dataset_id: string;
  street_id: string;
  dataset_state: "active" | "importing" | "retired";
  coverage: DatasetCoverage;
  activities_available: boolean;
  activities: Array<ContributingActivity>;
  page: number;
  page_size: number;
  total: number | null;
};

export type ManualCompletionBody = {
  reason: string;
};

export type ImportBatchCreate = {
  request_id: string;
  files: Array<ImportBatchFile>;
};

export type ImportBatchResponse = {
  id: string;
  state: "open" | "stopped";
  created_at: string;
  items: Array<ImportBatchItemResponse>;
  counts: ImportBatchCounts;
  history_id?: string | null;
};

export type ImportBatchPage = {
  items: Array<ImportBatchResponse>;
  page: number;
  page_size: number;
  total: number;
};

export type ImportHistoryFile = {
  name: string;
  format: "gpx" | "fit";
  size: number;
  sha256: string;
};

export type ImportHistoryCreate = {
  request_id: string;
  label: string;
  files: Array<ImportHistoryFile>;
};

export type ImportHistoryState = {
  id: string;
  label: string;
  state: "open" | "stopped";
  created_at: string;
  file_count: number;
  batch_ids: Array<string>;
  counts: ImportBatchCounts;
  duplicate_count: number;
};

export type ImportHistoryPage = {
  items: Array<ImportHistoryState>;
  page: number;
  page_size: number;
  total: number;
};

export type RoutePreviewRequest = {
  waypoints: Array<[number, number]>;
  client_revision: number;
};

export type RoutePreviewResponse = {
  client_revision: number;
  geometry: RouteGeometry;
  distance_m: number;
  duration_s: number;
  provider: string;
  attribution: RouteAttribution;
};

export type RouteCreateRequest = {
  waypoints: Array<[number, number]>;
  name: string;
};

export type RouteUpdateRequest = {
  waypoints: Array<[number, number]>;
  name: string;
  expected_revision: number;
};

export type RouteDetail = {
  id: string;
  name: string;
  revision: number;
  distance_m: number;
  created_at: string;
  updated_at: string;
  waypoints: Array<[number, number]>;
  geometry: RouteGeometry;
  duration_s: number;
  provider: string;
  attribution: RouteAttribution;
};

export type RouteSummary = {
  id: string;
  name: string;
  revision: number;
  distance_m: number;
  created_at: string;
  updated_at: string;
};

export type RoutePage = {
  items: Array<RouteSummary>;
  total: number;
  limit: number;
  offset: number;
};

export type RouteSuggestions = {
  start_offset_m: number;
  items: Array<RouteSuggestion>;
};

export type RouteGeometry = {
  type: "LineString";
  coordinates: Array<[number, number]>;
};

export type RouteAttribution = {
  text: string;
  url: string;
  fix_map_url: string;
  waypoints_notice: string;
};

export type ActivityImpactPage = {
  activity_id: string;
  dataset_id: string;
  dataset_state: "active" | "importing" | "retired";
  rule: "normal" | "strict";
  coverage: DatasetCoverage;
  history_status: "ready" | "unknown-dates" | "history-limit" | "missing-provenance";
  supported_nodes: number | null;
  new_nodes: number | null;
  streets_advanced: number | null;
  streets_completed: number | null;
  streets: Array<ActivityImpactStreet>;
  page: number;
  page_size: number;
  total: number | null;
};

export type ActivityImpactStreet = {
  street_id: string;
  city_id: string;
  dataset_id: string;
  name: string;
  city_name: string;
  eligible_nodes: number;
  supported_nodes: number;
  new_nodes: number | null;
  before_nodes: number | null;
  after_nodes: number | null;
  completed_by_activity: boolean | null;
  current_nodes: number | null;
  bounds: Array<number>;
};

export type ActivityFilters = {
  date_from?: string | null;
  date_to?: string | null;
  activity_type?: string | null;
  source?: "all" | "gpx" | "fit" | "unknown";
};

export type ActivityFilterOptions = {
  activity_types: Array<string>;
  types_truncated: boolean;
};

export type AccountDeletionRequest = {
  confirmation: "DELETE";
};

export type AccountDeletionResponse = {
  id: string;
  status: "cleanup-pending" | "complete";
};

export type SyncStatusResponse = {
  change_token: string;
  activity_count: number;
  oldest_activity_date: string | null;
  last_import_at: string | null;
  files: SyncFiles;
  coverage: SyncCoverage;
  batches: SyncBatches;
  providers: Array<SyncProviderCapability>;
};

export type SyncFailurePage = {
  items: Array<SyncFailure>;
  page: number;
  page_size: number;
  total: number;
  change_token: string;
};

export type ActivitySourceResponse = {
  id: string;
  source_kind: "gpx" | "fit";
  created_at: string;
};

export type ActivitySourcePage = {
  activity_id: string;
  items: Array<ActivitySourceResponse>;
  page: number;
  page_size: number;
  total: number;
};

export type CoveragePreparationCity = {
  osm_relation_id: string;
  name: string;
  state: "queued" | "fetching" | "importing" | "ready" | "failed";
  error: string | null;
};

export type CoveragePreparationCountry = {
  country_code: string;
  state: "queued" | "fetching" | "failed";
  error: string | null;
};

export type CoveragePreparationResponse = {
  enabled: boolean;
  state: "ready" | "pending" | "failed" | "unsupported";
  pending_sources: number;
  failed_sources: number;
  unsupported_sources: number;
  cities: Array<CoveragePreparationCity>;
  cities_truncated: boolean;
  countries?: Array<CoveragePreparationCountry>;
  provider_limit_reached?: boolean;
};

export type AnalyticsBoard = {
  id: string;
  title: string;
};

export type AnalyticsStatus = {
  state: "disabled" | "pending" | "refreshing" | "ready" | "failed" | "unavailable";
  dataset_id?: string | null;
  default_dashboard_id?: string | null;
  boards?: Array<AnalyticsBoard>;
};

export type AnalyticsPreferences = {
  dataset_id?: string | null;
  default_dashboard_id?: string | null;
};

export type AnalyticsHandoffRequest = {
  destination?: "default" | "sql" | "boards" | "dashboard";
  dashboard_id?: string | null;
};

export type AnalyticsHandoff = {
  action: string;
  ticket: string;
  expires_in?: number;
};

export type AnalyticsTemplateRequest = {
  template: "activity" | "exploration" | "next-streets" | "blank";
};

export type ActivityLocation = {
  longitude: number;
  latitude: number;
  activity_count: number;
};

export type CityItem = {
  id: string;
  name: string;
  admin_level: string;
  bounds: [number, number, number, number];
  visited_nodes: number | null;
  eligible_nodes: number | null;
  completed_streets: number | null;
  manual_completed_streets: number;
  effective_completed_streets: number | null;
  eligible_streets: number | null;
};

export type CityScope = {
  id: string;
  dataset_id: string;
  name: string;
  bounds: [number, number, number, number];
};

export type ContributingActivity = {
  id: string;
  name: string;
  date: string;
  type: string;
  supported_nodes: number;
};

export type DatasetCoverage = {
  status: "ready" | "pending" | "failed";
  progress_revision: string;
  pending_sources: number;
  failed_sources: number;
  pending_imports: number;
  visited_node_count: number | null;
  unsupported_sample_count: number | null;
};

export type DatasetStatus = {
  id: string;
  region: string;
  state: "ready" | "pending" | "failed" | "not-matched";
  progress_revision: string | null;
  visited_node_count: number | null;
  unsupported_sample_count: number | null;
  pending_sources: number | null;
  failed_sources: number | null;
};

export type ImportBatchCounts = {
  awaiting_upload: number;
  queued: number;
  processing: number;
  succeeded: number;
  failed: number;
  deleted: number;
};

export type ImportBatchFile = {
  name: string;
  format: "gpx" | "fit";
};

export type ImportBatchItemResponse = {
  id: string;
  name: string;
  format: "gpx" | "fit";
  status: "awaiting_upload" | "queued" | "processing" | "succeeded" | "failed" | "deleted";
  source_id: string | null;
  activity_id: string | null;
  duplicate: boolean;
  error: string | null;
  expected_sha256?: string | null;
  expected_size?: number | null;
};

export type LayerLimit = {
  returned: number;
  limit: number;
  truncated: boolean;
};

export type MapLimits = {
  tracks: LayerLimit;
  streets: LayerLimit;
  missing_nodes: LayerLimit;
  cities: LayerLimit;
  points: LayerLimit;
  geometry_bytes: LayerLimit;
  visited_nodes?: LayerLimit;
  activity_locations?: LayerLimit;
};

export type MissingNode = {
  node_id: string;
  dataset_id: string;
  longitude: number;
  latitude: number;
};

export type PageInfo = {
  page: number;
  page_size: number;
  total: number | null;
};

export type ProgressDataset = {
  dataset_id: string;
  region: string;
  state: "ready" | "pending" | "failed" | "not-matched";
  progress_revision: string | null;
  visited_node_count: number | null;
  unsupported_sample_count: number | null;
  pending_sources: number | null;
  failed_sources: number | null;
  eligible_streets: number | null;
  completed_streets: number | null;
  manual_completed_streets: number;
  effective_completed_streets: number | null;
  eligible_nodes: number | null;
};

export type RemainingNode = {
  id: string;
  longitude: number;
  latitude: number;
};

export type RouteSuggestion = {
  target_m: number;
  distance_m: number;
  new_nodes: number;
  geometry: RouteGeometry;
};

export type StreetFeature = {
  street_id: string;
  way_id: string;
  dataset_id: string;
  city_id: string;
  name: string;
  geometry: Record<string, unknown>;
  visited_nodes: number | null;
  eligible_nodes: number | null;
  completed: boolean | null;
  manual_completed: boolean;
  manual_reason: string | null;
  effective_completed: boolean | null;
};

export type StreetHighlight = {
  street_id: string;
  way_id: string;
  state: "complete" | "partial" | "missing";
  geometry: Record<string, unknown>;
};

export type StreetItem = {
  id: string;
  dataset_id: string;
  city_id: string;
  name: string;
  visited_nodes: number | null;
  eligible_nodes: number | null;
  threshold: number | null;
  state: "complete" | "partial" | "missing" | null;
  manual_completed: boolean;
  manual_reason: string | null;
  effective_state: "complete" | "partial" | "missing" | null;
};

export type SyncBatches = {
  waiting: number;
  accepted: number;
  duplicates: number;
  deleted: number;
  stopped: number;
};

export type SyncCoverage = {
  ready: number;
  pending: number;
  failed: number;
  unavailable: number;
};

export type SyncFailure = {
  source_id: string;
  file_kind: "gpx" | "fit";
  activity_id: string | null;
  stage: "import" | "coverage";
  error: string | null;
  retry_action: "retry-import" | "retry-coverage";
};

export type SyncFileCounts = {
  queued: number;
  processing: number;
  imported: number;
  failed: number;
  unavailable: number;
};

export type SyncFiles = {
  gpx: SyncFileCounts;
  fit: SyncFileCounts;
};

export type SyncProviderCapability = {
  provider: "garmin" | "strava";
  available: false;
  reason: string;
};

export type TrackFeature = {
  activity_id: string;
  name: string;
  date: string;
  geometry: Record<string, unknown>;
};

export type VisitedCityItem = {
  id: string;
  dataset_id: string;
  name: string;
  bounds: [number, number, number, number];
  coverage_state: "ready" | "pending" | "failed";
  visited_nodes: number | null;
  eligible_nodes: number | null;
  completed_streets: number | null;
  eligible_streets: number | null;
};
