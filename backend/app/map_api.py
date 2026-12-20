"""Bounded owner-only activity and active-geography viewport APIs."""

from __future__ import annotations

import json
import math
from collections.abc import Callable
from contextlib import contextmanager
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Path, Query
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.engine import Engine

from backend.app.activity_filters import ActivityFilters, SourceFilter, activity_predicate, canonical_filters

MAX_BBOX_WIDTH = 45.0
MAX_BBOX_HEIGHT = 45.0
MAX_BBOX_AREA = 500.0
MAX_CITIES = 100
MAX_DATASETS = 20
MAX_TRACKS = 50
MAX_TRACK_SOURCE_POINTS = 20000
MAX_STREETS = 200
MAX_STREET_SOURCE_POINTS = 20000
MAX_NODES = 1000
MAX_FEATURE_POINTS = 500
MAX_RESPONSE_POINTS = 20000
MAX_GEOMETRY_BYTES = 1_000_000
NODE_ZOOM = 16
NODE_OVERVIEW_ZOOM = 12
MAX_OVERVIEW_NODES = 5000
WORLD_OVERVIEW_ZOOM = 9
MAX_OVERVIEW_ACTIVITIES = 20000
MAX_OVERVIEW_LOCATIONS = 2000
STATEMENT_TIMEOUT_MS = 1500


def _public_region(dataset_alias: str) -> str:
    return f"""CASE WHEN {dataset_alias}.region LIKE 'auto:%' THEN COALESCE(
        (SELECT city.name||', '||substring({dataset_alias}.region FROM 6 FOR 2)
         FROM cities city WHERE city.dataset_id={dataset_alias}.id ORDER BY city.id LIMIT 1),
        {dataset_alias}.region) ELSE {dataset_alias}.region END"""


class LayerLimit(BaseModel):
    returned: int
    limit: int
    truncated: bool


class DatasetStatus(BaseModel):
    id: str
    region: str
    state: Literal["ready", "pending", "failed", "not-matched"]
    progress_revision: str | None
    visited_node_count: int | None
    unsupported_sample_count: int | None
    pending_sources: int | None
    failed_sources: int | None


class CityScope(BaseModel):
    id: str
    dataset_id: str
    name: str
    bounds: tuple[float, float, float, float]


class TrackFeature(BaseModel):
    activity_id: str
    name: str
    date: str
    geometry: dict[str, Any]


class TrackPage(BaseModel):
    tracks: list[TrackFeature]
    next_cursor: str | None
    truncated: bool


class StreetFeature(BaseModel):
    street_id: str
    way_id: str
    dataset_id: str
    city_id: str
    name: str
    geometry: dict[str, Any]
    visited_nodes: int | None
    eligible_nodes: int | None
    completed: bool | None
    manual_completed: bool
    manual_reason: str | None
    effective_completed: bool | None


class MissingNode(BaseModel):
    node_id: str
    dataset_id: str
    longitude: float
    latitude: float


class ActivityLocation(BaseModel):
    longitude: float
    latitude: float
    activity_count: int


class MapLimits(BaseModel):
    tracks: LayerLimit
    streets: LayerLimit
    missing_nodes: LayerLimit
    cities: LayerLimit
    points: LayerLimit
    geometry_bytes: LayerLimit
    visited_nodes: LayerLimit = LayerLimit(returned=0, limit=0, truncated=False)
    activity_locations: LayerLimit = LayerLimit(returned=0, limit=0, truncated=False)


class MapResponse(BaseModel):
    bbox: tuple[float, float, float, float]
    zoom: float
    geography_state: Literal["supported", "geography_pending"]
    pending_imports: int
    dataset_truncated: bool
    datasets: list[DatasetStatus]
    cities: list[CityScope]
    tracks: list[TrackFeature]
    streets: list[StreetFeature]
    missing_nodes: list[MissingNode]
    visited_nodes: list[MissingNode] = Field(default_factory=list)
    activity_locations: list[ActivityLocation] = Field(default_factory=list)
    node_state: Literal["ready", "pending", "not-requested", "geography_pending"]
    limits: MapLimits
    filters: ActivityFilters = ActivityFilters()
    coverage_scope: Literal["lifetime", "filtered"] = "lifetime"


class ProgressDataset(BaseModel):
    dataset_id: str
    region: str
    state: Literal["ready", "pending", "failed", "not-matched"]
    progress_revision: str | None
    visited_node_count: int | None
    unsupported_sample_count: int | None
    pending_sources: int | None
    failed_sources: int | None
    eligible_streets: int | None
    completed_streets: int | None
    manual_completed_streets: int
    effective_completed_streets: int | None
    eligible_nodes: int | None


class DatasetItem(ProgressDataset):
    bounds: tuple[float, float, float, float]


class DatasetPage(BaseModel):
    rule: Literal["normal", "strict"]
    items: list[DatasetItem]
    page: int
    page_size: int
    total: int


class ProgressResponse(BaseModel):
    state: Literal["ready", "pending", "failed", "not-matched", "unsupported-geography"]
    rule: Literal["normal", "strict"]
    datasets: list[ProgressDataset]
    datasets_truncated: bool
    unmapped_points: int
    pending_imports: int
    filters: ActivityFilters = ActivityFilters()
    coverage_scope: Literal["lifetime", "filtered"] = "lifetime"


class BBox(BaseModel):
    west: float
    south: float
    east: float
    north: float

    @classmethod
    def parse(cls, value: str, *, wide_overview: bool = False) -> "BBox":
        try:
            parts = [float(part.strip()) for part in value.split(",")]
        except ValueError as error:
            raise ValueError("bbox must be west,south,east,north") from error
        if len(parts) != 4 or not all(math.isfinite(part) for part in parts):
            raise ValueError("bbox must contain four finite numbers")
        west, south, east, north = parts
        if not (-180 <= west <= 180 and -180 <= east <= 180):
            raise ValueError("bbox longitude must be within [-180,180]")
        if not (-90 <= south <= 90 and -90 <= north <= 90):
            raise ValueError("bbox latitude must be within [-90,90]")
        if west >= east:
            raise ValueError("bbox must not wrap the antimeridian and west must be less than east")
        if south >= north:
            raise ValueError("bbox south must be less than north")
        if not wide_overview and (east - west > MAX_BBOX_WIDTH or north - south > MAX_BBOX_HEIGHT):
            raise ValueError("bbox exceeds the maximum viewport size")
        if not wide_overview and (east - west) * (north - south) > MAX_BBOX_AREA:
            raise ValueError("bbox exceeds the maximum viewport area")
        return cls(west=west, south=south, east=east, north=north)

    @property
    def values(self) -> tuple[float, float, float, float]:
        return self.west, self.south, self.east, self.north


