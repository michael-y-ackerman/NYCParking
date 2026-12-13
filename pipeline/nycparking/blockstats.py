"""Block stats: what gets ticketed on each block-face, when, and what it costs (W28).

Usage (from pipeline/; Docker Desktop running for the tiles):
    .venv/Scripts/python -m nycparking.blockstats            # every year the model can use
    .venv/Scripts/python -m nycparking.blockstats 2026 2016  # just these years
    .venv/Scripts/python -m nycparking.blockstats --no-tiles # GeoJSON only, no Docker

Reads the same inputs as the risk model (clean tickets, matches, block-only tickets,
block-faces) and counts the same tickets: matched ones plus the side-less street-cleaning
tickets the model puts on a curb. Writes data/processed/blockstats/blockstats.geojson in
the block-stats contract format (schema.BLOCKSTATS_PROPERTIES), then tiles it to
data/tiles/blockstats.pmtiles with tippecanoe, the same way as the risk tiles.

Per block-face, in plain words:
- how many tickets, per year, and how that compares with the other curbs in its precinct;
- the most common ticket types (fines.TYPES) and their fines at today's DOF prices;
- the average fine of its curb-parking tickets, for the panel's expected cost of a stay;
- tickets per weekday and per clock hour.
"""

import argparse
import json
import math
from collections import defaultdict
from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path

import duckdb

from nycparking import config, fines, model, schema, tiles

OUT_FILE = config.PROCESSED_DIR / "blockstats" / "blockstats.geojson"
TILES_FILE = config.TILES_DIR / "blockstats.pmtiles"

# Compare a curb with its precinct only if the data has at least this many curbs there.
# Otherwise (a far-side curb filed under a neighboring precinct) compare with all curbs.
MIN_AREA_CURBS = 100
DAYS_PER_YEAR = 365.25

DOW = tuple(f"dow{d}" for d in range(7))
HOD = tuple(f"hod{h}" for h in range(24))


@dataclass(frozen=True)
class Curb:
    precinct: int | None
    zone: str  # fines.ZONE_M96 or fines.ZONE_OTHER


# ---------------------------------------------------------------------------
# Counting (DuckDB)
# ---------------------------------------------------------------------------


def load_tickets(con: duckdb.DuckDBPyConnection, years: list[int]) -> float:
    """Table `tk` with the risk model's tickets. Returns the years of data covered.

    Days the model leaves out (holidays, suspensions, gaps) still count here: their
    tickets are real tickets, and leaving them out would undercount a curb's history.
    """
    model.load(con, years)
    (n_days,) = con.sql("select count(*) from days").fetchall()[0]
    model.drop_days(con)  # add_block_only needs the model's days
    model.add_block_only(con)
    return n_days / DAYS_PER_YEAR


def counts(con: duckdb.DuckDBPyConnection) -> tuple[list[tuple], list[tuple], list[tuple]]:
    """From table `tk`: (curb, violation code, tickets), (curb, weekday 0-6, tickets) and
    (curb, clock hour, tickets)."""
    by_code = con.sql(
        "select blockface_id, violation_code, count(*) from tk group by all"
    ).fetchall()
    by_dow = con.sql(
        "select blockface_id, isodow(issued_at) - 1, count(*) from tk group by all"
    ).fetchall()
    by_hod = con.sql(
        "select blockface_id, hour(issued_at), count(*) from tk group by all"
    ).fetchall()
    return by_code, by_dow, by_hod


# ---------------------------------------------------------------------------
# Per-curb stats (plain Python, so tests need no files)
# ---------------------------------------------------------------------------


def _avg(total: float, n: int) -> int | None:
    return round(total / n) if n else None


