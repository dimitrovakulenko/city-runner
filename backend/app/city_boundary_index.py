"""Import a public OSM-derived boundary catalogue and look up original samples locally."""

from __future__ import annotations

import argparse
import json
import os
import re
from pathlib import Path

from sqlalchemy import create_engine, text

from backend.app.city_geography_provider import country_admin_levels, country_selector_profile
from backend.app.municipal_rules import DEFAULT_PROFILE


def local_policies() -> dict[str, list[int]]:
    return {country: levels for country, levels in country_admin_levels().items()
            if country_selector_profile(country) == DEFAULT_PROFILE}


def import_boundaries(engine, path: Path) -> dict[str, int]:
    """Load public GeoParquet-derived JSON lines, without any account data."""
    policies = local_policies()
    inserted = skipped = 0
    with engine.begin() as db, path.open(encoding="utf-8") as source:
        db.execute(text("SELECT revision FROM city_boundary_index_state WHERE singleton=TRUE FOR UPDATE"))
        for line in source:
            row = json.loads(line)
            country, relation, level, name, version = (
                row["country_code"], row["relation_id"], row["admin_level"], row["name"], row["source_version"])
            if (not isinstance(country, str) or re.fullmatch(r"[A-Z]{2}", country) is None
                    or type(relation) is not int or not 1 <= relation <= 9_223_372_036_854_775_807
                    or type(level) is not int or not isinstance(name, str) or not 1 <= len(name.strip()) <= 200
                    or not isinstance(version, str) or not 1 <= len(version) <= 100):
                raise ValueError("Invalid public municipal boundary record.")
            if level not in policies.get(country, []):
                skipped += 1
                continue
            geometry = bytes.fromhex(row["geometry_wkb"])
            result = db.execute(text("""WITH candidate AS (
                SELECT ST_GeomFromWKB(:geometry,4326) AS geom
            )
            INSERT INTO city_boundary_index(country_code,relation_id,admin_level,name,boundary,source_version)
            SELECT :country,:relation,:level,:name,ST_Multi(geom),:version FROM candidate
            WHERE ST_GeometryType(geom) IN ('ST_Polygon','ST_MultiPolygon')
                AND NOT ST_IsEmpty(geom) AND ST_IsValid(geom)
                AND ST_XMin(Box2D(geom))>=-180 AND ST_XMax(Box2D(geom))<=180
                AND ST_YMin(Box2D(geom))>=-90 AND ST_YMax(Box2D(geom))<=90
            ON CONFLICT (country_code,relation_id) DO UPDATE SET
                name=EXCLUDED.name,admin_level=EXCLUDED.admin_level,boundary=EXCLUDED.boundary,
                source_version=EXCLUDED.source_version
            WHERE city_boundary_index.source_version IS DISTINCT FROM EXCLUDED.source_version
                OR city_boundary_index.name IS DISTINCT FROM EXCLUDED.name
                OR city_boundary_index.admin_level IS DISTINCT FROM EXCLUDED.admin_level
                OR ST_AsEWKB(city_boundary_index.boundary)<>ST_AsEWKB(EXCLUDED.boundary)
            RETURNING relation_id"""), {
                "country": country, "relation": relation, "level": level, "name": name.strip(),
                "version": version, "geometry": geometry,
            }).first()
            if result is None:
                skipped += 1
            else:
                inserted += 1
        if inserted:
            db.execute(text("UPDATE city_boundary_index_state SET revision=revision+1 WHERE singleton=TRUE"))
    return {"updated": inserted, "unchanged_or_skipped": skipped}


def find_local_cities(db, points: list[list[float]], policies: dict[str, list[int]]):
    from backend.app.coverage import _points_json

    if not points or not policies:
        return [], points
    # Exact polygon containment is only a discovery hint; the fetched OSM city
    # must still pass the original municipal and eligibility validation.
    row = db.execute(text("""WITH samples AS MATERIALIZED (
        SELECT ordinality AS id,point,ST_SetSRID(ST_MakePoint(
            (point->>0)::double precision,(point->>1)::double precision),4326) AS position
        FROM jsonb_array_elements(CAST(:points AS jsonb)) WITH ORDINALITY AS sample(point,ordinality)
    ), recorded AS MATERIALIZED (
        SELECT ST_Collect(position) AS positions FROM samples
    ), matches AS MATERIALIZED (
        SELECT city.country_code,city.relation_id,city.name,city.admin_level,city.boundary
        FROM recorded JOIN city_boundary_index city
            ON city.boundary && recorded.positions AND ST_Intersects(city.boundary,recorded.positions)
        WHERE EXISTS (SELECT 1 FROM jsonb_array_elements_text(
            COALESCE(CAST(:policies AS jsonb)->city.country_code::text,'[]'::jsonb)) level
            WHERE level::integer=city.admin_level)
    ), cities AS (
        SELECT country_code,relation_id,name,admin_level FROM matches
    ), covered AS MATERIALIZED (
        SELECT ST_UnaryUnion(ST_Collect(boundary)) AS boundary FROM matches
    )
    SELECT COALESCE((SELECT jsonb_agg(to_jsonb(cities) ORDER BY country_code,relation_id) FROM cities),'[]') AS cities,
        CASE WHEN ST_Covers(covered.boundary,recorded.positions) THEN '[]'::jsonb
            ELSE COALESCE((SELECT jsonb_agg(sample.point ORDER BY sample.id) FROM samples sample
                WHERE NOT COALESCE(ST_Covers(covered.boundary,sample.position),FALSE)),'[]') END AS remaining
    FROM covered CROSS JOIN recorded"""), {
        "points": _points_json(points), "policies": json.dumps(policies),
    }).mappings().one()
    return row["cities"], row["remaining"]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="Public municipal boundary JSONL file")
    args = parser.parse_args()
    engine = create_engine(os.environ["DATABASE_URL"], hide_parameters=True)
    try:
        print(json.dumps(import_boundaries(engine, args.source)))
    finally:
        engine.dispose()


if __name__ == "__main__":
    main()
