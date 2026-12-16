"""What's on each curb: its rules and fines, hydrants, bus stops, signs and meters (W25).

Usage (from pipeline/; run `rules` first; Docker Desktop running for the tiles):
    .venv/Scripts/python -m nycparking.curb            # downloads hydrants/bus stops once
    .venv/Scripts/python -m nycparking.curb --refresh  # download them again
    .venv/Scripts/python -m nycparking.curb --no-tiles # GeoJSON only, no Docker

Reads the block-faces, the parking rules (contract 6) and DOT's signs and meters (as
rules.py downloaded them), plus DEP's hydrants and the MTA's bus stops. Writes contract 8
(schema.CURB_*) to data/processed/curb/ and tiles both files into
data/tiles/curb.pmtiles:
- curbs.geojson: one line per block-face with its rules, hydrants and bus stops.
- points.geojson: hydrants, bus stops, signposts and meters as map points.

Fines are today's DOF fines (fines.py). Tow-away isn't per rule: DOT says all of New York
City is a tow-away zone, so the app says that once.
"""

import argparse
import json
import math
from collections import defaultdict
from collections.abc import Iterable
from pathlib import Path

import duckdb
import pyarrow as pa
import pyarrow.parquet as pq

from nycparking import blockfaces, blockstats, config, fines, rules, schema, tiles
from nycparking.blockfaces import display_name

HYDRANTS_DATASET = "5bgh-vtsn"  # NYCDEP Citywide Hydrants (NYC Open Data)
BUS_STOPS_DATASET = "ai5j-txmn"  # MTA Current Bus Stops (data.ny.gov)
HYDRANTS_DIR = config.RAW_DIR / "hydrants"
BUS_STOPS_FILE = config.RAW_DIR / "bus_stops" / "mta.parquet"  # citywide
OUT_DIR = config.PROCESSED_DIR / "curb"
CURBS_FILE = OUT_DIR / "curbs.geojson"
POINTS_FILE = OUT_DIR / "points.geojson"
TILES_FILE = config.TILES_DIR / "curb.pmtiles"

# A hydrant or bus stop this far (feet) from every curb isn't on one (mostly park paths).
# On the UWS 96% of hydrants within 300 ft of a curb are within this.
MAX_POINT_FT = 60.0

# Violation code whose fine each kind of rule carries (fines.FINES).
RULE_CODES = {
    "cleaning": 21,
    "no_parking": 20,
    "no_standing": 14,
    "no_stopping": 10,
    "meter": 37,  # expired meter
    "time_limit": 39,  # over the posted time limit
    "commercial": 16,  # truck loading; a commercial meter zone is COMMERCIAL_METER_CODE
    "reserved": 14,
    "bus_stop": 19,
    "hydrant": 40,
}
COMMERCIAL_METER_CODE = 31
# The order the panel lists them in: what stops you parking at all first.
KIND_ORDER = (
    "hydrant",
    "bus_stop",
    "no_stopping",
    "no_standing",
    "no_parking",
    "cleaning",
    "reserved",
    "commercial",
    "meter",
    "time_limit",
)

_BOROUGH_CODES = {1: "1", 2: "2", 3: "3", 4: "4", 5: "5"}  # hydrants' `boro` column


# ---------------------------------------------------------------------------
# Downloads
# ---------------------------------------------------------------------------


def _download(url: str, where: str | None, columns: str, out_file: Path) -> None:
    """Every row of a Socrata dataset (matching `where`) as text columns."""
    from nycparking.fetch import _get  # the shared Socrata GET with retries

    rows: list[dict] = []
    page = 50_000
    while True:
        params = {
            "$select": columns,
            "$limit": str(page),
            "$offset": str(len(rows)),
            "$order": ":id",
        }
        if where:
            params["$where"] = where
        batch = _get(url, params).json()
        rows += batch
        if len(batch) < page:
            break
    names = columns.split(",")
    table = pa.table({c: [None if r.get(c) is None else str(r[c]) for r in rows] for c in names})
    out_file.parent.mkdir(parents=True, exist_ok=True)
    pq.write_table(table, out_file)
    print(f"downloaded {table.num_rows:,} rows -> {out_file}")


def hydrants_file(boro: int) -> Path:
    return HYDRANTS_DIR / f"boro={_BOROUGH_CODES[boro]}.parquet"