def curb_stats(
    curbs: dict[str, Curb],
    by_code: Iterable[tuple[str, int | None, int]],
    by_dow: Iterable[tuple[str, int, int]],
    by_hod: Iterable[tuple[str, int, int]],
    n_years: float,
    years: list[int],
) -> dict[str, dict]:
    """Block-stats properties (contract 6) for every curb in `curbs`, tickets or not.

    Counts for curbs not in `curbs` are ignored.
    """
    if n_years <= 0:
        raise ValueError("n_years must be positive")
    # Per curb and type: tickets, tickets with a known fine, and their total fine.
    types: dict[str, dict[str, list[int]]] = defaultdict(lambda: defaultdict(lambda: [0, 0, 0]))
    for bf_id, code, n in by_code:
        if bf_id not in curbs:
            continue
        t = types[bf_id][fines.ticket_type(code)]
        t[0] += n
        price = fines.fine(code, curbs[bf_id].zone)
        if price is not None:
            t[1] += n
            t[2] += n * price
    when: dict[str, dict[str, int]] = defaultdict(dict)
    for prefix, rows in (("dow", by_dow), ("hod", by_hod)):
        for bf_id, i, n in rows:
            if bf_id in curbs:
                key = f"{prefix}{int(i)}"
                when[bf_id][key] = when[bf_id].get(key, 0) + n

    out: dict[str, dict] = {}
    for bf_id, curb in curbs.items():
        by_type = types.get(bf_id, {})
        n = sum(t[0] for t in by_type.values())
        parking = [t for name, t in by_type.items() if name not in fines.NOT_CURB_PARKING]
        props: dict = {
            "id": bf_id,
            "years": ",".join(str(y) for y in sorted(years)),
            "n": n,
            "per_year": round(n / n_years, 1),
            "zone": curb.zone,
            "fine": _avg(sum(t[2] for t in parking), sum(t[1] for t in parking)),
        }
        # Most tickets first; ties by name so the output doesn't change between runs.
        ranked = sorted(by_type.items(), key=lambda kv: (-kv[1][0], kv[0]))
        for k, (name, (tn, priced, total)) in enumerate(ranked[: schema.BLOCKSTATS_TOP_TYPES], 1):
            props[f"type{k}"] = name
            props[f"type{k}_n"] = tn
            props[f"type{k}_fine"] = _avg(total, priced)
        props.update({key: when[bf_id].get(key, 0) for key in DOW + HOD})
        out[bf_id] = props
    _add_area(out, curbs)
    return out


def _add_area(stats: dict[str, dict], curbs: dict[str, Curb]) -> None:
    """Add area_per_year and rank, comparing each curb with its precinct (or all curbs)."""
    by_precinct: dict[int | None, list[str]] = defaultdict(list)
    for bf_id, curb in curbs.items():
        by_precinct[curb.precinct].append(bf_id)
    everyone = list(curbs)
    for bf_id, curb in curbs.items():
        area = by_precinct[curb.precinct]
        if curb.precinct is None or len(area) < MIN_AREA_CURBS:
            area = everyone
        rates = [stats[a]["per_year"] for a in area]
        mine = stats[bf_id]["per_year"]
        fewer = sum(r < mine for r in rates)
        stats[bf_id]["area_per_year"] = round(sum(rates) / len(rates), 1)
        stats[bf_id]["rank"] = round(100 * fewer / (len(rates) - 1)) if len(rates) > 1 else 0


# ---------------------------------------------------------------------------
# Block-faces and output
# ---------------------------------------------------------------------------


