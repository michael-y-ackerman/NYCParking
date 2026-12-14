"""Build block-faces (one curb side of one block) from NYC's LION street map.

Usage (from pipeline/):
    .venv/Scripts/python -m nycparking.blockfaces                 # pilot precincts
    .venv/Scripts/python -m nycparking.blockfaces --precincts     # citywide

Downloads (once) LION and the NYPD precinct boundaries into data/raw/, then writes
data/processed/blockfaces/blockfaces.parquet (columns: schema.BLOCKFACE_COLUMNS) and a GeoJSON
copy next to it for viewing (e.g. drag it onto geojson.io or into QGIS).

How a block-face is built:
- LION splits streets into segments at every node, including mid-block nodes (address
  breaks, driveways, boundary lines). A block-face here runs from one real intersection
  to the next: same-street segments are chained through nodes where no other street
  meets.
- Every segment has a left and a right side. Each chain is walked with the curb on its
  right, so the two sides of a street become two block-faces.
- LION's own LBlockFaceID/RBlockFaceID are tax-block faces, not intersection to
  intersection (the park side of Central Park West is one "block-face" from 59th to
  110th), so they aren't used.
- The line is shifted from the street's center line toward the curb by half the street
  width, so the two sides don't overlap on the map, and trimmed at each end by half the
  cross street's width plus a small gap (more where the two meet at a slant), so it stops
  short of the cross street's curbs.
- A divided street (Broadway, parts of Riverside Dr) has one middle line with no width,
  plus a line per roadbed. Its curbs go at the outer edge of the roadbed on each side.
- Where two curbs still cross near their ends (the sharp tips where Broadway cuts across an
  avenue), both are cut back to short of the crossing.

LION street codes are the borough digit plus the 5-digit DOF street code that parking
tickets carry (LION '113610' = ticket street_code1 13610, Broadway in Manhattan).
"""

import argparse
import json
import math
import re
import struct
import zipfile
from collections import defaultdict
from dataclasses import dataclass, field
from itertools import accumulate, combinations
from pathlib import Path
from statistics import median

import duckdb
import requests

from nycparking import config
from nycparking.schema import BLOCKFACE_COLUMNS

# LION is published by NYC Planning ("BYTES of the BIG APPLE") a few times a year:
# release 26d = 2026, 4th release. Newer releases follow the same URL pattern.
LION_RELEASE = "26d"
LION_URL = "https://s-media.nyc.gov/agencies/dcp/assets/files/zip/data-tools/bytes/lion/nyclion_{release}.zip"
# "Police Precincts" on NYC Open Data (WGS84 polygons, property 'precinct').
PRECINCTS_URL = f"https://{config.SOCRATA_DOMAIN}/resource/y76i-bdw7.geojson?$limit=500"

LION_DIR = config.RAW_DIR / "lion"
PRECINCTS_FILE = config.RAW_DIR / "precincts" / "precincts.geojson"
OUT_DIR = config.PROCESSED_DIR / "blockfaces"

# LION FeatureTyp values that are streets a car can park on: 0 street, 6 private
# street, A alley. (Others: railroads, shorelines, paths, boundaries, paper streets.)
STREET_FEATURE_TYPES = ("0", "6", "A")
# RB_Layer: G generic center line of a divided street, B both (undivided street),
# R individual roadbeds. G + B gives one center line per street.
CENTERLINE_LAYERS = ("G", "B")
ROADBED_LAYERS = ("R",)
MAX_ROADBED_FT = 125.0  # farthest a roadbed is looked for from its street's middle line
MAX_ROADBED_SINE = 0.35  # roadbeds must run within 20 degrees of the middle line
ROADBED_SAMPLES = (0.25, 0.5, 0.75)  # where along a segment to look sideways for them
# RW_TYPE (roadway type). Paths (6), step streets (7) and driveways (8) are dropped:
# they don't end a block. Highways (2), ramps (9) and connectors (12) are kept to find
# intersections but get no block-faces; so do park drives (NonPed 'D') and roads closed
# to pedestrians (NonPed 'V'). Curbs: streets (1), bridges (3), alleys (10).
NON_ROAD_TYPES = ("6", "7", "8")
CURB_ROAD_TYPES = ("1", "3", "10")
NO_CURB_NONPED = ("V", "D")
# Bike paths and footbridges that LION codes as streets or bridges (the UWS 'BIKE PATH' at
# W 79th St) get no curbs either, but still end a block, so block-face IDs don't move. They
# need both TrafDir 'P' (no vehicles) and a path-like name: LION also marks W 64th St
# (Broadway to Columbus Ave) 'P', and parking tickets are still written there.
FOOT_PATH_NAME = re.compile(r"\b(PATH|BIKE|PEDESTRIAN|FOOTBRIDGE|OVERPASS|OVPS)\b")