def create_map_router(engine: Engine, current_user: Callable[..., str]) -> APIRouter:
    router = APIRouter()

    @router.get("/api/map/tracks", response_model=TrackPage)
    def track_page(
        bbox: str = Query(min_length=7, max_length=100),
        zoom: float = Query(ge=0, le=24),
        before: int | None = Query(None, ge=-9_223_372_036_854_775_808, le=9_223_372_036_854_775_807),
        date_from: str | None = Query(None, max_length=10),
        date_to: str | None = Query(None, max_length=10),
        activity_type: str | None = Query(None, max_length=200),
        source: SourceFilter = Query("all"),
        account_id: str = Depends(current_user),
    ):
        try:
            bounds = BBox.parse(bbox)
        except ValueError as error:
            raise HTTPException(status_code=422, detail=str(error)) from error
        if not math.isfinite(zoom):
            raise HTTPException(status_code=422, detail="zoom must be finite")
        filters = canonical_filters(date_from, date_to, activity_type, source)
        with _query_connection(engine) as db:
            with db.begin():
                db.execute(text(f"SET LOCAL statement_timeout = '{STATEMENT_TIMEOUT_MS}ms'"))
                rows = _track_rows(db, bounds, zoom, account_id, filters, before)
        next_cursor = str(rows[MAX_TRACKS - 1]["id"]) if len(rows) > MAX_TRACKS else None
        tracks, _, _, dropped = _append_geometry_features(
            [row for row in rows[:MAX_TRACKS] if row["empty"] is not True], "geometry_json",
            MAX_TRACKS * MAX_FEATURE_POINTS, MAX_GEOMETRY_BYTES, initial_points=0, initial_bytes=0,
            make=_track_feature,
        )
        return TrackPage(tracks=tracks, next_cursor=next_cursor, truncated=dropped)

    @router.get("/api/datasets", response_model=DatasetPage)
    def datasets(rule: Literal["normal", "strict"] = Query("normal"),
                 page: int = Query(1, ge=1, le=1_000_000),
                 page_size: int = Query(20, ge=1, le=20),
                 q: str | None = Query(None, max_length=200),
                 account_id: str = Depends(current_user)):
        with _query_connection(engine) as db:
            with db.begin():
                db.execute(text(f"SET LOCAL statement_timeout = '{STATEMENT_TIMEOUT_MS}ms'"))
                params = {"q": q or "", "limit": page_size, "offset": (page - 1) * page_size}
                region_sql = _public_region("dataset")
                matching = f"""WITH datasets AS (SELECT dataset.id,{region_sql} AS region
                    FROM map_datasets dataset WHERE dataset.status='active'
                      AND dataset.coverage_mode='complete')"""
                where = "(:q='' OR strpos(lower(region),lower(:q))>0)"
                total = int(db.execute(text(f"{matching} SELECT count(*) FROM datasets WHERE {where}"), params).scalar_one())
                rows = db.execute(text(f"""{matching} SELECT id,region FROM datasets WHERE {where}
                    ORDER BY substring(region FROM ', ([A-Z]{{2}})$') NULLS LAST,lower(region),id LIMIT :limit OFFSET :offset"""), params).mappings().all()
                items = [_dataset_catalog_item(db, account_id, row, rule) for row in rows]
        return DatasetPage(rule=rule, items=items, page=page, page_size=page_size, total=total)

    @router.get("/api/datasets/{dataset_id}", response_model=DatasetItem)
    def dataset_detail(dataset_id: int = Path(ge=1, le=9_223_372_036_854_775_807),
                       rule: Literal["normal", "strict"] = Query("normal"),
                       account_id: str = Depends(current_user)):
        with _query_connection(engine) as db:
            with db.begin():
                db.execute(text(f"SET LOCAL statement_timeout = '{STATEMENT_TIMEOUT_MS}ms'"))
                row = db.execute(text(f"""SELECT dataset.id,{_public_region('dataset')} AS region
                    FROM map_datasets dataset WHERE dataset.id=:id
                      AND dataset.status='active' AND dataset.coverage_mode='complete'"""),
                    {"id": dataset_id}).mappings().first()
                if row is None:
                    raise HTTPException(status_code=404, detail="Dataset not found.")
                item = _dataset_catalog_item(db, account_id, row, rule)
        return item

    @router.get("/api/map", response_model=MapResponse)
    def map_view(
        bbox: str = Query(min_length=7, max_length=100),
        zoom: float = Query(ge=0, le=24),
        rule: Literal["normal", "strict"] = Query("normal"),
        date_from: str | None = Query(None, max_length=10),
        date_to: str | None = Query(None, max_length=10),
        activity_type: str | None = Query(None, max_length=200),
        source: SourceFilter = Query("all"),
        coverage_scope: Literal["lifetime", "filtered"] = Query("lifetime"),
        overview_nodes: bool = Query(False),
        include_missing: bool = Query(True),
        include_visited: bool = Query(True),
        include_streets: bool = Query(True),
        account_id: str = Depends(current_user),
    ):
        if not math.isfinite(zoom):
            raise HTTPException(status_code=422, detail="zoom must be finite")
        wide_overview = overview_nodes and zoom < WORLD_OVERVIEW_ZOOM
        try:
            bounds = BBox.parse(bbox, wide_overview=wide_overview)
        except ValueError as error:
            raise HTTPException(status_code=422, detail=str(error)) from error
        filters = canonical_filters(date_from, date_to, activity_type, source)
        if wide_overview:
            with _query_connection(engine) as db:
                with db.begin():
                    db.execute(text(f"SET LOCAL statement_timeout = '{STATEMENT_TIMEOUT_MS}ms'"))
                    return _world_overview(db, bounds, zoom, account_id, filters, coverage_scope)
        params = _bbox_params(bounds)
        tolerance = min(0.01, max(0.000002, 0.0003 * (2 ** (12 - zoom))))
        overview = overview_nodes and NODE_OVERVIEW_ZOOM <= zoom < NODE_ZOOM
        node_limit = (MAX_OVERVIEW_NODES if overview else MAX_NODES) if include_missing else 0
        visited_limit = (MAX_OVERVIEW_NODES if overview else 5000 if overview_nodes else 0) if include_visited else 0
        extra_nodes = max(0, node_limit - MAX_NODES) + visited_limit
        point_limit = MAX_RESPONSE_POINTS + extra_nodes
        geometry_limit = MAX_GEOMETRY_BYTES + extra_nodes * 64
        with _query_connection(engine) as db:
            with db.begin():
                db.execute(text(f"SET LOCAL statement_timeout = '{STATEMENT_TIMEOUT_MS}ms'"))
                city_rows = db.execute(text(_CITY_QUERY), {**params, "limit": MAX_CITIES + 1}).mappings().all()
                pending_imports = _pending_import_count(db, account_id)
                city_truncated = len(city_rows) > MAX_CITIES
                city_rows = city_rows[:MAX_CITIES]
                dataset_ids = list(dict.fromkeys(row["dataset_id"] for row in city_rows))
                dataset_truncated = len(dataset_ids) > MAX_DATASETS
                dataset_ids = dataset_ids[:MAX_DATASETS]
                city_rows = [row for row in city_rows if row["dataset_id"] in dataset_ids]
                dataset_statuses = [
                    _selected_dataset_status(db, account_id, dataset_id, filters, coverage_scope,
                        _get_account_coverage(db, account_id, dataset_id),
                        next(row["region"] for row in city_rows if row["dataset_id"] == dataset_id))
                    for dataset_id in dataset_ids
                ]
                readiness = {int(item.id): item.state for item in dataset_statuses}
                cities = [CityScope(id=str(r["city_id"]), dataset_id=str(r["dataset_id"]), name=r["name"],
                                    bounds=(r["west"], r["south"], r["east"], r["north"]))
                          for r in city_rows]

                raw_tracks = _track_rows(db, bounds, zoom, account_id, filters, None)
                track_truncated = len(raw_tracks) > MAX_TRACKS
                raw_tracks = raw_tracks[:MAX_TRACKS]
                tracks, used_points, used_bytes, track_dropped = _append_geometry_features(
                    raw_tracks, "geometry_json", MAX_RESPONSE_POINTS, MAX_GEOMETRY_BYTES,
                    initial_points=0, initial_bytes=0,
                    make=_track_feature,
                )
                track_truncated = track_truncated or track_dropped or any(
                    r["point_count"] is None or r["point_count"] > MAX_FEATURE_POINTS for r in raw_tracks)

                raw_streets = []
                street_truncated = False
                missing_nodes = []
                visited_nodes = []
                missing_truncated = False
                visited_truncated = False
                node_state = "not-requested"
                if dataset_ids and include_streets and (not overview_nodes or zoom >= NODE_OVERVIEW_ZOOM):
                    raw_streets = db.execute(text(_STREET_QUERY), {
                        **params, "dataset_ids": dataset_ids, "account_id": account_id,
                        "limit": MAX_STREETS + 1,
                        "tolerance": tolerance, "max_points": MAX_FEATURE_POINTS,
                        "max_source_points": MAX_STREET_SOURCE_POINTS,
                    }).mappings().all()
                    street_truncated = len(raw_streets) > MAX_STREETS
                    raw_streets = raw_streets[:MAX_STREETS]
                visited_by_street = _street_visit_counts(db, account_id, raw_streets, filters,
                                                          filtered=coverage_scope == "filtered")
                street_rows = []
                for row in raw_streets:
                    enriched = dict(row)
                    enriched["visited_nodes"] = visited_by_street.get((row["dataset_id"], row["street_id"]), 0)
                    street_rows.append(enriched)
                streets, used_points, used_bytes, street_dropped = _append_geometry_features(
                    street_rows, "geometry_json", MAX_RESPONSE_POINTS, MAX_GEOMETRY_BYTES,
                    initial_points=used_points, initial_bytes=used_bytes,
                    make=lambda row, geometry: _street_feature(row, geometry,
                        readiness.get(int(row["dataset_id"])), rule, coverage_scope),
                )
                street_truncated = street_truncated or street_dropped or any(
                    r["point_count"] is None or r["point_count"] > MAX_FEATURE_POINTS for r in raw_streets)

                if (zoom >= NODE_ZOOM or overview) and dataset_ids and (node_limit or visited_limit):
                    ready_ids = [dataset_id for dataset_id in dataset_ids if readiness.get(int(dataset_id)) in {"ready", "not-matched"}]
                    pending_ids = len(ready_ids) != len(dataset_ids)
                    node_state = "pending" if pending_ids else "ready"
                    if ready_ids:
                        node_params: dict[str, Any] = {**params, "dataset_ids": ready_ids,
                            "account_id": account_id, "limit": node_limit + 1}
                        node_query = _MISSING_NODE_QUERY
                        if coverage_scope == "filtered":
                            node_query = node_query.replace("/* FILTERED_ACTIVITY_JOIN */",
                                _activity_source_join(filters, "src", node_params, account_id=account_id))
                            node_query = node_query.replace("/* FILTERED_SOURCE */",
                                _selected_source_sql(filters, "src", node_params))
                        else:
                            node_query = node_query.replace("/* FILTERED_ACTIVITY_JOIN */", "")
                            node_query = node_query.replace("/* FILTERED_SOURCE */", "")
                        if node_limit:
                            node_rows = db.execute(text(node_query.replace("/* NODE_MATCH */", "NOT EXISTS")), node_params).mappings().all()
                            missing_truncated = len(node_rows) > node_limit
                            for row in node_rows[:node_limit]:
                                coordinate_bytes = len(f"[{row['longitude']},{row['latitude']}],".encode("ascii"))
                                if used_points >= point_limit or used_bytes + coordinate_bytes > geometry_limit:
                                    missing_truncated = True
                                    continue
                                missing_nodes.append(MissingNode(node_id=str(row["node_id"]),
                                    dataset_id=str(row["dataset_id"]), longitude=row["longitude"],
                                    latitude=row["latitude"]))
                                used_points += 1
                                used_bytes += coordinate_bytes
                        if visited_limit:
                            node_rows = db.execute(text(node_query.replace("/* NODE_MATCH */", "EXISTS")),
                                                   {**node_params, "limit": visited_limit + 1}).mappings().all()
                            visited_truncated = len(node_rows) > visited_limit
                            for row in node_rows[:visited_limit]:
                                coordinate_bytes = len(f"[{row['longitude']},{row['latitude']}],".encode("ascii"))
                                if used_points >= point_limit or used_bytes + coordinate_bytes > geometry_limit:
                                    visited_truncated = True
                                    continue
                                visited_nodes.append(MissingNode(node_id=str(row["node_id"]), dataset_id=str(row["dataset_id"]),
                                    longitude=row["longitude"], latitude=row["latitude"]))
                                used_points += 1
                                used_bytes += coordinate_bytes
                elif not dataset_ids:
                    node_state = "geography_pending"

                if city_truncated:
                    city_rows = city_rows[:MAX_CITIES]
                datasets = dataset_statuses
        geography_state = "supported" if dataset_statuses else "geography_pending"
        return MapResponse(
            bbox=bounds.values, zoom=zoom, geography_state=geography_state,
            pending_imports=pending_imports,
            dataset_truncated=dataset_truncated, datasets=datasets, cities=cities,
            tracks=tracks, streets=streets, missing_nodes=missing_nodes, visited_nodes=visited_nodes, node_state=node_state,
            limits=MapLimits(
                tracks=LayerLimit(returned=len(tracks), limit=MAX_TRACKS, truncated=track_truncated),
                streets=LayerLimit(returned=len(streets), limit=MAX_STREETS, truncated=street_truncated),
                missing_nodes=LayerLimit(returned=len(missing_nodes), limit=node_limit, truncated=missing_truncated),
                visited_nodes=LayerLimit(returned=len(visited_nodes), limit=visited_limit, truncated=visited_truncated),
                cities=LayerLimit(returned=len(cities), limit=MAX_CITIES, truncated=city_truncated),
                points=LayerLimit(returned=used_points, limit=point_limit,
                                  truncated=track_truncated or street_truncated or missing_truncated or visited_truncated),
                geometry_bytes=LayerLimit(returned=used_bytes, limit=geometry_limit,
                                          truncated=track_truncated or street_truncated or missing_truncated or visited_truncated),
            ),
            filters=filters, coverage_scope=coverage_scope,
        )

    @router.get("/api/progress", response_model=ProgressResponse)
    def progress(rule: Literal["normal", "strict"] = Query("normal"),
                 date_from: str | None = Query(None, max_length=10),
                 date_to: str | None = Query(None, max_length=10),
                 activity_type: str | None = Query(None, max_length=200),
                 source: SourceFilter = Query("all"),
                 coverage_scope: Literal["lifetime", "filtered"] = Query("lifetime"),
                 account_id: str = Depends(current_user)):
        filters = canonical_filters(date_from, date_to, activity_type, source)
        with _query_connection(engine) as db:
            with db.begin():
                db.execute(text(f"SET LOCAL statement_timeout = '{STATEMENT_TIMEOUT_MS}ms'"))
                rows = db.execute(text(f"""SELECT dataset.id,{_public_region('dataset')} AS region
                    FROM map_datasets dataset WHERE dataset.status='active'
                      AND dataset.coverage_mode='complete'
                    ORDER BY region,dataset.id LIMIT :limit"""), {
                    "limit": MAX_DATASETS + 1,
                }).mappings().all()
                datasets_truncated = len(rows) > MAX_DATASETS
                rows = rows[:MAX_DATASETS]
                result = []
                for row in rows:
                    dataset_id = int(row["id"])
                    coverage = _get_account_coverage(db, account_id, dataset_id)
                    status = _selected_dataset_status(db, account_id, dataset_id, filters,
                                                      coverage_scope, coverage, row["region"])
                    ready = status.state in {"ready", "not-matched"}
                    counts = (_progress_counts(db, account_id, dataset_id, rule, filters,
                                               filtered=coverage_scope == "filtered") if ready else
                              {"manual_completed_streets": _manual_completed_count(db, account_id, dataset_id)})
                    result.append(ProgressDataset(
                        dataset_id=str(dataset_id), region=row["region"], state=status.state,
                        progress_revision=status.progress_revision,
                        visited_node_count=status.visited_node_count,
                        unsupported_sample_count=status.unsupported_sample_count,
                        pending_sources=status.pending_sources, failed_sources=status.failed_sources,
                        eligible_streets=counts["eligible_streets"] if ready else None,
                        completed_streets=counts["completed_streets"] if ready else None,
                        manual_completed_streets=counts["manual_completed_streets"],
                        effective_completed_streets=counts["effective_completed_streets"] if ready else None,
                        eligible_nodes=counts["eligible_nodes"] if ready else None,
                    ))
                unmapped_params: dict[str, Any] = {"account": account_id}
                selected = activity_predicate(filters, "a", unmapped_params, account_param="account")
                unmapped = db.execute(text(f"""
                    SELECT COALESCE(sum(a.unmapped_points),0) FROM activities a
                    WHERE a.user_id=:account AND {selected}
                """), unmapped_params).scalar_one()
                pending_imports = _pending_import_count(db, account_id)
        if not result:
            state = "unsupported-geography"
        elif any(item.state == "failed" for item in result):
            state = "failed"
        elif any(item.state == "pending" for item in result):
            state = "pending"
        elif all(item.state == "not-matched" for item in result):
            state = "not-matched"
        else:
            state = "ready"
        return ProgressResponse(state=state, rule=rule, datasets=result,
                                datasets_truncated=datasets_truncated, unmapped_points=int(unmapped or 0),
                                pending_imports=pending_imports, filters=filters, coverage_scope=coverage_scope)

    return router