def _midpoint(geometry: dict) -> tuple[float, float]:
    """The middle vertex of a line (good enough to tell which side of 96th St it's on)."""
    coords = geometry.get("coordinates") or []
    if geometry.get("type") == "MultiLineString":
        coords = [c for part in coords for c in part]
    if not coords:
        return math.nan, math.nan
    lon, lat = coords[len(coords) // 2][:2]
    return lon, lat


def curbs_from_geojson(source: dict) -> dict[str, Curb]:
    """Each block-face's precinct and fine zone, from the block-faces GeoJSON."""
    out: dict[str, Curb] = {}
    for f in source["features"]:
        p = f["properties"]
        lon, lat = _midpoint(f["geometry"])
        out[p["blockface_id"]] = Curb(
            precinct=p.get("precinct"),
            zone=fines.fine_zone(p.get("boro"), p.get("street"), lon, lat),
        )
    return out


def features(source: dict, stats: dict[str, dict]) -> dict:
    """The block-stats GeoJSON: block-face lines from `source` with their stats."""
    out = [
        {
            "type": "Feature",
            "geometry": f["geometry"],
            "properties": stats[f["properties"]["blockface_id"]],
        }
        for f in source["features"]
    ]
    return {"type": "FeatureCollection", "features": out}


# ---------------------------------------------------------------------------
# Tiles (tippecanoe in Docker, as in tiles.py)
# ---------------------------------------------------------------------------


def tippecanoe_command(input_path: Path, output_path: Path) -> list[str]:
    """tiles.py's command, with this file's layer name and title.

    Same zooms and the same keep-everything options as the risk tiles, so a curb drawn
    on the map always has its stats in the loaded tiles.
    """
    # TODO(follow-up): give tiles.tippecanoe_command layer and name parameters, and use
    # them here instead of swapping the two arguments.
    swap = {
        f"--layer={schema.RISK_SOURCE_LAYER}": f"--layer={schema.BLOCKSTATS_SOURCE_LAYER}",
        "--name=NYC parking ticket risk": "--name=NYC parking ticket history per block-face",
    }
    cmd = [swap.get(a, a) for a in tiles.tippecanoe_command(input_path, output_path)]
    if not all(s in cmd for s in swap.values()):
        raise RuntimeError("tiles.tippecanoe_command changed: update blockstats.swap")
    return cmd


def compare_decoded(decoded: dict, expected: dict[str, dict]) -> tuple[set[str], int]:
    """IDs found in the decoded `blockstats` layer, and how many features differ from
    `expected` (each curb's properties minus nulls)."""
    ids: set[str] = set()
    different = 0
    for tile in decoded.get("features", []):
        for layer in tile.get("features", []):
            if layer.get("properties", {}).get("layer") != schema.BLOCKSTATS_SOURCE_LAYER:
                continue
            for f in layer.get("features", []):
                props = f.get("properties", {})
                ids.add(props.get("id"))
                if props != expected.get(props.get("id")):
                    different += 1
    return ids, different


def build_tiles(input_path: Path, output_path: Path, data: dict, check: bool = True) -> None:
    """Tile the block-stats GeoJSON and (by default) check every curb survived intact."""
    tiles.ensure_image()
    output_path.parent.mkdir(parents=True, exist_ok=True)
    tiles._run(tippecanoe_command(input_path, output_path), "tippecanoe")
    if not check:
        return
    expected = {
        f["properties"]["id"]: {k: v for k, v in f["properties"].items() if v is not None}
        for f in data["features"]
    }
    for z in range(tiles.MIN_ZOOM, tiles.MAX_ZOOM + 1):
        decoded = json.loads(tiles._run(tiles.decode_command(output_path, z), "tippecanoe-decode"))
        ids, different = compare_decoded(decoded, expected)
        missing = expected.keys() - ids
        if missing or different:
            raise tiles.DockerError(
                f"zoom {z}: {len(missing)} curbs missing, {different} with changed properties"
            )


def summarize(stats: dict[str, dict]) -> None:
    rows = list(stats.values())
    with_tickets = [r for r in rows if r["n"]]
    print(f"{len(rows):,} curbs, {len(with_tickets):,} with tickets")
    zones = defaultdict(int)
    for r in rows:
        zones[r["zone"]] += 1
    print("fine zones: " + ", ".join(f"{z} {n}" for z, n in sorted(zones.items())))
    top = defaultdict(int)
    for r in with_tickets:
        top[r["type1"]] += 1
    print(
        "most common type per curb: "
        + ", ".join(f"{t} {n}" for t, n in sorted(top.items(), key=lambda kv: -kv[1])[:5])
    )


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("years", nargs="*", type=int, help="fiscal years (default: all)")
    parser.add_argument("--no-tiles", action="store_true", help="write the GeoJSON only")
    parser.add_argument("--no-check", action="store_true", help="skip decoding the tiles")
    args = parser.parse_args(argv)
    years = args.years or model.available_years()
    print(f"fiscal years: {years}")
    con = duckdb.connect()
    n_years = load_tickets(con, years)
    source = json.loads(model.BLOCKFACES_GEOJSON.read_text(encoding="utf-8"))
    stats = curb_stats(curbs_from_geojson(source), *counts(con), n_years, years)
    summarize(stats)
    data = features(source, stats)
    OUT_FILE.parent.mkdir(parents=True, exist_ok=True)
    OUT_FILE.write_text(json.dumps(data, separators=(",", ":")), encoding="utf-8")
    print(f"wrote {len(data['features'])} curbs to {OUT_FILE}")
    if args.no_tiles:
        return
    try:
        build_tiles(OUT_FILE, TILES_FILE, data, check=not args.no_check)
    except tiles.DockerError as e:
        raise SystemExit(f"error: {e}") from e
    print(f"wrote {TILES_FILE} ({TILES_FILE.stat().st_size / 1024:,.0f} KB)")


if __name__ == "__main__":
    main()
