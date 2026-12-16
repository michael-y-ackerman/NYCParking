"""Turn risk output (contract 2 in schema.py) into PMTiles map tiles with tippecanoe.

Usage (from pipeline/; Docker Desktop must be running):
    .venv/Scripts/python -m nycparking.tiles                        # the model's output
    .venv/Scripts/python -m nycparking.tiles --sample               # the fake sample
    .venv/Scripts/python -m nycparking.tiles --input path/to/risk.geojson

Reads a GeoJSON FeatureCollection of block-faces in the risk contract format, checks it,
and writes data/tiles/risk.pmtiles (source layer "blockfaces"). The web dev server serves
data/tiles at /tiles/*; production will serve the file from R2.

The file's metadata also gets the covered area's outline (schema.RISK_COVERAGE_KEY, W15),
computed here from the block-faces with DuckDB's spatial extension.

tippecanoe runs in Docker. The image is built once from tippecanoe's GitHub release
(TIPPECANOE_VERSION) and reused. Tiles exist at one zoom, schema.RISK_TILE_ZOOM (C3): the
map stretches them when zoomed in further and shows no curbs when zoomed out past it.
Citywide, a lower zoom would put thousands of curbs in one tile. Every feature and every
property is kept (no dropping, no tile size limit): the web app needs every curb and its
packed hourly values to recolor by hour.

After building, the result is checked without decoding all of it (that doesn't fit in
memory citywide): the file's header and its feature count, and every feature of a sample
of tiles (check_tiles).
"""

import argparse
import gzip
import json
import math
import os
import random
import struct
import subprocess
from pathlib import Path

import duckdb

from nycparking import config, schema

# Written by the risk model (`python -m nycparking.model`, M1: model.OUT_FILE).
DEFAULT_INPUT = config.PROCESSED_DIR / "risk" / "risk.geojson"
# FAKE risk in the same format (`python -m nycparking.sample_risk`).
SAMPLE_INPUT = config.REPO_ROOT / "web" / "public" / "sample" / "risk-sample.geojson"
DEFAULT_OUTPUT = config.TILES_DIR / "risk.pmtiles"

TIPPECANOE_VERSION = "2.79.0"
TIPPECANOE_IMAGE = f"nycparking-tippecanoe:{TIPPECANOE_VERSION}"
TIPPECANOE_SOURCE = f"https://github.com/felt/tippecanoe.git#{TIPPECANOE_VERSION}"

# One zoom only (see the module docstring). At zoom 14 one tile unit is about 0.5 m,
# plenty for curb lines; a dense Manhattan tile holds ~700 curbs, ~85 KB.
MIN_ZOOM = MAX_ZOOM = schema.RISK_TILE_ZOOM

ALL_PROPERTIES = frozenset(schema.RISK_PROPERTIES)
SIDES = ("N", "S", "E", "W")

# check_tiles: block-faces drawn at random (fixed seed), and at most this many of their
# tiles decoded. Each decoded tile is checked whole, every feature in it.
CHECK_SAMPLE = 200
CHECK_MAX_TILES = 20
# Coverage outline: points dropped if within this of the simplified line (NY State Plane
# feet), and decimals kept (5 is about 1 m).
OUTLINE_SIMPLIFY_FT = 30
OUTLINE_DECIMALS = 5
FEET_PER_METER = 3.280833
# Printed after each tile by decode_command.
DECODE_END = "@@END-OF-TILE@@"


class RiskInputError(ValueError):
    """The input isn't valid risk output (contract 2)."""


class DockerError(RuntimeError):
    """Docker isn't available, or tippecanoe failed."""


# ---------------------------------------------------------------------------
# Input checks (no Docker needed)
# ---------------------------------------------------------------------------