DEFAULT_STREET_WIDTH_FT = 30.0
MIN_OFFSET_FT, MAX_OFFSET_FT = 8.0, 35.0
CORNER_GAP_FT = 6.0
MAX_TRIM_SHARE = 0.3  # of the block's length, per end, so short blocks keep a line
CROSSING_CELL_FT = 200.0  # grid used to find curbs that cross each other
MIN_CROSSING_SINE = 0.5  # sharper meetings than 30 degrees are trimmed as if 30
CONTINUATION_SINE = 0.35  # under 20 degrees a street carries on from this one, not across it
ARC_STEP_DEGREES = 5.0


Point = tuple[float, float]


# ---------------------------------------------------------------------------
# Downloads
# ---------------------------------------------------------------------------
def download_lion(release: str = LION_RELEASE) -> Path:
    """Download and unzip LION once. Returns the path to lion.gdb."""
    gdb = LION_DIR / release / "lion.gdb"
    if gdb.exists():
        return gdb
    zip_path = LION_DIR / f"nyclion_{release}.zip"
    if not zip_path.exists():
        print(f"Downloading LION {release} (about 45 MB)...", flush=True)
        zip_path.parent.mkdir(parents=True, exist_ok=True)
        resp = requests.get(LION_URL.format(release=release), timeout=600)
        resp.raise_for_status()
        if not resp.content.startswith(b"PK"):
            raise RuntimeError(f"LION release {release!r} not found at NYC Planning")
        zip_path.write_bytes(resp.content)
    with zipfile.ZipFile(zip_path) as zf:
        for name in zf.namelist():
            # Only the geodatabase, and never a path that escapes the target folder.
            if not name.startswith("lion/lion.gdb/") or ".." in name or name.endswith("/"):
                continue
            target = gdb / Path(name).name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(zf.read(name))
    return gdb


def download_precincts() -> Path:
    if not PRECINCTS_FILE.exists():
        print("Downloading NYPD precinct boundaries...", flush=True)
        resp = requests.get(PRECINCTS_URL, timeout=300)
        resp.raise_for_status()
        PRECINCTS_FILE.parent.mkdir(parents=True, exist_ok=True)
        PRECINCTS_FILE.write_bytes(resp.content)
    return PRECINCTS_FILE


# ---------------------------------------------------------------------------
# Geometry: LION stores curved streets as arcs, which DuckDB can't read. Decode the
# WKB ourselves and turn arcs into short straight pieces.
# ---------------------------------------------------------------------------
def wkb_to_points(wkb: bytes) -> list[Point]:
    """Points of a 2D linear WKB geometry, with arcs approximated by straight pieces.

    Handles LineString, MultiLineString, CircularString, CompoundCurve and MultiCurve.
    Parts of a multi-geometry are joined end to end.
    """
    points, _ = _read_wkb(memoryview(wkb), 0)
    return _dedupe(points)


def _read_wkb(buf: memoryview, off: int) -> tuple[list[Point], int]:
    order = "<" if buf[off] == 1 else ">"
    (gtype,) = struct.unpack_from(order + "I", buf, off + 1)
    off += 5
    if gtype in (2, 8):  # LineString, CircularString
        (n,) = struct.unpack_from(order + "I", buf, off)
        off += 4
        pts = [struct.unpack_from(order + "dd", buf, off + 16 * i) for i in range(n)]
        off += 16 * n
        return (pts if gtype == 2 else _linearize_arcs(pts)), off
    if gtype in (5, 9, 11):  # MultiLineString, CompoundCurve, MultiCurve
        (n,) = struct.unpack_from(order + "I", buf, off)
        off += 4
        pts: list[Point] = []
        for _ in range(n):
            part, off = _read_wkb(buf, off)
            pts.extend(part)
        return pts, off
    raise ValueError(f"unsupported WKB geometry type {gtype}")


def _linearize_arcs(pts: list[Point]) -> list[Point]:
    """CircularString points (start, mid, end, mid, end, ...) to a polyline."""
    out = [pts[0]]
    for i in range(0, len(pts) - 2, 2):
        out.extend(_arc(pts[i], pts[i + 1], pts[i + 2])[1:])
    return out


def _arc(p0: Point, p1: Point, p2: Point) -> list[Point]:
    """Points along the circular arc from p0 through p1 to p2."""
    (ax, ay), (bx, by), (cx, cy) = p0, p1, p2
    d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by))
    if abs(d) < 1e-9:  # collinear: a straight line
        return [p0, p2]
    a2, b2, c2 = ax * ax + ay * ay, bx * bx + by * by, cx * cx + cy * cy
    ux = (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d
    uy = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d
    r = math.hypot(ax - ux, ay - uy)
    t0 = math.atan2(ay - uy, ax - ux)
    t2 = math.atan2(cy - uy, cx - ux)
    # Points along a counterclockwise arc turn left: p0 -> p1 -> p2 has positive area.
    ccw = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax) > 0
    sweep = (t2 - t0) % (2 * math.pi)  # counterclockwise sweep from p0 to p2
    if not ccw:
        sweep -= 2 * math.pi
    steps = max(1, math.ceil(abs(math.degrees(sweep)) / ARC_STEP_DEGREES))
    inner = [
        (ux + r * math.cos(t0 + sweep * i / steps), uy + r * math.sin(t0 + sweep * i / steps))
        for i in range(1, steps)
    ]
    return [p0, *inner, p2]


