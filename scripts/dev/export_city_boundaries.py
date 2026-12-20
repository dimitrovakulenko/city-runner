"""Export an Overture public locality seed for operator-selected public regions."""

import argparse
import json
import re
import sys
import tempfile
import time
from pathlib import Path

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from backend.app.city_boundary_index import local_policies
from backend.app.city_geography_provider import CityGeographyProvider, DEFAULT_OVERPASS_URL, MAX_CATALOG_BYTES, _json


def qualify_relations(candidates: dict[int, int], provider: CityGeographyProvider) -> set[int]:
    """Verify public relation tags once; Overture localities also include submunicipalities."""
    identifiers = sorted(candidates)
    qualified = set()
    for offset in range(0, len(identifiers), 1500):
        batch = identifiers[offset:offset + 1500]
        query = f"[out:json][timeout:60][maxsize:134217728];rel(id:{','.join(map(str, batch))});out tags;"
        result = _json(provider._fetch(provider.overpass_url, MAX_CATALOG_BYTES, query))
        elements = result.get("elements")
        if not isinstance(elements, list):
            raise ValueError("Invalid public relation tag catalogue")
        for element in elements:
            if not isinstance(element, dict) or element.get("id") not in batch or element.get("type") != "relation":
                raise ValueError("Unexpected public relation in tag catalogue")
            tags = element.get("tags", {})
            identifier = element["id"]
            if tags.get("boundary") == "administrative" and tags.get("admin_level") == str(candidates[identifier]):
                qualified.add(identifier)
        if offset + 1500 < len(identifiers):
            time.sleep(2)
    return qualified


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--release", required=True, help="Overture release YYYY-MM-DD.N")
    parser.add_argument("--region", action="append", required=True,
                        help="Public country extent: ISO,west,south,east,north (never activity bounds)")
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--overpass-url", default=DEFAULT_OVERPASS_URL, help="Trusted public relation-tag provider")
    args = parser.parse_args()
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}\.\d+", args.release):
        parser.error("Invalid Overture release")
    regions = []
    policies = local_policies()
    for spec in args.region:
        country, *bounds = spec.split(",")
        try:
            west, south, east, north = map(float, bounds)
            level, = policies.get(country, [])
            if not (-180 <= west < east <= 180 and -90 <= south < north <= 90):
                raise ValueError()
        except ValueError:
            parser.error("Region must use a supported single-level municipal policy and public WGS84 bounds")
        regions.append((country, level, west, south, east, north))
    import duckdb  # Optional for this offline export, not an API/worker dependency.

    root = f"https://stac.overturemaps.org/{args.release}/divisions/division_area/"
    urls = []
    with httpx.Client(timeout=30) as client:
        collection = client.get(root + "collection.json")
        collection.raise_for_status()
        for link in collection.json()["links"]:
            if link["rel"] != "item" or not link["href"].startswith(root):
                continue
            response = client.get(link["href"])
            response.raise_for_status()
            item = response.json()
            w, s, e, n = item["bbox"]
            if any(w <= east and e >= west and s <= north and n >= south
                   for _, _, west, south, east, north in regions):
                asset = item["assets"]["azure"]["href"]
                if not asset.startswith(f"https://overturemapswestus2.blob.core.windows.net/release/{args.release}/"):
                    raise ValueError("Unexpected public catalogue asset")
                urls.append(asset)
    if not urls:
        raise ValueError("No matching public source files")
    connection = duckdb.connect(config={"extension_directory": str(Path(tempfile.gettempdir()) / "city-runner-duckdb-extensions")})
    connection.execute("INSTALL httpfs")
    connection.execute("LOAD httpfs")
    connection.execute("SET threads=4")
    conditions = " OR ".join("(country=? AND bbox.xmin<=? AND bbox.xmax>=? AND bbox.ymin<=? AND bbox.ymax>=?)"
                             for _ in regions)
    bounds = [value for country, _, west, south, east, north in regions
              for value in (country, east, west, north, south)]
    rows = connection.execute(f"""SELECT country,
        CAST(regexp_extract(source.record_id,'^r([0-9]+)@',1) AS BIGINT),names.primary,ST_AsWKB(geometry)
        FROM read_parquet(?) AS area,
        UNNEST(list_filter(sources, lambda source: source.property='' AND source.dataset='OpenStreetMap'
            AND regexp_matches(source.record_id,'^r[0-9]+@'))) AS t(source)
        WHERE subtype='locality' AND is_territorial AND ({conditions})""", [urls, *bounds]).fetchall()
    levels = {country: level for country, level, *_ in regions}
    qualified = qualify_relations({relation: levels[country] for country, relation, _, _ in rows},
                                  CityGeographyProvider(overpass_url=args.overpass_url))
    count = 0
    with args.output.open("w", encoding="utf-8") as output:
        for country, relation, name, geometry in rows:
            if relation in qualified and name and geometry:
                output.write(json.dumps({"country_code": country, "relation_id": relation, "name": name,
                    "admin_level": levels[country], "geometry_wkb": bytes(geometry).hex(),
                    "source_version": f"overture:{args.release}"}) + "\n")
                count += 1
    print(f"Exported {count} public locality candidates.")
    if not count:
        raise ValueError("No locality candidates were exported")


if __name__ == "__main__":
    main()