def validate_risk(data: dict) -> dict[str, dict]:
    """Check a risk GeoJSON against contract 2.

    Returns {block-face ID: its properties, minus null values}: what the tiles should hold.
    Vector tiles can't store null, so a null property (e.g. no cross street at a dead end)
    is simply absent from the tile; the map reads both the same way.
    Raises RiskInputError listing the first few problems.
    """
    if not isinstance(data, dict) or data.get("type") != "FeatureCollection":
        raise RiskInputError("input is not a GeoJSON FeatureCollection")
    features = data.get("features")
    if not isinstance(features, list) or not features:
        raise RiskInputError("input has no features")

    problems: list[str] = []
    expected: dict[str, dict] = {}
    for i, f in enumerate(features):
        props = (f or {}).get("properties") or {}
        where = f"feature {i} ({props.get('id', 'no id')})"
        geom = (f or {}).get("geometry") or {}
        if geom.get("type") not in ("LineString", "MultiLineString"):
            problems.append(f"{where}: geometry is {geom.get('type')}, expected a LineString")
        missing = sorted(ALL_PROPERTIES - props.keys())
        if missing:
            problems.append(
                f"{where}: missing {', '.join(missing[:5])}" + ("..." * (len(missing) > 5))
            )
        fid = props.get("id")
        if not isinstance(fid, str) or not fid:
            problems.append(f"{where}: id must be a non-empty string")
        elif fid in expected:
            problems.append(f"{where}: duplicate id")
        else:
            expected[fid] = {k: v for k, v in props.items() if v is not None}
        for k in ("street", "from_street", "to_street"):
            if k in props and not isinstance(props[k], str | None):
                problems.append(f"{where}: {k} must be a string or null")
        if "side" in props and props["side"] not in SIDES:
            problems.append(f"{where}: side {props['side']!r} is not N/S/E/W")
        if "conf" in props and props["conf"] not in (0, 1, 2):
            problems.append(f"{where}: conf {props['conf']!r} is not 0, 1 or 2")
        if "h" in props:
            try:
                schema.unpack_hourly(props["h"])
            except (TypeError, ValueError) as e:
                problems.append(f"{where}: h is not {schema.HOURS_PER_WEEK} risk levels ({e})")
        if len(problems) >= 10:
            break
    if problems:
        raise RiskInputError("invalid risk input:\n  " + "\n  ".join(problems))
    return expected


# ---------------------------------------------------------------------------
# Coverage outline (no Docker needed)
# ---------------------------------------------------------------------------


def coverage_outline(
    input_path: Path,
    radius_m: float = schema.COVERAGE_RADIUS_M,
    min_hole_m2: float = schema.COVERAGE_MIN_HOLE_M2,
) -> dict:
    """The area within `radius_m` of the block-faces in a risk GeoJSON file.

    Returns a GeoJSON MultiPolygon. Holes smaller than `min_hole_m2` are filled.
    """
    con = duckdb.connect()
    con.sql("install spatial; load spatial")
    path = Path(input_path).as_posix().replace("'", "''")
    # Buffered in NY State Plane (feet), where distances are true.
    (text,) = con.sql(
        f"""
        with outline as (
            select st_union_agg(st_buffer(
                st_transform(geom, 'EPSG:4326', 'EPSG:2263', always_xy := true),
                {radius_m * FEET_PER_METER}, 4)) as g
            from st_read('{path}')
        )
        select st_asgeojson(st_simplifypreservetopology(g, {OUTLINE_SIMPLIFY_FT})) from outline
        """
    ).fetchall()[0]
    shape = json.loads(text)
    polygons = shape["coordinates"] if shape["type"] == "MultiPolygon" else [shape["coordinates"]]
    min_hole_ft2 = min_hole_m2 * FEET_PER_METER**2
    kept = [
        [outer, *(h for h in holes if _ring_area(h) >= min_hole_ft2)] for outer, *holes in polygons
    ]
    return {"type": "MultiPolygon", "coordinates": _to_lonlat(con, kept)}


def _ring_area(ring: list) -> float:
    """Area inside a closed ring, in the square of its coordinates' unit (shoelace)."""
    x0, y0 = ring[0][:2]
    total = sum(
        (a[0] - x0) * (b[1] - y0) - (b[0] - x0) * (a[1] - y0)
        for a, b in zip(ring, ring[1:], strict=False)
    )
    return abs(total) / 2


def _to_lonlat(con: duckdb.DuckDBPyConnection, polygons: list) -> list:
    """MultiPolygon coordinates from NY State Plane feet to rounded [lon, lat]."""
    shape = json.dumps({"type": "MultiPolygon", "coordinates": polygons})
    (text,) = con.execute(
        """select st_asgeojson(st_transform(
            st_geomfromgeojson(?), 'EPSG:2263', 'EPSG:4326', always_xy := true))""",
        [shape],
    ).fetchall()[0]
    return [
        [[[round(v, OUTLINE_DECIMALS) for v in point] for point in ring] for ring in polygon]
        for polygon in json.loads(text)["coordinates"]
    ]