def _dataset_catalog_item(db, account_id: str, row, rule: str) -> DatasetItem:
    dataset_id = int(row["id"])
    coverage = _get_account_coverage(db, account_id, dataset_id)
    status = _dataset_status(coverage, dataset_id, row["region"])
    ready = status.state in {"ready", "not-matched"}
    counts = (_progress_counts(db, account_id, dataset_id, rule) if ready else
              {"manual_completed_streets": _manual_completed_count(db, account_id, dataset_id)})
    bounds = db.execute(text("""SELECT ST_XMin(extent) AS west,ST_YMin(extent) AS south,
            ST_XMax(extent) AS east,ST_YMax(extent) AS north
        FROM (SELECT ST_Extent(boundary) AS extent FROM cities WHERE dataset_id=:dataset) region"""), {
        "dataset": dataset_id,
    }).mappings().one()
    return DatasetItem(
        dataset_id=str(dataset_id), region=row["region"], state=status.state,
        progress_revision=status.progress_revision,
        visited_node_count=status.visited_node_count, unsupported_sample_count=status.unsupported_sample_count,
        pending_sources=status.pending_sources, failed_sources=status.failed_sources,
        eligible_streets=counts.get("eligible_streets"), completed_streets=counts.get("completed_streets"),
        manual_completed_streets=counts["manual_completed_streets"],
        effective_completed_streets=counts.get("effective_completed_streets"),
        eligible_nodes=counts.get("eligible_nodes"),
        bounds=(bounds["west"], bounds["south"], bounds["east"], bounds["north"]),
    )