def _dedupe(pts: list[Point]) -> list[Point]:
    out: list[Point] = []
    for p in pts:
        if not out or math.dist(out[-1], p) > 1e-6:
            out.append(p)
    return out


def polyline_length(pts: list[Point]) -> float:
    return sum(math.dist(a, b) for a, b in zip(pts, pts[1:], strict=False))


def offset_polyline(pts: list[Point], dist: float) -> list[Point]:
    """Shift a polyline sideways: positive dist moves it to the right of travel."""
    if len(pts) < 2:
        return list(pts)
    normals = []
    for (x0, y0), (x1, y1) in zip(pts, pts[1:], strict=False):
        length = math.hypot(x1 - x0, y1 - y0) or 1.0
        normals.append(((y1 - y0) / length, -(x1 - x0) / length))  # right-hand normal
    out = []
    for i, (x, y) in enumerate(pts):
        if i == 0:
            nx, ny = normals[0]
        elif i == len(pts) - 1:
            nx, ny = normals[-1]
        else:
            (ax, ay), (bx, by) = normals[i - 1], normals[i]
            mx, my = ax + bx, ay + by
            m = math.hypot(mx, my)
            cos_half = m / 2  # cos of half the turn angle
            if m < 1e-9 or cos_half < 0.5:  # hairpin (> 120 degree turn): don't spike
                nx, ny = bx, by
            else:
                nx, ny = mx / m / cos_half, my / m / cos_half  # miter join
        out.append((x + nx * dist, y + ny * dist))
    return out


def half_width(width_ft: float | None) -> float:
    """Distance from a street's center line to its curb line, in feet."""
    return min(max((width_ft or DEFAULT_STREET_WIDTH_FT) / 2, MIN_OFFSET_FT), MAX_OFFSET_FT)


def _direction(a: Point, b: Point) -> Point:
    """Unit vector from a toward b."""
    length = math.dist(a, b) or 1.0
    return ((b[0] - a[0]) / length, (b[1] - a[1]) / length)


# TODO(follow-up): rules.py places signs along these trimmed lines, so a few signs near
# corners that are far from their curb no longer match (14 on the UWS).
def clearance_trim(
    inward: Point, curb_side: Point, offset: float, cross: Point, half: float
) -> float | None:
    """How far from a corner a curb must start to stay `half` + the gap from a cross street.

    inward: unit vector from the corner into the block. curb_side: unit vector from the
    center line toward the curb. offset: distance between the two. cross: unit vector
    along the cross street. At a right angle this is just half + CORNER_GAP_FT. None if
    the other street carries on from this one (e.g. W 86th St into the 86th St
    Transverse): it has no curb to stay clear of.
    """
    along = cross[0] * inward[1] - cross[1] * inward[0]  # sine of the meeting angle
    if abs(along) < CONTINUATION_SINE:
        return None
    sideways = cross[0] * curb_side[1] - cross[1] * curb_side[0]
    head_start = offset * sideways * math.copysign(1.0, along)
    need = half + CORNER_GAP_FT - head_start
    return max(need / max(abs(along), MIN_CROSSING_SINE), 0.0)


def trim_polyline(pts: list[Point], start: float, end: float) -> list[Point]:
    """Cut `start` feet off the beginning and `end` feet off the end."""
    total = polyline_length(pts)
    if total <= start + end:
        return list(pts)
    return _cut(_cut(pts, start), end, from_end=True)


def _cut(pts: list[Point], dist: float, from_end: bool = False) -> list[Point]:
    seq = pts[::-1] if from_end else pts
    remaining = dist
    out = list(seq)
    for i, (a, b) in enumerate(zip(seq, seq[1:], strict=False)):
        seg = math.dist(a, b)
        if seg > remaining:
            t = remaining / seg
            start = (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)
            out = [start, *seq[i + 1 :]]
            break
        remaining -= seg
    return out[::-1] if from_end else out


def _crossing(a: Point, b: Point, c: Point, d: Point) -> tuple[float, float] | None:
    """Where pieces a-b and c-d cross, as the share of the way along each; None if not."""
    rx, ry, sx, sy = b[0] - a[0], b[1] - a[1], d[0] - c[0], d[1] - c[1]
    cross = rx * sy - ry * sx
    if not cross:
        return None
    t = ((c[0] - a[0]) * sy - (c[1] - a[1]) * sx) / cross
    u = ((c[0] - a[0]) * ry - (c[1] - a[1]) * rx) / cross
    return (t, u) if 0 <= t <= 1 and 0 <= u <= 1 else None