# ---------------------------------------------------------------------------
# Docker commands
# ---------------------------------------------------------------------------


def _as_me() -> list[str]:
    """Run the container as this user on Linux, so its output files aren't owned by root
    (add_metadata rewrites them). Docker Desktop on Windows does this by itself."""
    return [f"--user={os.getuid()}:{os.getgid()}"] if hasattr(os, "getuid") else []


def tippecanoe_command(
    input_path: Path,
    output_path: Path,
    image: str = TIPPECANOE_IMAGE,
    min_zoom: int = MIN_ZOOM,
    max_zoom: int = MAX_ZOOM,
    layer: str = schema.RISK_SOURCE_LAYER,
    name: str = "NYC parking ticket risk",
) -> list[str]:
    """The `docker run ... tippecanoe ...` command that tiles `input_path` into `output_path`.

    The input's folder is mounted read-only at /in and the output's folder at /out.
    `layer` is the source layer the map reads, `name` the file's title.
    """
    input_path, output_path = Path(input_path).resolve(), Path(output_path).resolve()
    if output_path.suffix != ".pmtiles":
        raise ValueError(f"output must be a .pmtiles file: {output_path}")
    return [
        "docker",
        "run",
        "--rm",
        *_as_me(),
        "-v",
        f"{input_path.parent}:/in:ro",
        "-v",
        f"{output_path.parent}:/out",
        image,
        "tippecanoe",
        f"--output=/out/{output_path.name}",
        "--force",  # replace an existing file
        f"--layer={layer}",
        f"--name={name}",
        "--attribution=NYC Open Data, NYC Department of City Planning (LION)",
        f"--minimum-zoom={min_zoom}",
        f"--maximum-zoom={max_zoom}",
        # Keep every block-face at every zoom: no thinning, no size-based dropping.
        "--drop-rate=1",
        f"--base-zoom={min_zoom}",
        "--no-feature-limit",
        "--no-tile-size-limit",
        "--quiet",
        f"/in/{input_path.name}",
    ]


def decode_command(
    pmtiles_path: Path, tiles: list[tuple[int, int, int]], image: str = TIPPECANOE_IMAGE
) -> list[str]:
    """The command that prints each of `tiles` (zoom, x, y) as GeoJSON (tippecanoe-decode).

    One container for all of them: each tile's output is followed by a line DECODE_END.
    A tile that doesn't exist prints nothing.
    """
    pmtiles_path = Path(pmtiles_path).resolve()
    script = (
        'f=$1; shift; while [ $# -gt 0 ]; do tippecanoe-decode "$f" $1 $2 $3 || exit 1; '
        f'echo; echo "{DECODE_END}"; shift 3; done'
    )
    return [
        "docker",
        "run",
        "--rm",
        "-v",
        f"{pmtiles_path.parent}:/tiles:ro",
        image,
        "sh",
        "-c",
        script,
        "sh",
        f"/tiles/{pmtiles_path.name}",
        *(str(v) for t in tiles for v in t),
    ]


def _run(cmd: list[str], what: str) -> str:
    try:
        result = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8")
    except FileNotFoundError as e:
        raise DockerError("Docker isn't installed or isn't on the PATH") from e
    if result.returncode != 0:
        raise DockerError(f"{what} failed:\n{result.stderr.strip()}")
    return result.stdout


def docker_available() -> bool:
    """True if the Docker daemon answers (Docker Desktop is running)."""
    try:
        return subprocess.run(["docker", "info"], capture_output=True).returncode == 0
    except FileNotFoundError:
        return False


def ensure_image(image: str = TIPPECANOE_IMAGE) -> None:
    """Build the tippecanoe image from its GitHub release unless it already exists."""
    if not docker_available():
        raise DockerError("Docker isn't running. Start Docker Desktop and try again.")
    exists = subprocess.run(["docker", "image", "inspect", image], capture_output=True)
    if exists.returncode != 0:
        print(f"building {image} from {TIPPECANOE_SOURCE} (a few minutes, once)...")
        _run(["docker", "build", "-t", image, TIPPECANOE_SOURCE], "docker build")


# ---------------------------------------------------------------------------
# Build and check
# ---------------------------------------------------------------------------