def _dataset_status(coverage: dict[str, Any], dataset_id: int, region: str) -> DatasetStatus:
    status = coverage.get("status", "pending")
    visited = int(coverage.get("visited_node_count") or 0)
    unsupported = int(coverage.get("unsupported_sample_count") or 0)
    if status == "ready" and visited == 0 and unsupported > 0:
        state = "not-matched"
    elif status in {"ready", "pending", "failed"}:
        state = status
    else:
        state = "pending"
    ready = state in {"ready", "not-matched"}
    return DatasetStatus(
        id=str(dataset_id), region=region, state=state,
        progress_revision=str(coverage["progress_revision"]) if coverage.get("progress_revision") is not None else None,
        visited_node_count=visited if ready else None,
        unsupported_sample_count=unsupported if ready else None,
        pending_sources=int(coverage.get("pending_sources") or 0),
        failed_sources=int(coverage.get("failed_sources") or 0),
    )


def _get_account_coverage(db, account_id: str, dataset_id: int) -> dict[str, Any]:
    from backend.app.coverage import get_account_coverage
    return get_account_coverage(db, account_id, dataset_id)


def _pending_import_count(db, account_id: str) -> int:
    return int(db.execute(text("""
        SELECT count(*) FROM activity_sources
        WHERE account_id=:account AND status IN ('queued','processing')
    """), {"account": account_id}).scalar_one())