def download(boros: Iterable[int], refresh: bool = False) -> None:
    for boro in boros:
        if refresh or not hydrants_file(boro).exists():
            _download(
                f"https://{config.SOCRATA_DOMAIN}/resource/{HYDRANTS_DATASET}.json",
                f"boro='{_BOROUGH_CODES[boro]}'",
                "unitid,latitude,longitude",
                hydrants_file(boro),
            )
    if refresh or not BUS_STOPS_FILE.exists():
        _download(
            f"https://data.ny.gov/resource/{BUS_STOPS_DATASET}.json",
            None,
            "stop_id,stop_name,latitude,longitude",
            BUS_STOPS_FILE,
        )


# ---------------------------------------------------------------------------
# Points on curbs (DuckDB; block-faces in table `bf`, see rules.load_blockfaces)
# ---------------------------------------------------------------------------


def load_hydrants(con: duckdb.DuckDBPyConnection, source: str) -> list[tuple]:
    """(curb or None, lon, lat) for each hydrant in the block-faces' area."""
    return _snap(con, f"select unitid as k, '' as name, latitude, longitude from {source}")


def load_bus_stops(con: duckdb.DuckDBPyConnection, source: str) -> list[tuple]:
    """(curb or None, lon, lat) for each bus stop (the MTA has one row per route).

    Stop names start with the stop's own street ('BROADWAY/W 86 ST'), so a curb of that
    street wins over a closer cross street.
    """
    names = con.sql(f"select distinct stop_name from {source}").fetchall()
    rows = [{"raw": n, "street": display_name(n.split("/")[0].strip())} for (n,) in names if n]
    rules._table(con, "stop_streets", rows, {"raw": "VARCHAR", "street": "VARCHAR"})
    return _snap(
        con,
        f"""select s.stop_id as k, any_value(n.street) as name,
                   any_value(s.latitude) as latitude, any_value(s.longitude) as longitude
            from {source} s left join stop_streets n on n.raw = s.stop_name
            group by s.stop_id""",
    )


def _snap(con: duckdb.DuckDBPyConnection, query: str) -> list[tuple]:
    return con.sql(f"""
        with p as (
            select k, name, longitude::double as lon, latitude::double as lat,
                   st_transform(st_point(longitude::double, latitude::double),
                                'EPSG:4326', 'EPSG:2263', always_xy := true) as pt
            from ({query})
            where try_cast(latitude as double) is not null
        ), area as (
            select st_buffer(st_envelope_agg(g), {MAX_POINT_FT}) as a from bf
        ), near as (
            select p.k, b.blockface_id
            from p join bf_cells b on {rules.in_cell("p.pt")}
                and st_dwithin(b.g, p.pt, {MAX_POINT_FT})
            qualify row_number() over (
                partition by p.k
                order by (b.street = p.name) desc, st_distance(b.g, p.pt), b.blockface_id
            ) = 1
        )
        select near.blockface_id, p.lon, p.lat
        from p join area on st_intersects(p.pt, area.a) left join near using (k)
        order by p.k
    """).fetchall()


def sign_points(con: duckdb.DuckDBPyConnection) -> list[tuple]:
    """(curb, lon, lat) of each signpost with a parking rule (signs sharing a spot once).

    Needs rules.load_signs.
    """
    texts = con.sql("select distinct text from signs where blockface_id is not null").fetchall()
    keep = [{"text": t} for (t,) in texts if rules.parse_sign(t) is not None]
    rules._table(con, "rule_texts", keep, {"text": "VARCHAR"})
    return con.sql("""
        with posts as (
            select any_value(s.blockface_id) as blockface_id, r.pt
            from signs s join rule_texts using (text) join raw_signs r using (sign_id)
            where s.blockface_id is not null and r.pt is not null
            group by r.pt
        )
        select blockface_id, st_x(p), st_y(p) from (
            select blockface_id,
                   st_transform(pt, 'EPSG:2263', 'EPSG:4326', always_xy := true) as p
            from posts
        ) order by all
    """).fetchall()


def meter_points(con: duckdb.DuckDBPyConnection) -> list[tuple]:
    """(curb, lon, lat) of each active on-street meter. Needs rules.load_meters."""
    return con.sql("""
        select blockface_id, st_x(p), st_y(p) from (
            select m.blockface_id,
                   st_transform(r.pt, 'EPSG:2263', 'EPSG:4326', always_xy := true) as p
            from meters m join raw_meters r using (meter_number)
        ) order by all
    """).fetchall()


