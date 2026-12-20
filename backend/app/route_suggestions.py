"""Distance-bounded loops targeting previously unvisited OSM nodes."""

import heapq
import json
import math
from collections import defaultdict

from fastapi import HTTPException
from sqlalchemy import text

from backend.app.explorer import _MATCHED_NODES_SQL, _coverage, _dataset, _snapshot
from backend.app.routes import MAX_ROUTE_POSITIONS, _distance_m


MAX_NODES = 100_000
MAX_WAYS = 25_000
SNAP_LIMIT = 100
PUBLIC_FOOT = {"yes", "designated", "permissive"}
WALKABLE = {
    "footway", "path", "pedestrian", "living_street", "residential", "unclassified",
    "tertiary", "tertiary_link", "secondary", "secondary_link", "primary", "primary_link",
    "service", "steps", "track",
}

Point = tuple[float, float]
Graph = dict[Point, dict[Point, float]]


def _walkable(tags):
    highway = tags.get("highway")
    foot = tags.get("foot")
    if foot is not None and foot not in PUBLIC_FOOT:
        return False
    if tags.get("access") not in {None, *PUBLIC_FOOT} and foot not in PUBLIC_FOOT:
        return False
    if tags.get("oneway:foot") not in {None, "no", "0", "false"}:
        return False
    if any(tags.get(direction) not in {None, *PUBLIC_FOOT} for direction in ("foot:forward", "foot:backward")):
        return False
    return highway in WALKABLE or (highway == "cycleway" and foot in PUBLIC_FOOT)


def _point(coordinate) -> Point:
    return round(coordinate[0], 7), round(coordinate[1], 7)


def _path(parents, end):
    path = [end]
    while end in parents:
        end = parents[end]
        path.append(end)
    return path


def _shortest_paths(graph, start, limit, rewards=None, return_distances=None, budget=None):
    distances = {start: 0.0}
    parents = {}
    gains = {start: 0}
    queue = [(0.0, start)]
    best = None
    best_score = 0.0
    while queue:
        distance, node = heapq.heappop(queue)
        if distance != distances[node]:
            continue
        if rewards is not None and gains[node]:
            added_return = max(0, return_distances[node] - return_distances[start])
            score = gains[node] / (distance + added_return + 100)
            if score > best_score:
                best, best_score = node, score
        for neighbor, cost in graph[node].items():
            candidate = distance + cost
            if candidate > limit or candidate >= distances.get(neighbor, math.inf):
                continue
            if return_distances is not None and candidate + return_distances.get(neighbor, math.inf) > budget:
                continue
            distances[neighbor] = candidate
            parents[neighbor] = node
            gains[neighbor] = gains[node] + (rewards.get(neighbor, 0) if rewards is not None else 0)
            heapq.heappush(queue, (candidate, neighbor))
    return distances, parents, best


def _loops(graph: Graph, start: Point, missing: set[Point], target: int):
    return_distances, return_parents, _ = _shortest_paths(graph, start, target)
    if not missing.intersection(return_distances):
        return []
    routes = []
    route_edges = []
    rewards = dict.fromkeys(missing - {start}, 1.0)
    for _ in range(6):
        path = [start]
        remaining_rewards = rewards.copy()
        spent = 0.0
        # shortcut: greedy reward-per-distance search, upgrade to a more expensive optimizer
        # if real routes routinely miss dense clusters or repeat too much distance.
        for _ in range(100):
            current = path[-1]
            remaining = target - spent
            local = min(1000, remaining)
            costs, parents, best = _shortest_paths(graph, current, local, remaining_rewards, return_distances, remaining)
            if best is None and local < remaining:
                costs, parents, best = _shortest_paths(graph, current, remaining, remaining_rewards, return_distances, remaining)
            if best is None:
                # If no further new nodes fit, finish with a distance-feasible detour.
                best = max(costs, key=lambda node: costs[node] + return_distances[node])
                if costs[best] == 0 or spent + return_distances[current] >= target * 0.95:
                    break
                finish = True
            else:
                finish = False
            segment = list(reversed(_path(parents, best)))[1:]
            if len(path) + len(segment) + len(_path(return_parents, best)) - 1 > MAX_ROUTE_POSITIONS:
                break
            path.extend(segment)
            for point in segment:
                remaining_rewards.pop(point, None)
            spent += costs[best]
            if finish:
                break
        path.extend(_path(return_parents, path[-1])[1:])
        distance = sum(graph[left][right] for left, right in zip(path, path[1:]))
        new_nodes = len(missing.intersection(path))
        edges = {tuple(sorted((left, right))): graph[left][right] for left, right in zip(path, path[1:])}
        # Reduce the reward of nodes already offered, including in rejected near-duplicates.
        for point in missing.intersection(path):
            if point in rewards:
                rewards[point] *= 0.15
        distinct = all(
            sum(edges[edge] for edge in edges.keys() & previous.keys())
            < 0.85 * min(sum(edges.values()), sum(previous.values()))
            for previous in route_edges
        )
        if distance > 0 and distance <= target + 0.001 and new_nodes and distinct:
            routes.append({"target_m": target, "distance_m": distance, "new_nodes": new_nodes,
                           "geometry": {"type": "LineString", "coordinates": path}})
            route_edges.append(edges)
            if len(routes) == 3:
                break
    return sorted(routes, key=lambda route: (route["distance_m"] >= target * 0.85, route["new_nodes"]), reverse=True)


