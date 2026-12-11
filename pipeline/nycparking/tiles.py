"""Turn risk output (contract 2 in schema.py) into PMTiles map tiles with tippecanoe.

Usage (from pipeline/; Docker Desktop must be running):
    .venv/Scripts/python -m nycparking.tiles                        # the model's output
    .venv/Scripts/python -m nycparking.tiles --sample               # the fake sample
    .venv/Scripts/python -m nycparking.tiles --input path/to/risk.geojson

Reads a GeoJSON FeatureCollection of block-faces in the risk contract format, checks it,
and writes data/tiles/risk.pmtiles (source layer "blockfaces"). The web dev server serves
data/tiles at /tiles/*; production will serve the file from R2.

tippecanoe runs in Docker. The image is built once from tippecanoe's GitHub release
(TIPPECANOE_VERSION) and reused. Tiles cover zooms MIN_ZOOM to MAX_ZOOM; the map stretches
the MAX_ZOOM tiles when zoomed in further. Every feature and every property is kept at
every zoom (no dropping, no tile size limit): the pilot area is small enough, and the web
app needs all 168 hourly values to recolor by hour. After building, the tiles are decoded
again to check that nothing was lost.
"""

import argparse
import json
import math
import subprocess
from pathlib import Path

from nycparking import config, schema

# Written by the risk model (`python -m nycparking.model`, M1: model.OUT_FILE).
DEFAULT_INPUT = config.PROCESSED_DIR / "risk" / "risk.geojson"
# FAKE risk in the same format (`python -m nycparking.sample_risk`).
SAMPLE_INPUT = config.REPO_ROOT / "web" / "public" / "sample" / "risk-sample.geojson"
DEFAULT_OUTPUT = config.TILES_DIR / "risk.pmtiles"

TIPPECANOE_VERSION = "2.79.0"
TIPPECANOE_IMAGE = f"nycparking-tippecanoe:{TIPPECANOE_VERSION}"
TIPPECANOE_SOURCE = f"https://github.com/felt/tippecanoe.git#{TIPPECANOE_VERSION}"

# The web map can't zoom out past 11 (web/src/main.ts minZoom), so tiles start there.
MIN_ZOOM = 11
# Zoomed in past 14 the map stretches the zoom-14 tiles, so zooming in loads nothing new.
# At zoom 14 one tile unit is about 0.5 m, plenty for curb lines.
MAX_ZOOM = 14

FIXED_PROPERTIES = tuple(k for k in schema.RISK_PROPERTIES if k != "h{n}")
HOURLY_PROPERTIES = tuple(f"h{n}" for n in range(schema.HOURS_PER_WEEK))
ALL_PROPERTIES = frozenset(FIXED_PROPERTIES + HOURLY_PROPERTIES)
SIDES = ("N", "S", "E", "W")


class RiskInputError(ValueError):
    """The input isn't valid risk output (contract 2)."""


class DockerError(RuntimeError):
    """Docker isn't available, or tippecanoe failed."""


# ---------------------------------------------------------------------------
# Input checks (no Docker needed)
# ---------------------------------------------------------------------------


def _is_number(v: object) -> bool:
    return isinstance(v, int | float) and not isinstance(v, bool) and math.isfinite(v)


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
        bad = [h for h in HOURLY_PROPERTIES if h in props and not _valid_probability(props[h])]
        if bad:
            problems.append(f"{where}: {', '.join(bad[:5])} not a number between 0 and 1")
        if len(problems) >= 10:
            break
    if problems:
        raise RiskInputError("invalid risk input:\n  " + "\n  ".join(problems))
    return expected


def _valid_probability(v: object) -> bool:
    return _is_number(v) and 0 <= v <= 1


# ---------------------------------------------------------------------------
# Docker commands
# ---------------------------------------------------------------------------