# ---------------------------------------------------------------------------
# Per-curb items (plain Python, so tests need no files)
# ---------------------------------------------------------------------------


def rule_item(rule: dict, zone: str) -> dict:
    """One contract-6 rule row as a contract-8 item."""
    kind = rule["kind"]
    code = RULE_CODES[kind]
    if kind == "commercial" and rule.get("limit_min"):
        code = COMMERCIAL_METER_CODE
    # A bus stop sign is a no-standing rule, with the bus stop's own fine and name.
    if kind == "no_standing" and "BUS STOP" in (rule.get("text") or ""):
        kind, code = "bus_stop", RULE_CODES["bus_stop"]
    item: dict = {
        "k": kind,
        "f": fines.fine(code, zone),
        "w": [[w["weekday"], w["start_min"], w["end_min"]] for w in rule["windows"]],
        "c": round(rule["coverage"], 2),
    }
    if rule.get("limit_min"):
        item["l"] = rule["limit_min"]
    if rule.get("months"):
        item["m"] = list(rule["months"])
    if rule.get("school_days"):
        item["s"] = 1
    if rule.get("source") == "tickets":
        item["t"] = 1
    return item


def curb_items(curb_rules: list[dict], hydrants: int, stops: int, zone: str) -> list[dict]:
    """A curb's items in panel order: its rules, plus its hydrants and bus stops."""
    items = [rule_item(r, zone) for r in curb_rules]
    if hydrants:
        items.append({"k": "hydrant", "f": fines.fine(RULE_CODES["hydrant"], zone), "n": hydrants})
    if stops:
        signed = [i for i in items if i["k"] == "bus_stop"]
        if signed:
            signed[0]["n"] = stops
        else:
            fine = fines.fine(RULE_CODES["bus_stop"], zone)
            items.append({"k": "bus_stop", "f": fine, "n": stops})
    # Windows as the last key, so the same rules always come in the same order.
    items.sort(key=lambda i: (KIND_ORDER.index(i["k"]), -i.get("c", 1), i.get("w", [])))
    return items


def build_features(
    source: dict,
    curb_rules: list[dict],
    conf: dict[str, int],
    points: dict[str, list[tuple]],
) -> tuple[dict, dict]:
    """The two contract-8 GeoJSONs.

    source: the block-faces GeoJSON; curb_rules: contract-6 rule rows; conf: rule_conf
    per block-face; points: {kind: [(curb or None, lon, lat)]}.
    """
    curbs = blockstats.curbs_from_geojson(source)
    by_curb: dict[str, list[dict]] = defaultdict(list)
    for r in curb_rules:
        by_curb[r["blockface_id"]].append(r)
    counts = {
        kind: _count(row[0] for row in points.get(kind, ())) for kind in ("hydrant", "bus_stop")
    }

    lines = []
    for f in source["features"]:
        bf_id = f["properties"]["blockface_id"]
        items = curb_items(
            by_curb.get(bf_id, []),
            counts["hydrant"].get(bf_id, 0),
            counts["bus_stop"].get(bf_id, 0),
            curbs[bf_id].zone,
        )
        props = {
            "id": bf_id,
            "conf": conf.get(bf_id, 0),
            "items": json.dumps(items, separators=(",", ":")),
        }
        lines.append({"type": "Feature", "geometry": f["geometry"], "properties": props})

    dots = [
        {
            "type": "Feature",
            "geometry": {"type": "Point", "coordinates": [round(lon, 6), round(lat, 6)]},
            "properties": {"kind": kind},
        }
        for kind in schema.CURB_POINT_KINDS
        for _, lon, lat in points.get(kind, ())
        if math.isfinite(lon) and math.isfinite(lat)
    ]
    return (
        {"type": "FeatureCollection", "features": lines},
        {"type": "FeatureCollection", "features": dots},
    )


def _count(ids: Iterable[str | None]) -> dict[str, int]:
    out: dict[str, int] = defaultdict(int)
    for i in ids:
        if i is not None:
            out[i] += 1
    return out


# ---------------------------------------------------------------------------
# Tiles
# ---------------------------------------------------------------------------