def _selected_source_sql(filters: ActivityFilters, source_alias: str, params: dict[str, Any]) -> str:
    if filters.source == "unknown":
        return " AND FALSE"
    if filters.source in {"gpx", "fit"}:
        params["activity_source"] = filters.source
        return f" AND {source_alias}.source_kind=:activity_source"
    return ""


def _activity_source_join(filters: ActivityFilters, source_alias: str, params: dict[str, Any], *,
                          account_id: str) -> str:
    params["account_id"] = account_id
    selection = activity_predicate(filters, "selected_activity", params, include_source=False)
    return (f"JOIN activities selected_activity ON selected_activity.id={source_alias}.activity_id "
            f"AND selected_activity.user_id=:account_id AND {selection}")


def _selected_dataset_status(db, account_id: str, dataset_id: int, filters: ActivityFilters,
                             scope: str, coverage: dict[str, Any], region: str) -> DatasetStatus:
    status = _dataset_status(coverage, dataset_id, region)
    if scope != "filtered" or status.state not in {"ready", "not-matched"}:
        return status
    visited, unsupported = _filtered_dataset_counts(db, account_id, dataset_id, filters)
    if visited == 0 and unsupported > 0:
        selected_state = "not-matched"
    else:
        selected_state = "ready"
    return status.model_copy(update={"state": selected_state, "visited_node_count": visited,
                                    "unsupported_sample_count": unsupported})


def _filtered_dataset_counts(db, account_id: str, dataset_id: int, filters: ActivityFilters) -> tuple[int, int]:
    if filters.source == "unknown":
        return 0, 0
    params: dict[str, Any] = {"account_id": account_id, "dataset_id": dataset_id}
    join = _activity_source_join(filters, "src", params, account_id=account_id)
    source_filter = _selected_source_sql(filters, "src", params)
    row = db.execute(text(f"""
        WITH selected_runs AS (
          SELECT src.account_id,src.id AS source_id,src.activity_id,src.revision,r.source_revision,r.dataset_id,
                 r.unsupported_sample_count
          FROM activity_sources src
          JOIN coverage_source_runs r ON r.account_id=src.account_id AND r.source_id=src.id
            AND r.source_revision=src.revision AND r.dataset_id=:dataset_id AND r.status='succeeded'
          JOIN jobs j ON j.account_id=r.account_id AND j.id=r.job_id AND j.status='succeeded'
          AND NOT EXISTS (SELECT 1 FROM source_dataset_applicability applicability
            WHERE applicability.account_id=src.account_id AND applicability.source_id=src.id
              AND applicability.source_revision=src.revision AND applicability.dataset_id=r.dataset_id
              AND applicability.applicable=FALSE)
          {join}
          WHERE src.account_id=:account_id AND src.status='succeeded' {source_filter}
        )
        SELECT (SELECT count(DISTINCT c.node_id)::integer FROM selected_runs r
          JOIN source_node_contributions c ON c.account_id=r.account_id AND c.source_id=r.source_id
            AND c.source_revision=r.source_revision AND c.dataset_id=r.dataset_id) AS visited,
          COALESCE((SELECT sum(grouped.unsupported) FROM (
              SELECT activity_id,max(unsupported_sample_count) AS unsupported
              FROM selected_runs GROUP BY activity_id
          ) grouped),0)::integer AS unsupported
    """), params).mappings().one()
    return int(row["visited"] or 0), int(row["unsupported"] or 0)


def _street_visit_counts(db, account_id: str, rows, filters: ActivityFilters | None = None,
                         *, filtered: bool = False) -> dict[tuple[int, int], int]:
    dataset_ids = list({int(row["dataset_id"]) for row in rows})
    street_ids = list({int(row["street_id"]) for row in rows})
    if not dataset_ids or not street_ids:
        return {}
    params: dict[str, Any] = {"account_id": account_id, "dataset_ids": dataset_ids, "street_ids": street_ids}
    query = _STREET_VISIT_QUERY
    if filtered:
        query = query.replace("/* FILTERED_ACTIVITY_JOIN */", _activity_source_join(
            filters or ActivityFilters(), "src", params, account_id=account_id))
        query = query.replace("/* FILTERED_SOURCE */", _selected_source_sql(filters or ActivityFilters(), "src", params))
    else:
        query = query.replace("/* FILTERED_ACTIVITY_JOIN */", "").replace("/* FILTERED_SOURCE */", "")
    visits = db.execute(text(query), params).mappings().all()
    return {(row["dataset_id"], row["street_id"]): row["visited_nodes"] for row in visits}