def uncross_curbs(curbs: list[list[Point]]) -> list[list[Point]]:
    """Cut curbs that cross near their ends back to CORNER_GAP_FT short of the crossing.

    A crossing farther than MAX_TRIM_SHARE from both ends of a curb (an overpass, say)
    leaves that curb alone.
    """
    cells: dict[tuple[int, int], list[tuple[int, float, Point, Point]]] = defaultdict(list)
    lengths = []
    for i, pts in enumerate(curbs):
        along = 0.0  # feet from the start of the curb to the start of this piece
        for a, b in zip(pts, pts[1:], strict=False):
            xs = sorted(int(x // CROSSING_CELL_FT) for x in (a[0], b[0]))
            ys = sorted(int(y // CROSSING_CELL_FT) for y in (a[1], b[1]))
            for x in range(xs[0], xs[1] + 1):
                for y in range(ys[0], ys[1] + 1):
                    cells[(x, y)].append((i, along, a, b))
            along += math.dist(a, b)
        lengths.append(along)

    cuts = [[0.0, 0.0] for _ in curbs]  # feet to drop from the start and the end
    for pieces in cells.values():
        for (i, along_i, a, b), (j, along_j, c, d) in combinations(pieces, 2):
            if i == j or not (hit := _crossing(a, b, c, d)):
                continue
            for curb, at in (
                (i, along_i + hit[0] * math.dist(a, b)),
                (j, along_j + hit[1] * math.dist(c, d)),
            ):
                end = int(at > lengths[curb] / 2)
                tail = lengths[curb] - at if end else at
                if tail <= lengths[curb] * MAX_TRIM_SHARE:
                    cuts[curb][end] = max(cuts[curb][end], tail + CORNER_GAP_FT)
    return [
        trim_polyline(pts, *cut) if any(cut) else pts for pts, cut in zip(curbs, cuts, strict=True)
    ]


def compass_side(pts: list[Point]) -> str:
    """Which side of the street ('N','E','S','W') a curb-on-the-right line is on."""
    sx = sy = 0.0
    for (x0, y0), (x1, y1) in zip(pts, pts[1:], strict=False):
        sx, sy = sx + (y1 - y0), sy - (x1 - x0)  # right-hand normal, length-weighted
    angle = math.degrees(math.atan2(sx, sy)) % 360  # compass bearing of the normal
    return "NESW"[int(((angle + 45) % 360) // 90)]


# ---------------------------------------------------------------------------
# Street names
# ---------------------------------------------------------------------------
_SUFFIXES = {
    "AVENUE": "Ave",
    "STREET": "St",
    "DRIVE": "Dr",
    "PLACE": "Pl",
    "BOULEVARD": "Blvd",
    "ROAD": "Rd",
    "PARKWAY": "Pkwy",
    "LANE": "Ln",
    "TERRACE": "Ter",
    "COURT": "Ct",
    "SQUARE": "Sq",
    "PLAZA": "Plz",
    "HIGHWAY": "Hwy",
    "EXPRESSWAY": "Expy",
}
_DIRECTIONS = {"WEST": "W", "EAST": "E", "NORTH": "N", "SOUTH": "S"}


def _ordinal(n: str) -> str:
    v = int(n)
    if 10 <= v % 100 <= 20:
        return f"{v}th"
    return f"{v}{({1: 'st', 2: 'nd', 3: 'rd'}).get(v % 10, 'th')}"


def display_name(lion_street: str) -> str:
    """LION street name to a short display name: 'WEST   86 STREET' -> 'W 86th St'."""
    words = lion_street.split()
    out = []
    for i, w in enumerate(words):
        nxt = words[i + 1] if i + 1 < len(words) else ""
        if w.isdigit():
            # Ordinal for numbered streets ('86 STREET'), not for e.g. 'ROUTE 9A'.
            out.append(_ordinal(w) if nxt in _SUFFIXES or nxt == "" else w)
        elif w in _DIRECTIONS and nxt.isdigit():  # 'WEST 86' but not 'WEST END'
            out.append(_DIRECTIONS[w])
        elif w in _SUFFIXES and i == len(words) - 1 and i > 0:
            out.append(_SUFFIXES[w])
        else:
            out.append(w.capitalize() if w.isalpha() else w.title())
    return " ".join(out)


def is_foot_path(lion_street: str, traffic_direction: str | None) -> bool:
    """True for a bike or foot path (see FOOT_PATH_NAME)."""
    return (traffic_direction or "").strip() == "P" and bool(FOOT_PATH_NAME.search(lion_street))


# ---------------------------------------------------------------------------
# Chaining segments into block-faces
# ---------------------------------------------------------------------------
@dataclass
class Segment:
    """One LION center-line segment (fields from the 'lion' layer)."""

    segment_id: str
    street: str  # LION Street, e.g. 'WEST   86 STREET'
    street_code: str  # LION StreetCode: borough digit + 5-digit DOF code
    node_from: str
    node_to: str
    points: list[Point]  # From -> To, NY State Plane feet (EPSG:2263)
    left_lo: int = 0  # FromLeft / ToLeft / FromRight / ToRight house numbers
    left_hi: int = 0
    right_lo: int = 0
    right_hi: int = 0
    width_ft: float | None = None  # StreetWidth_Min
    parking_lanes: int | None = None  # Number_Park_Lanes
    parkable: bool = True  # False for highways, ramps, park drives, paths: no curb parking
    # Middle line to outer curb (left, right of From -> To), from the roadbeds. Divided
    # streets only; None where no roadbed was found.
    outer_ft: tuple[float | None, float | None] = (None, None)


def curb_half_width(seg: Segment) -> float:
    """Distance from a segment's center line to its farther curb, in feet."""
    return max((d for d in seg.outer_ft if d is not None), default=half_width(seg.width_ft))


@dataclass
class _Edge:
    """One side of a segment, oriented so the curb is on the right."""

    seg: Segment
    lr: str  # 'L' or 'R' side in LION terms
    start: str
    end: str
    points: list[Point]
    houses: tuple[int, int]


@dataclass
class Blockface:
    blockface_id: str
    boro: int
    street_code: int
    street: str
    side: str
    from_street: str | None
    to_street: str | None
    from_street_codes: list[int]
    to_street_codes: list[int]
    low_house: int | None
    high_house: int | None
    parking_lanes: int | None
    length_ft: float
    segment_ids: list[str]
    centerline: list[Point]  # curb on the right, EPSG:2263
    curb: list[Point] = field(default_factory=list)  # offset and trimmed, EPSG:2263


# ---------------------------------------------------------------------------
# Divided streets: how far out the curbs are
# ---------------------------------------------------------------------------
def _sideways_hit(p: Point, normal: Point, a: Point, b: Point) -> float | None:
    """Signed distance from p along `normal` to the piece a-b, or None if the line
    misses it or the piece isn't roughly square to `normal`."""
    ex, ey = b[0] - a[0], b[1] - a[1]
    cross = normal[0] * ey - normal[1] * ex
    if abs(cross) < math.hypot(ex, ey) * math.sqrt(1 - MAX_ROADBED_SINE**2) or not cross:
        return None
    qx, qy = a[0] - p[0], a[1] - p[1]
    along = (qx * normal[1] - qy * normal[0]) / cross  # 0 at a, 1 at b
    if not -1e-9 <= along <= 1 + 1e-9:
        return None
    return (qx * ey - qy * ex) / cross


def add_outer_widths(segments: list[Segment], roadbeds: list[Segment]) -> None:
    """Set outer_ft on segments without a width, from the same street's roadbeds.

    LION has no ID linking a roadbed to its middle line, so look sideways from a few
    points and take the farthest roadbed edge on each side.
    """
    pieces: dict[str, list[tuple[Point, Point, float]]] = defaultdict(list)
    for r in roadbeds:
        for a, b in zip(r.points, r.points[1:], strict=False):
            pieces[r.street_code].append((a, b, half_width(r.width_ft)))
    for s in segments:
        if s.width_ft or s.street_code not in pieces:
            continue
        total = polyline_length(s.points)
        found: tuple[list[float], list[float]] = ([], [])  # left, right
        for share in ROADBED_SAMPLES:
            p, ahead = _cut(s.points, total * share)[:2]
            dx, dy = _direction(p, ahead)
            farthest = [0.0, 0.0]
            for a, b, half in pieces[s.street_code]:
                t = _sideways_hit(p, (dy, -dx), a, b)  # positive: to the right
                if t is not None and abs(t) <= MAX_ROADBED_FT:
                    side = int(t > 0)
                    farthest[side] = max(farthest[side], abs(t) + half)
            for side, dist in enumerate(farthest):
                if dist:
                    found[side].append(max(dist, half_width(None)))
        s.outer_ft = tuple(median(v) if v else None for v in found)


def _chain_offset(chain: list["_Edge"]) -> float:
    """Center line to curb for one block-face: the roadbeds' outer edge on a divided
    street (on the other side if this one has none), else half the street width."""
    for flip in (False, True):
        found = [
            (d, polyline_length(e.points))
            for e in chain
            if (d := e.seg.outer_ft[(e.lr == "R") != flip]) is not None
        ]
        if found:
            return _weighted_median(found)
    widths = [e.seg.width_ft for e in chain if e.seg.width_ft]
    return half_width(max(widths) if widths else None)


def _weighted_median(values: list[tuple[float, float]]) -> float:
    """The value at the halfway point of the total weight; values are (value, weight)."""
    ordered = sorted(values)
    half = sum(weight for _, weight in ordered) / 2
    running = accumulate(weight for _, weight in ordered)
    return next(v for (v, _), total in zip(ordered, running, strict=True) if total >= half)


# ---------------------------------------------------------------------------
# Building
# ---------------------------------------------------------------------------
def _edges(seg: Segment) -> list[_Edge]:
    # Walking From -> To, LION's right side is on the right; walking back, the left is.
    return [
        _Edge(seg, "R", seg.node_from, seg.node_to, seg.points, (seg.right_lo, seg.right_hi)),
        _Edge(seg, "L", seg.node_to, seg.node_from, seg.points[::-1], (seg.left_lo, seg.left_hi)),
    ]


def build_blockfaces(segments: list[Segment]) -> list[Blockface]:
    """Chain center-line segments into block-faces (see module docstring)."""
    # Where LION's center line forks (Broadway at W 72nd-74th and W 107th Sts), the fork
    # node ends the chain, leaving a few short pieces (6 on the UWS). G2 checked: the
    # ~33 ft slivers get no tickets and the longer ones are real block pieces, so they stay.
    segments = sorted(segments, key=lambda s: s.segment_id)
    node_codes: dict[str, set[str]] = defaultdict(set)
    degree: dict[tuple[str, str], int] = defaultdict(int)
    # node -> the streets leaving it: (street code, direction, half width)
    arms: dict[str, list[tuple[str, Point, float]]] = defaultdict(list)
    names: dict[str, dict[str, int]] = defaultdict(lambda: defaultdict(int))
    for s in segments:
        names[s.street_code][s.street] += 1
        for n in (s.node_from, s.node_to):
            node_codes[n].add(s.street_code)
            degree[(s.street_code, n)] += 1
        half = curb_half_width(s)
        arms[s.node_from].append((s.street_code, _direction(*s.points[:2]), half))
        arms[s.node_to].append((s.street_code, _direction(*s.points[:-3:-1]), half))

    def street_name(code: str) -> str:
        counts = names[code]
        return display_name(max(sorted(counts), key=lambda k: counts[k]))

    def is_break(code: str, node: str) -> bool:
        return len(node_codes[node]) > 1 or degree[(code, node)] != 2

    out_edges: dict[tuple[str, str], list[_Edge]] = defaultdict(list)
    all_edges: list[_Edge] = []
    for s in segments:
        if not s.parkable:
            continue
        for e in _edges(s):
            out_edges[(s.street_code, e.start)].append(e)
            all_edges.append(e)

    used: set[tuple[str, str]] = set()

    def walk(first: _Edge) -> list[_Edge]:
        chain = [first]
        used.add((first.seg.segment_id, first.lr))
        code = first.seg.street_code
        while not is_break(code, chain[-1].end):
            nxt = [
                e
                for e in out_edges[(code, chain[-1].end)]
                if e.seg is not chain[-1].seg and (e.seg.segment_id, e.lr) not in used
            ]
            if not nxt:
                break
            chain.append(nxt[0])
            used.add((nxt[0].seg.segment_id, nxt[0].lr))
        return chain

    chains = []
    # Chains that start at an intersection or dead end first; what's left are loops
    # with no intersection on them (e.g. a circular drive).
    for e in all_edges:
        if (e.seg.segment_id, e.lr) not in used and is_break(e.seg.street_code, e.start):
            chains.append(walk(e))
    for e in all_edges:
        if (e.seg.segment_id, e.lr) not in used:
            chains.append(walk(e))

    def cross(code: str, node: str) -> tuple[str | None, list[int]]:
        others = sorted(node_codes[node] - {code})
        label = " & ".join(street_name(c) for c in others[:2]) or None
        return label, [int(c[1:]) for c in others if c[1:].isdigit()]

    def end_trim(code: str, node: str, inward: Point, curb_side: Point, offset: float) -> float:
        """How far a curb stops short of `node`: clear of every cross street there, or by
        its own offset where there is none (dead end, fork, or a change of name)."""
        trims = [
            clearance_trim(inward, curb_side, offset, direction, half)
            for c, direction, half in arms[node]
            if c != code
        ]
        fallback = min(offset, MAX_OFFSET_FT)
        return max((t for t in trims if t is not None), default=fallback)

    result = []
    for chain in chains:
        first = chain[0]
        code = first.seg.street_code
        pts: list[Point] = []
        for e in chain:
            pts.extend(e.points if not pts else e.points[1:])
        houses = [h for e in chain for h in e.houses if h]
        lanes = [e.seg.parking_lanes for e in chain if e.seg.parking_lanes is not None]
        from_name, from_codes = cross(code, first.start)
        to_name, to_codes = cross(code, chain[-1].end)
        result.append(
            Blockface(
                blockface_id=f"{first.seg.segment_id}{first.lr}",
                boro=int(code[0]),
                street_code=int(code[1:]),
                street=street_name(code),
                side=compass_side(pts),
                from_street=from_name,
                to_street=to_name,
                from_street_codes=from_codes,
                to_street_codes=to_codes,
                low_house=min(houses) if houses else None,
                high_house=max(houses) if houses else None,
                parking_lanes=max(lanes) if lanes else None,
                length_ft=polyline_length(pts),
                segment_ids=[e.seg.segment_id for e in chain],
                centerline=pts,
            )
        )
        offset = _chain_offset(chain)
        longest = result[-1].length_ft * MAX_TRIM_SHARE
        # Directions from each corner into the block; the curb is right of travel.
        head, tail = _direction(*pts[:2]), _direction(*pts[:-3:-1])
        start = end_trim(code, first.start, head, (head[1], -head[0]), offset)
        end = end_trim(code, chain[-1].end, tail, (-tail[1], tail[0]), offset)
        result[-1].curb = trim_polyline(
            offset_polyline(pts, offset), min(start, longest), min(end, longest)
        )
    for face, curb in zip(result, uncross_curbs([f.curb for f in result]), strict=True):
        face.curb = curb
    return result


# ---------------------------------------------------------------------------
# Reading LION and writing the output
# ---------------------------------------------------------------------------
def _connect() -> duckdb.DuckDBPyConnection:
    con = duckdb.connect()
    con.sql("install spatial; load spatial")
    return con


def _precinct_bbox_2263(
    con: duckdb.DuckDBPyConnection, precincts: tuple[int, ...], margin_ft: float = 2000
) -> tuple[float, float, float, float]:
    """Bounding box of the chosen precincts in NY State Plane feet, plus a margin."""
    plist = ", ".join(str(p) for p in precincts)
    x0, y0, x1, y1 = con.sql(
        f"""
        with g as (
            select st_transform(geom, 'EPSG:4326', 'EPSG:2263', always_xy := true) as geom
            from st_read('{PRECINCTS_FILE.as_posix()}')
            where precinct::int in ({plist})
        )
        select min(st_xmin(geom)), min(st_ymin(geom)), max(st_xmax(geom)), max(st_ymax(geom))
        from g
        """
    ).fetchall()[0]
    return (x0 - margin_ft, y0 - margin_ft, x1 + margin_ft, y1 + margin_ft)


def read_segments(
    con: duckdb.DuckDBPyConnection,
    gdb: Path,
    bbox: tuple[float, float, float, float] | None = None,
    layers: tuple[str, ...] = CENTERLINE_LAYERS,
) -> list[Segment]:
    """Street segments from LION's chosen RB_Layers, one row per SegmentID."""
    where = ""
    if bbox:
        x0, y0, x1, y1 = bbox
        where = (
            f"and least(XFrom, XTo) <= {x1} and greatest(XFrom, XTo) >= {x0} "
            f"and least(YFrom, YTo) <= {y1} and greatest(YFrom, YTo) >= {y0}"
        )
    ft = ", ".join(f"'{t}'" for t in STREET_FEATURE_TYPES)
    rb = ", ".join(f"'{t}'" for t in layers)
    nonroad = ", ".join(f"'{t}'" for t in NON_ROAD_TYPES)
    curb = ", ".join(f"'{t}'" for t in CURB_ROAD_TYPES)
    nonped = ", ".join(f"'{t}'" for t in NO_CURB_NONPED)
    # keep_wkb: LION has curved geometries DuckDB can't parse; wkb_to_points handles them.
    # A segment can appear several times (extra rows for special addresses); prefer the
    # row without a SpecAddr flag.
    rows = con.sql(
        f"""
        select distinct on (SegmentID)
            SegmentID, Street, StreetCode, NodeIDFrom, NodeIDTo, SHAPE,
            FromLeft, ToLeft, FromRight, ToRight, StreetWidth_Min,
            try_cast(trim(Number_Park_Lanes) as integer),
            trim(RW_TYPE) in ({curb}) and NonPed not in ({nonped}), TrafDir
        from st_read('{gdb.as_posix()}', layer='lion', keep_wkb=true)
        where FeatureTyp in ({ft}) and RB_Layer in ({rb}) and trim(RW_TYPE) not in ({nonroad})
            and trim(StreetCode) <> '' and SHAPE is not null {where}
        order by SegmentID, trim(SpecAddr) <> '', OBJECTID
        """
    ).fetchall()
    segments = []
    for r in rows:
        pts = wkb_to_points(bytes(r[5]))
        if len(pts) < 2:
            continue
        lo_l, hi_l, lo_r, hi_r = (int(v or 0) for v in r[6:10])
        segments.append(
            Segment(
                segment_id=r[0].strip(),
                street=" ".join(r[1].split()),
                street_code=r[2].strip(),
                node_from=r[3].strip(),
                node_to=r[4].strip(),
                points=pts,
                left_lo=min(lo_l, hi_l),
                left_hi=max(lo_l, hi_l),
                right_lo=min(lo_r, hi_r),
                right_hi=max(lo_r, hi_r),
                width_ft=r[10],
                parking_lanes=r[11],
                parkable=bool(r[12]) and not is_foot_path(r[1], r[13]),
            )
        )
    return segments


def _wkt(pts: list[Point]) -> str:
    return "LINESTRING(" + ", ".join(f"{x:.2f} {y:.2f}" for x, y in pts) + ")"


def build(
    precincts: tuple[int, ...] | None = config.PILOT_PRECINCTS,
    release: str = LION_RELEASE,
    out_dir: Path = OUT_DIR,
) -> Path:
    """Build block-faces for the given precincts (None: citywide). Returns the Parquet path."""
    gdb = download_lion(release)
    download_precincts()
    con = _connect()
    bbox = _precinct_bbox_2263(con, precincts) if precincts else None
    segments = read_segments(con, gdb, bbox)
    print(f"  {len(segments):,} LION street segments", flush=True)
    roadbeds = read_segments(con, gdb, bbox, ROADBED_LAYERS)
    add_outer_widths(segments, [r for r in roadbeds if r.parkable])
    blockfaces = build_blockfaces(segments)
    print(f"  {len(blockfaces):,} block-faces before the precinct filter", flush=True)

    con.sql(
        "create table bf (blockface_id varchar, boro smallint, street_code integer, "
        "street varchar, side varchar, from_street varchar, to_street varchar, "
        "from_street_codes integer[], to_street_codes integer[], low_house integer, "
        "high_house integer, parking_lanes smallint, length_ft double, "
        "segment_ids varchar[], wkt varchar)"
    )
    con.executemany(
        "insert into bf values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [
            (
                b.blockface_id,
                b.boro,
                b.street_code,
                b.street,
                b.side,
                b.from_street,
                b.to_street,
                b.from_street_codes,
                b.to_street_codes,
                b.low_house,
                b.high_house,
                b.parking_lanes,
                round(b.length_ft, 1),
                b.segment_ids,
                _wkt(b.curb),
            )
            for b in blockfaces
        ],
    )
    # Keep both sides of every block with at least one side in the chosen precincts.
    # Precinct lines run down the middle of streets, so on a boundary street (Central
    # Park West, W 59th St, W 110th St) the far side's curb is in the next precinct,
    # but tickets there are still filed under the pilot precincts.
    pfilter = ""
    if precincts:
        plist = ", ".join(str(p) for p in precincts)
        pfilter = f"""
        qualify bool_or(precinct in ({plist}))
            over (partition by list_sort(segment_ids))
        """
    con.sql(
        f"""
        create table result as
        with g as (
            select * exclude (wkt),
                st_transform(st_geomfromtext(wkt), 'EPSG:2263', 'EPSG:4326',
                             always_xy := true) as geometry
            from bf
        ),
        p as (
            select precinct::smallint as precinct, geom
            from st_read('{PRECINCTS_FILE.as_posix()}')
        )
        select {", ".join(BLOCKFACE_COLUMNS)}
        from (
            select g.*, p.precinct
            from g left join p
                on st_intersects(p.geom, st_lineinterpolatepoint(g.geometry, 0.5))
            qualify row_number() over (partition by g.blockface_id order by p.precinct) = 1
        )
        {pfilter}
        order by blockface_id
        """
    )
    out_dir.mkdir(parents=True, exist_ok=True)
    parquet = out_dir / "blockfaces.parquet"
    con.sql(f"copy result to '{parquet.as_posix()}' (format parquet, compression zstd)")
    _write_geojson(con, out_dir / "blockfaces.geojson")
    return parquet


def _write_geojson(con: duckdb.DuckDBPyConnection, path: Path) -> None:
    rel = con.sql("select * exclude (geometry), st_asgeojson(geometry) as gj from result")
    cols = rel.columns
    features = []
    for row in rel.fetchall():
        props = dict(zip(cols, row, strict=True))
        geom = json.loads(props.pop("gj"))
        geom["coordinates"] = [[round(x, 6), round(y, 6)] for x, y in geom["coordinates"]]
        features.append({"type": "Feature", "properties": props, "geometry": geom})
    path.write_text(json.dumps({"type": "FeatureCollection", "features": features}))


def summarize(parquet: Path) -> None:
    con = _connect()
    t = f"read_parquet('{parquet.as_posix()}')"
    n, streets, no_house, no_cross, km = con.sql(
        f"""
        select count(*), count(distinct street_code),
            count(*) filter (where low_house is null),
            count(*) filter (where len(from_street_codes) = 0 or len(to_street_codes) = 0),
            sum(length_ft) * 0.0003048
        from {t}
        """
    ).fetchall()[0]
    print(f"  {n:,} block-faces on {streets} streets, {km:.0f} km of curb")
    print(f"  {no_house:,} without house numbers, {no_cross:,} with a dead end or no cross street")
    for row in con.sql(
        f"select precinct, side, count(*) from {t} group by all order by all"
    ).fetchall():
        print(f"    precinct {row[0]} side {row[1]}: {row[2]:,}")


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument(
        "--precincts",
        nargs="*",
        type=int,
        default=list(config.PILOT_PRECINCTS),
        help="NYPD precincts to keep (default: pilot area). Pass --precincts with no "
        "values for citywide.",
    )
    parser.add_argument("--release", default=LION_RELEASE, help="LION release, e.g. 26d")
    args = parser.parse_args(argv)
    precincts = tuple(args.precincts) or None
    print(f"Block-faces from LION {args.release} ({precincts or 'citywide'})")
    parquet = build(precincts, args.release)
    print(f"  wrote {parquet}")
    summarize(parquet)


if __name__ == "__main__":
    main()