def tippecanoe_command(
    input_path: Path,
    output_path: Path,
    image: str = TIPPECANOE_IMAGE,
    min_zoom: int = MIN_ZOOM,
    max_zoom: int = MAX_ZOOM,
) -> list[str]:
    """The `docker run ... tippecanoe ...` command that tiles `input_path` into `output_path`.

    The input's folder is mounted read-only at /in and the output's folder at /out.
    """
    input_path, output_path = Path(input_path).resolve(), Path(output_path).resolve()
    if output_path.suffix != ".pmtiles":
        raise ValueError(f"output must be a .pmtiles file: {output_path}")
    return [
        "docker",
        "run",
        "--rm",
        "-v",
        f"{input_path.parent}:/in:ro",
        "-v",
        f"{output_path.parent}:/out",
        image,
        "tippecanoe",
        f"--output=/out/{output_path.name}",
        "--force",  # replace an existing file
        f"--layer={schema.RISK_SOURCE_LAYER}",
        "--name=NYC parking ticket risk",
        "--attribution=NYC Open Data, NYC Department of City Planning (LION)",
        f"--minimum-zoom={min_zoom}",
        f"--maximum-zoom={max_zoom}",
        # Keep every block-face at every zoom: no thinning, no size-based dropping.
        "--drop-rate=1",
        f"--base-zoom={min_zoom}",
        "--no-feature-limit",
        "--no-tile-size-limit",
        # Finer coordinates below the top zoom, so very short block-faces (a few meters)
        # don't collapse to a point and vanish when zoomed out.
        "--low-detail=14",
        "--quiet",
        f"/in/{input_path.name}",
    ]


def decode_command(pmtiles_path: Path, zoom: int, image: str = TIPPECANOE_IMAGE) -> list[str]:
    """The command that prints every tile at `zoom` as GeoJSON (tippecanoe-decode)."""
    pmtiles_path = Path(pmtiles_path).resolve()
    return [
        "docker",
        "run",
        "--rm",
        "-v",
        f"{pmtiles_path.parent}:/tiles:ro",
        image,
        "tippecanoe-decode",
        f"--minimum-zoom={zoom}",
        f"--maximum-zoom={zoom}",
        f"/tiles/{pmtiles_path.name}",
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


def compare_decoded(decoded: dict, expected: dict[str, dict]) -> tuple[set[str], int]:
    """Compare tippecanoe-decode output for one zoom with the input.

    Returns the block-face IDs found in the `blockfaces` layer, and how many features there
    don't carry exactly the input's properties and values. A block-face crossing a tile
    edge appears in both tiles, so IDs are deduplicated.
    """
    ids: set[str] = set()
    different = 0
    for tile in decoded.get("features", []):
        for layer in tile.get("features", []):
            if layer.get("properties", {}).get("layer") != schema.RISK_SOURCE_LAYER:
                continue
            for f in layer.get("features", []):
                props = f.get("properties", {})
                ids.add(props.get("id"))
                if props != expected.get(props.get("id")):
                    different += 1
    return ids, different


def check_tiles(
    pmtiles_path: Path,
    expected: dict[str, dict],
    min_zoom: int = MIN_ZOOM,
    max_zoom: int = MAX_ZOOM,
    image: str = TIPPECANOE_IMAGE,
) -> dict[int, int]:
    """Decode every zoom and check every block-face is there with all its properties.

    `expected` is what validate_risk returns. Returns {zoom: block-faces found}.
    Raises DockerError if anything is missing or changed.
    """
    found: dict[int, int] = {}
    for z in range(min_zoom, max_zoom + 1):
        decoded = json.loads(_run(decode_command(pmtiles_path, z, image), "tippecanoe-decode"))
        ids, different = compare_decoded(decoded, expected)
        missing = expected.keys() - ids
        if missing or different:
            raise DockerError(
                f"zoom {z}: {len(missing)} block-faces missing (e.g. {sorted(missing)[:3]}), "
                f"{different} features with missing or changed properties"
            )
        found[z] = len(ids)
    return found


def build_tiles(
    input_path: Path = DEFAULT_INPUT,
    output_path: Path = DEFAULT_OUTPUT,
    image: str = TIPPECANOE_IMAGE,
    check: bool = True,
) -> dict[int, int]:
    """Validate the risk GeoJSON, tile it, and (by default) check the result.

    Returns {zoom: block-faces found} from the check (empty if check=False).
    """
    input_path, output_path = Path(input_path), Path(output_path)
    expected = validate_risk(json.loads(input_path.read_text(encoding="utf-8")))
    ensure_image(image)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    _run(tippecanoe_command(input_path, output_path, image), "tippecanoe")
    return check_tiles(output_path, expected, image=image) if check else {}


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
        counts = ", ".join(f"z{z}: {n:,}" for z, n in found.items())
        print(f"checked: every block-face with all properties at every zoom ({counts})")


if __name__ == "__main__":
    main()