def _street_feature(row, geometry, state, rule, coverage_scope="lifetime"):
    ready = state in {"ready", "not-matched"}
    visited = row["visited_nodes"] if ready else None
    eligible = row["eligible_nodes"] if ready else None
    threshold = (eligible if rule == "strict" or eligible < 10 else math.ceil(eligible * 0.9)) if ready else None
    gps_completed = bool(visited >= threshold) if ready else None
    manual_completed = bool(row["manual_completed"])
    return StreetFeature(
        street_id=str(row["street_id"]), dataset_id=str(row["dataset_id"]), city_id=str(row["city_id"]),
        way_id=str(row["way_id"]),
        name=row["name"], geometry=geometry, visited_nodes=visited, eligible_nodes=eligible,
        completed=gps_completed, manual_completed=manual_completed, manual_reason=row["manual_reason"],
        effective_completed=(gps_completed if coverage_scope == "filtered" else
                             (True if manual_completed else gps_completed)),
    )


def _append_geometry_features(rows, geometry_column, max_points, max_bytes, *,
                              initial_points, initial_bytes, make):
    result = []
    points, size = initial_points, initial_bytes
    dropped = False
    for row in rows:
        if row["point_count"] is None or row["point_count"] > MAX_FEATURE_POINTS or row[geometry_column] is None:
            dropped = True
            continue
        raw = row[geometry_column]
        geometry = json.loads(raw) if isinstance(raw, str) else raw
        feature_bytes = len(raw.encode("utf-8")) if isinstance(raw, str) else len(json.dumps(raw, separators=(",", ":")).encode())
        count = int(row["point_count"])
        if points + count > max_points or size + feature_bytes > max_bytes:
            dropped = True
            continue
        result.append(make(row, geometry))
        points += count
        size += feature_bytes
    return result, points, size, dropped


def _bbox_params(bounds: BBox) -> dict[str, float]:
    return {"west": bounds.west, "south": bounds.south, "east": bounds.east, "north": bounds.north}


def _track_rows(db, bounds: BBox, zoom: float, account_id: str, filters: ActivityFilters, before: int | None):
    params = {**_bbox_params(bounds), "account_id": account_id, "before": before,
        "limit": MAX_TRACKS + 1, "max_points": MAX_FEATURE_POINTS,
        "max_source_points": MAX_TRACK_SOURCE_POINTS,
        "tolerance": min(0.01, max(0.000002, 0.0001 * (2 ** (12 - zoom))))}
    predicate = activity_predicate(filters, "a", params)
    return db.execute(text(_TRACK_QUERY.replace("/* ACTIVITY_FILTER */", predicate)), params).mappings().all()


def _world_overview(db, bounds: BBox, zoom: float, account_id: str, filters: ActivityFilters, coverage_scope):
    """Return bounded groups of actual activity locations, without city/node queries or track pagination."""
    params = {**_bbox_params(bounds), "account_id": account_id,
              "candidate_limit": MAX_OVERVIEW_ACTIVITIES + 1,
              "activity_limit": MAX_OVERVIEW_ACTIVITIES, "location_limit": MAX_OVERVIEW_LOCATIONS + 1,
              "cell": 360.0 / (512 * (2 ** zoom)) * 32}
    predicate = activity_predicate(filters, "a", params)
    rows = db.execute(text(f"""
        WITH box AS (SELECT ST_MakeEnvelope(:west,:south,:east,:north,4326) AS geom),
        candidates AS MATERIALIZED (
          SELECT a.id,a.track_geometry FROM activities a CROSS JOIN box
          WHERE a.user_id=:account_id AND a.track_geometry IS NOT NULL
            AND a.track_geometry && box.geom AND ({predicate})
          ORDER BY id DESC LIMIT :candidate_limit
        ), first_parts AS MATERIALIZED (
          SELECT ST_GeometryN(track_geometry,1) AS geom
          FROM candidates ORDER BY id DESC LIMIT :activity_limit
        ), places AS MATERIALIZED (
          SELECT CASE WHEN GeometryType(geom)='POINT' THEN geom ELSE ST_StartPoint(geom) END AS point
          FROM first_parts
        ), visible AS (
          SELECT ST_X(point) AS lon,ST_Y(point) AS lat FROM places CROSS JOIN box
          WHERE NOT ST_IsEmpty(point) AND ST_Covers(box.geom,point)
        )
        SELECT avg(lon) AS longitude,avg(lat) AS latitude,count(*) AS activity_count,
          (SELECT count(*) FROM candidates) AS candidates
        FROM visible GROUP BY floor((lon+180)/:cell),floor((lat+90)/:cell)
        ORDER BY count(*) DESC,min(lon),min(lat) LIMIT :location_limit
    """), params).mappings().all()
    locations = [ActivityLocation(longitude=row["longitude"], latitude=row["latitude"],
                                  activity_count=row["activity_count"]) for row in rows[:MAX_OVERVIEW_LOCATIONS]]
    truncated = len(rows) > MAX_OVERVIEW_LOCATIONS or bool(rows and rows[0]["candidates"] > MAX_OVERVIEW_ACTIVITIES)
    empty = LayerLimit(returned=0, limit=0, truncated=False)
    location_limit = LayerLimit(returned=len(locations), limit=MAX_OVERVIEW_LOCATIONS, truncated=truncated)
    return MapResponse(bbox=bounds.values, zoom=zoom, geography_state="supported",
        pending_imports=_pending_import_count(db, account_id), dataset_truncated=False,
        datasets=[], cities=[], tracks=[], streets=[], missing_nodes=[], node_state="not-requested",
        activity_locations=locations, filters=filters, coverage_scope=coverage_scope,
        limits=MapLimits(tracks=empty, streets=empty, cities=empty, missing_nodes=empty,
            points=location_limit, geometry_bytes=empty, activity_locations=location_limit))


def _track_feature(row, geometry):
    return TrackFeature(activity_id=str(row["id"]), name=row["name"], date=row["date"] or "unknown", geometry=geometry)


