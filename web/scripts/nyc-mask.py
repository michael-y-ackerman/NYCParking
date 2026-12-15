"""Build web/public/nyc-mask.geojson: everything outside New York City, for fading the map
there (W31, folds in W38).

Input: NYC Open Data "Borough Boundaries (water areas included)", dataset wh2p-dxnf:
    curl -L -o boro.json https://data.cityofnewyork.us/resource/wh2p-dxnf.geojson
    python -I web/scripts/nyc-mask.py boro.json web/public/nyc-mask.geojson

Standard library only. The boroughs are merged by dropping the edges two of them share,
small slivers left between them are dropped, and the outline is simplified to about 8 m
(the border with New Jersey and the sound runs through water, so this doesn't show).
"""

import json
import math
import sys
from collections import Counter, defaultdict

# Lon/lat degrees to meters near NYC.
KX = 111_320 * math.cos(math.radians(40.7))
KY = 110_574
TOLERANCE_M = 8
MIN_AREA_M2 = 10_000  # drops slivers between boroughs; keeps Liberty and Ellis Islands
# The mask's outer edge: well past the map's maxBounds in main.ts.
OUTER = [[-75.5, 39.8], [-72.5, 39.8], [-72.5, 41.6], [-75.5, 41.6], [-75.5, 39.8]]


def merged_rings(collection: dict) -> list[list[tuple[float, float]]]:
    count: Counter = Counter()
    directed = []
    for feature in collection["features"]:
        for polygon in feature["geometry"]["coordinates"]:
            for ring in polygon:
                for a, b in zip(ring, ring[1:]):
                    a, b = tuple(a), tuple(b)
                    if a != b:
                        count[frozenset((a, b))] += 1
                        directed.append((a, b))
    outer = [(a, b) for a, b in directed if count[frozenset((a, b))] == 1]
    following = defaultdict(list)
    for a, b in outer:
        following[a].append(b)
    used = set()
    rings = []
    for edge in outer:
        if edge in used:
            continue
        ring = [edge[0]]
        cur = edge
        while cur not in used:
            used.add(cur)
            ring.append(cur[1])
            options = [c for c in following[cur[1]] if (cur[1], c) not in used]
            if not options:
                break
            cur = (cur[1], options[0])
        rings.append(ring)
    return rings


def area_m2(ring) -> float:
    return abs(
        sum(
            (a[0] * KX) * (b[1] * KY) - (b[0] * KX) * (a[1] * KY)
            for a, b in zip(ring, ring[1:])
        )
        / 2
    )


def simplify(points, tolerance_m):
    """Douglas-Peucker in meters."""
    if len(points) < 3:
        return points
    (x1, y1), (x2, y2) = points[0], points[-1]
    ax, ay, bx, by = x1 * KX, y1 * KY, x2 * KX, y2 * KY
    length = math.hypot(bx - ax, by - ay)
    worst, index = -1.0, 0
    for i in range(1, len(points) - 1):
        px, py = points[i][0] * KX, points[i][1] * KY
        if length == 0:
            d = math.hypot(px - ax, py - ay)
        else:
            d = abs((bx - ax) * (ay - py) - (ax - px) * (by - ay)) / length
        if d > worst:
            worst, index = d, i
    if worst <= tolerance_m:
        return [points[0], points[-1]]
    left = simplify(points[: index + 1], tolerance_m)
    return left[:-1] + simplify(points[index:], tolerance_m)


def main(src: str, dst: str) -> None:
    rings = [r for r in merged_rings(json.load(open(src))) if area_m2(r) >= MIN_AREA_M2]
    holes = []
    for ring in rings:
        # Split in two so the closed ring's start and end both stay fixed.
        half = len(ring) // 2
        line = simplify(ring[: half + 1], TOLERANCE_M)[:-1] + simplify(ring[half:], TOLERANCE_M)
        holes.append([[round(x, 5), round(y, 5)] for x, y in line])
    mask = {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "properties": {"source": "NYC Open Data wh2p-dxnf, merged and simplified"},
                "geometry": {"type": "Polygon", "coordinates": [OUTER, *holes]},
            }
        ],
    }
    with open(dst, "w", newline="\n") as f:
        json.dump(mask, f, separators=(",", ":"))
        f.write("\n")
    print(f"{len(holes)} holes, {sum(len(h) for h in holes)} points")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