def tippecanoe_command(curbs_file: Path, points_file: Path, output_path: Path) -> list[str]:
    """tiles.py's command with two layers, one input file each (both in the same folder)."""
    cmd = tiles.tippecanoe_command(curbs_file, output_path, name="NYC parking rules per curb")
    cmd = [a for a in cmd[:-1] if not a.startswith("--layer=")]
    return cmd + [
        f"--named-layer={schema.CURB_LINES_LAYER}:/in/{curbs_file.name}",
        f"--named-layer={schema.CURB_POINTS_LAYER}:/in/{points_file.name}",
    ]


def build_tiles(curbs: dict, points: dict, output_path: Path = TILES_FILE, check=True) -> None:
    tiles.ensure_image()
    output_path.parent.mkdir(parents=True, exist_ok=True)
    tiles._run(tippecanoe_command(CURBS_FILE, POINTS_FILE, output_path), "tippecanoe")
    if not check:
        return
    expected = {f["properties"]["id"]: f["properties"] for f in curbs["features"]}
    first = {f["properties"]["id"]: tiles.first_point(f["geometry"]) for f in curbs["features"]}
    tiles.check_tiles(output_path, expected, first, layer=schema.CURB_LINES_LAYER)
    layers = tiles.read_header(output_path)["metadata"].get("tilestats", {}).get("layers", [])
    n = next((s.get("count") for s in layers if s.get("layer") == schema.CURB_POINTS_LAYER), 0)
    if n != len(points["features"]):
        raise tiles.DockerError(f"tiles hold {n} points, input has {len(points['features'])}")


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------


def build(refresh: bool = False) -> tuple[dict, dict]:
    """Read every input and write the two GeoJSON files."""
    con = rules._connect()
    rules.load_blockfaces(con, f"'{rules.BLOCKFACES_FILE.as_posix()}'")
    boros = [b for (b,) in con.sql("select distinct boro from bf order by 1").fetchall()]
    names = [rules._BOROUGHS[b] for b in boros]
    for name in names:
        rules.download(name)
    download(boros, refresh)

    def files(paths) -> str:
        return "[" + ", ".join(f"'{p.as_posix()}'" for p in paths) + "]"

    rules.load_signs(con, files(rules.signs_file(n) for n in names))
    rules.load_meters(con, files(rules.meters_file(n) for n in names))
    hydrants = f"read_parquet({files(hydrants_file(b) for b in boros)})"
    points = {
        "hydrant": load_hydrants(con, hydrants),
        "bus_stop": load_bus_stops(con, f"read_parquet('{BUS_STOPS_FILE.as_posix()}')"),
        "sign": sign_points(con),
        "meter": meter_points(con),
    }
    rule_table = con.sql(
        f"select * from read_parquet('{(rules.OUT_DIR / schema.RULES_FILE).as_posix()}')"
    )
    columns = rule_table.columns
    rule_rows = [dict(zip(columns, row, strict=True)) for row in rule_table.fetchall()]
    conf_file = (rules.OUT_DIR / schema.RULE_CONFIDENCE_FILE).as_posix()
    conf = dict(
        con.sql(f"select blockface_id, rule_conf from read_parquet('{conf_file}')").fetchall()
    )
    source = json.loads((blockfaces.OUT_DIR / "blockfaces.geojson").read_text(encoding="utf-8"))
    curbs, dots = build_features(source, rule_rows, conf, points)

    for kind, rows in points.items():
        on_curb = sum(r[0] is not None for r in rows)
        print(f"{kind}: {len(rows):,} points, {on_curb:,} on a curb")
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for path, data in ((CURBS_FILE, curbs), (POINTS_FILE, dots)):
        path.write_text(json.dumps(data, separators=(",", ":")), encoding="utf-8")
        print(f"wrote {len(data['features']):,} features to {path}")
    return curbs, dots


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--refresh", action="store_true", help="download hydrants/stops again")
    parser.add_argument("--no-tiles", action="store_true", help="write the GeoJSON only")
    parser.add_argument("--no-check", action="store_true", help="skip decoding the tiles")
    args = parser.parse_args(argv)
    curbs, dots = build(args.refresh)
    if args.no_tiles:
        return
    try:
        build_tiles(curbs, dots, check=not args.no_check)
    except tiles.DockerError as e:
        raise SystemExit(f"error: {e}") from e
    print(f"wrote {TILES_FILE} ({TILES_FILE.stat().st_size / 1024:,.0f} KB)")


if __name__ == "__main__":
    main()