@contextmanager
def _query_connection(engine):
    try:
        with engine.connect().execution_options(isolation_level="REPEATABLE READ") as db:
            yield db
    except DBAPIError as error:
        sqlstate = getattr(error.orig, "sqlstate", None) or getattr(error.orig, "pgcode", None)
        if sqlstate == "57014" or (sqlstate == "XX000" and "InterruptedException" in str(error.orig)):
            raise HTTPException(status_code=503,
                detail="Spatial query exceeded its work limit; retry with a smaller viewport.") from error
        raise


_CITY_QUERY = """
    WITH box AS (SELECT ST_MakeEnvelope(:west,:south,:east,:north,4326) AS geom)
    SELECT d.id AS dataset_id,""" + _public_region("d") + """ AS region,c.id AS city_id,substring(c.name,1,200) AS name,
           ST_XMin(Box2D(c.boundary)) AS west,ST_YMin(Box2D(c.boundary)) AS south,
           ST_XMax(Box2D(c.boundary)) AS east,ST_YMax(Box2D(c.boundary)) AS north
    FROM map_datasets d JOIN cities c ON c.dataset_id=d.id CROSS JOIN box
    WHERE d.status='active' AND d.coverage_mode='complete'
      AND c.boundary && box.geom AND ST_Intersects(c.boundary,box.geom)
    ORDER BY d.region,d.id,c.name,c.id LIMIT :limit
"""


_TRACK_QUERY = """
    WITH box AS (SELECT ST_MakeEnvelope(:west,:south,:east,:north,4326) AS geom),
    candidates AS MATERIALIZED (
      SELECT a.id,a.name,a.date,a.track_geometry,ST_NPoints(a.track_geometry) AS source_points
      FROM activities a CROSS JOIN box
      WHERE a.user_id=:account_id AND a.track_geometry IS NOT NULL
        AND a.track_geometry && box.geom
        AND (CAST(:before AS bigint) IS NULL OR a.id < CAST(:before AS bigint))
        AND (/* ACTIVITY_FILTER */)
      ORDER BY a.id DESC LIMIT :limit
    ),
    clipped AS (
      SELECT candidates.id,candidates.name,candidates.date,candidates.source_points,
        CASE WHEN candidates.source_points<=:max_source_points THEN
          ST_Simplify(ST_ClipByBox2D(candidates.track_geometry,box.geom::box2d),:tolerance,true)
        END AS geom
      FROM candidates CROSS JOIN box
    )
    SELECT id,name,date,ST_IsEmpty(geom) AS empty,COALESCE(ST_NPoints(geom),source_points) AS point_count,
      CASE WHEN source_points<=:max_source_points AND NOT ST_IsEmpty(geom) AND ST_NPoints(geom)<=:max_points
        THEN ST_AsGeoJSON(geom,6) END AS geometry_json
    FROM clipped ORDER BY id DESC
"""


_STREET_QUERY = """
    WITH box AS (SELECT ST_MakeEnvelope(:west,:south,:east,:north,4326) AS geom),
    city_parts AS MATERIALIZED (
      SELECT c.dataset_id,c.id AS city_id,ST_Intersection(c.boundary,box.geom) AS viewport_city_geom
      FROM cities c JOIN map_datasets d ON d.id=c.dataset_id CROSS JOIN box
      WHERE c.dataset_id=ANY(:dataset_ids) AND d.status='active' AND d.coverage_mode='complete'
        AND c.boundary && box.geom AND ST_Intersects(c.boundary,box.geom)
    ),
    candidates AS MATERIALIZED (
      SELECT s.id AS street_id,s.dataset_id,s.city_id,substring(s.display_name,1,200) AS name,
        s.eligible_node_count AS eligible_nodes,
        manual.reason AS manual_reason,(manual.reason IS NOT NULL) AS manual_completed,
        w.geometry AS source_geom,cp.viewport_city_geom,ST_NPoints(w.geometry) AS source_points,
        sw.osm_way_id
      FROM streets s JOIN street_ways sw ON sw.dataset_id=s.dataset_id AND sw.street_id=s.id
      JOIN osm_ways w ON w.dataset_id=sw.dataset_id AND w.osm_way_id=sw.osm_way_id
      JOIN city_parts cp ON cp.dataset_id=s.dataset_id AND cp.city_id=s.city_id
      LEFT JOIN manual_street_completions manual ON manual.account_id=:account_id
        AND manual.dataset_id=s.dataset_id AND manual.street_id=s.id
      CROSS JOIN box
      WHERE s.dataset_id=ANY(:dataset_ids) AND s.eligible_node_count>0
        AND w.geometry && box.geom
      ORDER BY s.dataset_id,s.city_id,s.id,sw.osm_way_id LIMIT :limit
    ), viewport_streets AS MATERIALIZED (
      SELECT candidates.*,
        CASE WHEN source_points<=:max_source_points THEN
          CASE WHEN ST_Intersects(source_geom,box.geom) THEN ST_Intersection(source_geom,box.geom) END
        END AS viewport_geom
      FROM candidates CROSS JOIN box
    ), clipped AS MATERIALIZED (
      SELECT viewport_streets.*,
        CASE WHEN viewport_geom IS NOT NULL AND ST_Intersects(viewport_geom,viewport_city_geom) THEN
          ST_Simplify(ST_Intersection(viewport_geom,viewport_city_geom),:tolerance)
        END AS geom
      FROM viewport_streets
    )
    SELECT street_id,dataset_id,city_id,name,eligible_nodes,osm_way_id AS way_id,
      manual_completed,manual_reason,
      COALESCE(ST_NPoints(geom),source_points) AS point_count,
      CASE WHEN source_points<=:max_source_points AND NOT ST_IsEmpty(geom) AND ST_NPoints(geom)<=:max_points
        THEN ST_AsGeoJSON(geom,6) END AS geometry_json
    FROM clipped ORDER BY dataset_id,city_id,street_id,osm_way_id
"""