def compare_decoded(
    decoded: dict, expected: dict[str, dict], layer: str = schema.RISK_SOURCE_LAYER
) -> tuple[set[str], int]:
    """Compare tippecanoe-decode output with the input.

    `decoded` is one tile (FeatureCollection of layers) or several (a FeatureCollection of
    those). Returns the block-face IDs found in `layer`, and how many features there don't
    carry exactly the input's properties and values. A block-face crossing a tile edge
    appears in both tiles, so IDs are deduplicated.
    """
    ids: set[str] = set()
    different = 0
    for fc in _layers(decoded):
        if fc.get("properties", {}).get("layer") != layer:
            continue
        for f in fc.get("features", []):
            props = f.get("properties", {})
            ids.add(props.get("id"))
            if props != expected.get(props.get("id")):
                different += 1
    return ids, different


def _layers(decoded: dict):
    """The layer FeatureCollections inside decoded tile output (one tile or several)."""
    for item in decoded.get("features", []):
        if "layer" in item.get("properties", {}):
            yield item
        else:
            yield from _layers(item)


def tile_of(lon: float, lat: float, zoom: int) -> tuple[int, int, int]:
    """The (zoom, x, y) web-map tile holding a point."""
    n = 2**zoom
    x = int((lon + 180) / 360 * n)
    y = int((1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n)
    return zoom, min(max(x, 0), n - 1), min(max(y, 0), n - 1)


def first_point(geometry: dict) -> tuple[float, float]:
    """A LineString's (or MultiLineString's) first coordinate."""
    coords = geometry["coordinates"]
    if geometry["type"] == "MultiLineString":
        coords = coords[0]
    return coords[0][0], coords[0][1]


def sample_tiles(
    points: dict[str, tuple[float, float]],
    zoom: int = MAX_ZOOM,
    sample: int = CHECK_SAMPLE,
    max_tiles: int = CHECK_MAX_TILES,
    seed: int = 0,
) -> dict[tuple[int, int, int], list[str]]:
    """Tiles to decode in check_tiles: {tile: the sampled block-face IDs that must be in it}.

    `points` is {block-face ID: a point on it}. The same input always gives the same tiles.
    """
    ids = random.Random(seed).sample(sorted(points), min(sample, len(points)))
    chosen: dict[tuple[int, int, int], list[str]] = {}
    for fid in ids:
        tile = tile_of(*points[fid], zoom)
        if tile in chosen:
            chosen[tile].append(fid)
        elif len(chosen) < max_tiles:
            chosen[tile] = [fid]
    return chosen


def read_header(pmtiles_path: Path) -> dict:
    """A PMTiles (v3) file's zooms, tile type and metadata JSON, without other tools."""
    with Path(pmtiles_path).open("rb") as f:
        head = f.read(127)
        if len(head) < 127 or head[:7] != b"PMTiles" or head[7] != 3:
            raise DockerError(f"{pmtiles_path} is not a PMTiles v3 file")
        meta_offset, meta_length = struct.unpack("<QQ", head[24:40])
        f.seek(meta_offset)
        meta = f.read(meta_length)
    if head[97] == 2:  # internal compression: gzip
        meta = gzip.decompress(meta)
    return {
        "tile_type": head[99],  # 1 = vector tiles (MVT)
        "min_zoom": head[100],
        "max_zoom": head[101],
        "metadata": json.loads(meta),
    }


def add_metadata(pmtiles_path: Path, extra: dict) -> None:
    """Add keys to a PMTiles (v3) file's metadata JSON, rewriting the file.

    tippecanoe has no option for this. The sections are written back in the usual order
    (header, root directory, metadata, leaf directories, tiles) with the header's offsets
    updated; directory entries are relative to their section, so they stay valid.
    """
    pmtiles_path = Path(pmtiles_path)
    data = pmtiles_path.read_bytes()
    header = bytearray(data[:127])
    # (offset, length) of root directory, metadata, leaf directories, tile data.
    values = struct.unpack("<8Q", header[8:72])
    sections = [data[o : o + n] for o, n in zip(values[::2], values[1::2], strict=True)]
    gzipped = header[97] == 2  # internal compression
    meta = json.loads(gzip.decompress(sections[1]) if gzipped else sections[1])
    meta.update(extra)
    encoded = json.dumps(meta, separators=(",", ":")).encode()
    sections[1] = gzip.compress(encoded, mtime=0) if gzipped else encoded
    offset = len(header)
    for i, section in enumerate(sections):
        struct.pack_into("<QQ", header, 8 + 16 * i, offset, len(section))
        offset += len(section)
    pmtiles_path.write_bytes(bytes(header) + b"".join(sections))


def check_tiles(
    pmtiles_path: Path,
    expected: dict[str, dict],
    points: dict[str, tuple[float, float]],
    layer: str = schema.RISK_SOURCE_LAYER,
    image: str = TIPPECANOE_IMAGE,
) -> dict[str, int]:
    """Check the built tiles against the input, without decoding all of them.

    1. The header: vector tiles at MIN_ZOOM to MAX_ZOOM, and tippecanoe's own count of
       the features it read (metadata tilestats) equals the input's.
    2. A sample (sample_tiles): each sampled block-face is in the tile holding its first
       point, and every feature in those tiles carries exactly the input's properties.

    `expected` is what validate_risk returns; `points` gives a point on each block-face.
    Returns {"tiles": tiles decoded, "features": features in them}.
    Raises DockerError if anything is missing or changed.
    """
    head = read_header(pmtiles_path)
    if (head["tile_type"], head["min_zoom"], head["max_zoom"]) != (1, MIN_ZOOM, MAX_ZOOM):
        raise DockerError(
            f"expected vector tiles at zooms {MIN_ZOOM}-{MAX_ZOOM}, got type "
            f"{head['tile_type']} at {head['min_zoom']}-{head['max_zoom']}"
        )
    stats = head["metadata"].get("tilestats", {}).get("layers", [])
    count = next((s.get("count") for s in stats if s.get("layer") == layer), None)
    if count != len(expected):
        raise DockerError(f"tiles hold {count} features in {layer!r}, input has {len(expected)}")

    sample = sample_tiles(points)
    out = _run(decode_command(pmtiles_path, list(sample), image), "tippecanoe-decode")
    chunks = out.split(DECODE_END)[: len(sample)]
    found = 0
    for (tile, must_have), chunk in zip(sample.items(), chunks, strict=True):
        decoded = json.loads(chunk) if chunk.strip() else {}
        ids, different = compare_decoded(decoded, expected, layer)
        missing = set(must_have) - ids
        if missing or different:
            raise DockerError(
                f"tile {tile}: {len(missing)} block-faces missing (e.g. {sorted(missing)[:3]}), "
                f"{different} features with missing or changed properties"
            )
        found += len(ids)
    return {"tiles": len(sample), "features": found}


def build_tiles(
    input_path: Path = DEFAULT_INPUT,
    output_path: Path = DEFAULT_OUTPUT,
    image: str = TIPPECANOE_IMAGE,
    check: bool = True,
) -> dict[str, int]:
    """Validate the risk GeoJSON, tile it, add the coverage outline, and (by default) check.

    Returns what check_tiles found (empty if check=False).
    """
    input_path, output_path = Path(input_path), Path(output_path)
    data = json.loads(input_path.read_text(encoding="utf-8"))
    expected = validate_risk(data)
    ensure_image(image)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    _run(tippecanoe_command(input_path, output_path, image), "tippecanoe")
    add_metadata(output_path, {schema.RISK_COVERAGE_KEY: coverage_outline(input_path)})
    if not check:
        return {}
    points = {f["properties"]["id"]: first_point(f["geometry"]) for f in data["features"]}
    return check_tiles(output_path, expected, points, image=image)


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    source = parser.add_mutually_exclusive_group()
    source.add_argument(
        "--input",
        type=Path,
        default=DEFAULT_INPUT,
        help="risk GeoJSON in the contract format (default: the model's output)",
    )
    source.add_argument("--sample", action="store_true", help="tile the fake sample instead")
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT, help="PMTiles file")
    parser.add_argument("--no-check", action="store_true", help="skip decoding the result")
    args = parser.parse_args(argv)
    if args.sample:
        args.input = SAMPLE_INPUT
    if not args.input.exists():
        raise SystemExit(
            f"error: {args.input} not found. Run `python -m nycparking.model` first, "
            "or use --sample for the fake data."
        )
    try:
        found = build_tiles(args.input, args.output, check=not args.no_check)
    except (RiskInputError, DockerError) as e:
        raise SystemExit(f"error: {e}") from e
    size = args.output.stat().st_size
    print(f"wrote {args.output} ({size / 1024:,.0f} KB) from {args.input}")
    if found:
        print(
            f"checked: feature count, and all {found['features']:,} block-faces in "
            f"{found['tiles']} sampled tiles with all their properties"
        )


if __name__ == "__main__":
    main()
