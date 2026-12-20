import unittest

from backend.app.route_suggestions import _loops, _snap_to_graph, _walkable


class RouteSuggestionTests(unittest.TestCase):
    def test_loops_collect_unique_missing_nodes_within_distance_budget(self):
        start, a, b, c, distant = [(float(index), 0.0) for index in range(5)]
        graph = {
            start: {a: 100},
            a: {start: 100, b: 100},
            b: {a: 100, c: 100},
            c: {b: 100, distant: 500},
            distant: {c: 500},
        }
        missing = {a, b, c, distant}
        routes = [_loops(graph, start, missing, target)[0] for target in (200, 400, 600, 1600)]
        self.assertEqual([route["new_nodes"] for route in routes], [1, 2, 3, 4])
        for route in routes:
            path = route["geometry"]["coordinates"]
            self.assertEqual(path[0], start)
            self.assertEqual(path[-1], start)
            self.assertEqual(route["new_nodes"], len(missing.intersection(path)))
            self.assertEqual(route["distance_m"], sum(graph[a][b] for a, b in zip(path, path[1:])))
            self.assertLessEqual(route["distance_m"], route["target_m"])

    def test_alternatives_use_different_streets_at_the_same_distance(self):
        start = (0.0, 0.0)
        graph = {start: {}}
        missing = set()
        for direction in range(1, 4):
            current = start
            for step in range(1, 4):
                node = (float(step), float(direction))
                graph.setdefault(current, {})[node] = 100
                graph[node] = {current: 100}
                missing.add(node)
                current = node
        routes = _loops(graph, start, missing, 600)
        self.assertEqual(len(routes), 3)
        self.assertTrue(all(route["distance_m"] == 600 and route["new_nodes"] == 3 for route in routes))
        self.assertEqual(len({frozenset(route["geometry"]["coordinates"]) for route in routes}), 3)

    def test_start_snaps_to_street_interior(self):
        a, b = (3.0, 51.0), (3.002, 51.0)
        graph = {a: {b: 140}, b: {a: 140}}
        start, offset = _snap_to_graph(graph, (3.001, 51.0))
        self.assertAlmostEqual(offset, 0, places=5)
        self.assertAlmostEqual(start[0], 3.001)
        self.assertAlmostEqual(graph[start][a] + graph[start][b], 140)
        self.assertNotIn(b, graph[a])

    def test_walkable_ways_respect_foot_and_access_restrictions(self):
        self.assertTrue(_walkable({"highway": "residential"}))
        self.assertTrue(_walkable({"highway": "cycleway", "foot": "yes"}))
        for tags in (
            {"highway": "motorway"},
            {"highway": "residential", "access": "private"},
            {"highway": "footway", "foot": "no"},
            {"highway": "footway", "oneway:foot": "yes"},
        ):
            self.assertFalse(_walkable(tags))