def _snap_to_graph(graph: Graph, start: Point):
    scale = math.cos(math.radians(start[1]))
    best = None
    best_distance = math.inf
    for a, neighbors in graph.items():
        for b, cost in neighbors.items():
            if a >= b:
                continue
            dx, dy = (b[0] - a[0]) * scale, b[1] - a[1]
            fraction = max(0, min(1, ((start[0] - a[0]) * scale * dx + (start[1] - a[1]) * dy) / (dx * dx + dy * dy)))
            point = (a[0] + fraction * (b[0] - a[0]), a[1] + fraction * (b[1] - a[1]))
            offset = _distance_m(start, point)
            if offset < best_distance:
                best, best_distance = (a, b, cost, fraction, point), offset
    if best is None or best_distance > SNAP_LIMIT:
        raise HTTPException(422, "Choose a start within 100 m of a mapped walkable street.")
    a, b, cost, fraction, point = best
    if fraction == 0:
        return a, best_distance
    if fraction == 1:
        return b, best_distance
    if point in graph:
        point = min((a, b), key=lambda node: _distance_m(start, node))
        offset = _distance_m(start, point)
        if offset > SNAP_LIMIT:
            raise HTTPException(422, "Choose a start closer to a mapped street junction.")
        return point, offset
    del graph[a][b], graph[b][a]
    graph[point] = {a: cost * fraction, b: cost * (1 - fraction)}
    graph[a][point], graph[b][point] = graph[point][a], graph[point][b]
    return point, best_distance


def suggest_routes(engine, account_id, start: Point, target: int):
    # A loop cannot reach further than half its distance from its start.
    radius = target / 2 + SNAP_LIMIT
    lat_delta = radius / 110_500
    lon_delta = radius / (110_500 * math.cos(math.radians(start[1])))
    params = {"account_id": account_id, "lon": start[0], "lat": start[1],
              "west": max(-180, start[0] - lon_delta), "east": min(180, start[0] + lon_delta),
              "south": max(-90, start[1] - lat_delta), "north": min(90, start[1] + lat_delta),
              "node_limit": MAX_NODES + 1, "way_limit": MAX_WAYS + 1}
    with _snapshot(engine) as db:
        datasets = db.execute(text("""
            WITH location AS (SELECT ST_SetSRID(ST_MakePoint(:lon,:lat),4326)::geography AS point)
            SELECT city.dataset_id
            FROM cities city JOIN map_datasets dataset ON dataset.id=city.dataset_id
            CROSS JOIN location
            WHERE dataset.status='active' AND dataset.coverage_mode='complete'
              AND ST_DWithin(city.boundary::geography,location.point,100)
            ORDER BY ST_Distance(city.boundary::geography,location.point),
              ST_Area(city.boundary::geography),city.dataset_id DESC LIMIT 10
        """), params).scalars().all()
        if not datasets:
            raise HTTPException(422, "No mapped pedestrian streets are available near this start.")
        dataset_id = next((id for id in dict.fromkeys(datasets)
                           if _coverage(db, account_id, id, _dataset(db, id)).status == "ready"), None)
        if dataset_id is None:
            raise HTTPException(409, "Street coverage is still being prepared for this area.")
        params["dataset_id"] = dataset_id
        nodes = db.execute(text(f"""
            WITH matched AS MATERIALIZED ({_MATCHED_NODES_SQL}),
            box AS (SELECT ST_MakeEnvelope(:west,:south,:east,:north,4326) AS geom)
            SELECT ST_X(node.point::geometry) AS lon,ST_Y(node.point::geometry) AS lat,
                   matched.node_id IS NULL AS missing
            FROM osm_nodes node CROSS JOIN box
            LEFT JOIN matched ON matched.node_id=node.osm_node_id
            WHERE node.dataset_id=:dataset_id AND node.point::geometry && box.geom
            LIMIT :node_limit
        """), params).all()
        ways = db.execute(text("""
            SELECT tags, ST_AsGeoJSON(geometry,7) AS geometry
            FROM osm_ways
            WHERE dataset_id=:dataset_id
              AND geometry && ST_MakeEnvelope(:west,:south,:east,:north,4326)
            LIMIT :way_limit
        """), params).all()
    if len(nodes) > MAX_NODES or len(ways) > MAX_WAYS:
        raise HTTPException(422, "This routing area is too large. Try a start in another area.")
    points = {}
    for lon, lat, missing in nodes:
        coordinate = _point((lon, lat))
        # Distinct OSM nodes at the same coordinate can belong to different levels.
        points[coordinate] = missing if coordinate not in points else None
    graph: Graph = defaultdict(dict)
    for tags, geometry in ways:
        if not _walkable(tags):
            continue
        for line in json.loads(geometry)["coordinates"]:
            for left, right in zip(line, line[1:]):
                a, b = _point(left), _point(right)
                if a == b or points.get(a) is None or points.get(b) is None:
                    continue
                distance = _distance_m(a, b)
                graph[a][b] = graph[b][a] = distance
    if not graph:
        raise HTTPException(422, "No walkable mapped streets near the start.")
    snapped, offset = _snap_to_graph(graph, start)
    missing = {point for point, unknown in points.items() if unknown and point in graph}
    return {"start_offset_m": offset, "items": _loops(graph, snapped, missing, target)}