_MISSING_NODE_QUERY = """
    WITH box AS (SELECT ST_MakeEnvelope(:west,:south,:east,:north,4326) AS geom),
    missing AS (
      SELECT sn.dataset_id,sn.osm_node_id,n.point::geometry AS geom
      FROM street_nodes sn JOIN osm_nodes n
        ON n.dataset_id=sn.dataset_id AND n.osm_node_id=sn.osm_node_id
      CROSS JOIN box
      WHERE sn.dataset_id=ANY(:dataset_ids) AND n.point && box.geom::geography
        AND ST_Covers(box.geom,n.point::geometry)
        AND /* NODE_MATCH */ (
          SELECT 1 FROM source_node_contributions c
          JOIN activity_sources src ON src.account_id=c.account_id AND src.id=c.source_id
            AND src.revision=c.source_revision AND src.status='succeeded' AND src.activity_id IS NOT NULL
          JOIN coverage_source_runs r ON r.account_id=c.account_id AND r.source_id=c.source_id
            AND r.source_revision=c.source_revision AND r.dataset_id=c.dataset_id AND r.status='succeeded'
          JOIN jobs j ON j.account_id=r.account_id AND j.id=r.job_id AND j.status='succeeded'
          /* FILTERED_ACTIVITY_JOIN */
          WHERE c.account_id=:account_id AND c.dataset_id=sn.dataset_id AND c.node_id=sn.osm_node_id
            AND NOT EXISTS (SELECT 1 FROM source_dataset_applicability applicability
              WHERE applicability.account_id=c.account_id AND applicability.source_id=c.source_id
                AND applicability.source_revision=c.source_revision AND applicability.dataset_id=c.dataset_id
                AND applicability.applicable=FALSE)
            /* FILTERED_SOURCE */
        )
      GROUP BY sn.dataset_id,sn.osm_node_id,n.point
      ORDER BY sn.dataset_id,sn.osm_node_id LIMIT :limit
    )
    SELECT dataset_id,osm_node_id AS node_id,ST_X(geom) AS longitude,ST_Y(geom) AS latitude
    FROM missing ORDER BY dataset_id,node_id
"""


def _progress_counts(db, account_id: str, dataset_id: int, rule: str,
                     filters: ActivityFilters | None = None, *, filtered: bool = False):
    threshold = "s.eligible_node_count" if rule == "strict" else "CASE WHEN s.eligible_node_count < 10 THEN s.eligible_node_count ELSE ceil(s.eligible_node_count*0.9)::integer END"
    params: dict[str, Any] = {"account": account_id, "dataset": dataset_id}
    join = ""
    source_filter = ""
    if filtered:
        chosen = filters or ActivityFilters()
        join = _activity_source_join(chosen, "src", params, account_id=account_id)
        source_filter = _selected_source_sql(chosen, "src", params)
    effective_manual = "" if filtered else " OR manual.street_id IS NOT NULL"
    return db.execute(text(f"""
        WITH visited AS (
          SELECT sn.dataset_id,sn.street_id,count(DISTINCT c.node_id)::integer AS visited_nodes
          FROM street_nodes sn JOIN source_node_contributions c
            ON c.dataset_id=sn.dataset_id AND c.node_id=sn.osm_node_id AND c.account_id=:account
          JOIN activity_sources src ON src.account_id=c.account_id AND src.id=c.source_id
            AND src.revision=c.source_revision AND src.status='succeeded' AND src.activity_id IS NOT NULL
          JOIN coverage_source_runs r ON r.account_id=c.account_id AND r.source_id=c.source_id
            AND r.source_revision=c.source_revision AND r.dataset_id=c.dataset_id AND r.status='succeeded'
          JOIN jobs j ON j.account_id=r.account_id AND j.id=r.job_id AND j.status='succeeded'
          AND NOT EXISTS (SELECT 1 FROM source_dataset_applicability applicability
            WHERE applicability.account_id=c.account_id AND applicability.source_id=c.source_id
              AND applicability.source_revision=c.source_revision AND applicability.dataset_id=c.dataset_id
              AND applicability.applicable=FALSE)
          {join}
          WHERE sn.dataset_id=:dataset {source_filter} GROUP BY sn.dataset_id,sn.street_id
        )
        SELECT count(*)::integer AS eligible_streets,
          count(*) FILTER (WHERE COALESCE(v.visited_nodes,0) >= {threshold})::integer AS completed_streets,
          count(*) FILTER (WHERE manual.street_id IS NOT NULL)::integer AS manual_completed_streets,
          count(*) FILTER (WHERE COALESCE(v.visited_nodes,0) >= {threshold}
            {effective_manual})::integer AS effective_completed_streets,
          (SELECT count(DISTINCT sn.osm_node_id)::bigint FROM street_nodes sn
            WHERE sn.dataset_id=:dataset) AS eligible_nodes
        FROM streets s LEFT JOIN visited v ON v.dataset_id=s.dataset_id AND v.street_id=s.id
        LEFT JOIN manual_street_completions manual ON manual.account_id=:account
          AND manual.dataset_id=s.dataset_id AND manual.street_id=s.id
        WHERE s.dataset_id=:dataset AND s.eligible_node_count>0
    """), params).mappings().one()


def _manual_completed_count(db, account_id: str, dataset_id: int) -> int:
    return int(db.execute(text("""SELECT count(*) FROM manual_street_completions manual
        JOIN streets street ON street.dataset_id=manual.dataset_id AND street.id=manual.street_id
        WHERE manual.account_id=:account AND manual.dataset_id=:dataset
          AND street.eligible_node_count>0"""), {
        "account": account_id, "dataset": dataset_id,
    }).scalar_one())


_STREET_VISIT_QUERY = """
    SELECT sn.dataset_id,sn.street_id,count(DISTINCT c.node_id)::integer AS visited_nodes
    FROM street_nodes sn JOIN source_node_contributions c
      ON c.dataset_id=sn.dataset_id AND c.node_id=sn.osm_node_id AND c.account_id=:account_id
    JOIN activity_sources src ON src.account_id=c.account_id AND src.id=c.source_id
      AND src.revision=c.source_revision AND src.status='succeeded' AND src.activity_id IS NOT NULL
    JOIN coverage_source_runs r ON r.account_id=c.account_id AND r.source_id=c.source_id
      AND r.source_revision=c.source_revision AND r.dataset_id=c.dataset_id AND r.status='succeeded'
    JOIN jobs j ON j.account_id=r.account_id AND j.id=r.job_id AND j.status='succeeded'
    AND NOT EXISTS (SELECT 1 FROM source_dataset_applicability applicability
      WHERE applicability.account_id=c.account_id AND applicability.source_id=c.source_id
        AND applicability.source_revision=c.source_revision AND applicability.dataset_id=c.dataset_id
        AND applicability.applicable=FALSE)
    /* FILTERED_ACTIVITY_JOIN */
    WHERE sn.dataset_id=ANY(:dataset_ids) AND sn.street_id=ANY(:street_ids)
      /* FILTERED_SOURCE */
    GROUP BY sn.dataset_id,sn.street_id
"""
