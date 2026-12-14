import json
import shutil
from datetime import datetime

import duckdb
import pytest

from nycparking import blockstats, fines, schema, tiles
from nycparking.blockstats import Curb

M96, OTHER = fines.ZONE_M96, fines.ZONE_OTHER


# ---------------------------------------------------------------------------
# fines.py
# ---------------------------------------------------------------------------


def test_fine_depends_on_zone():
    assert fines.fine(37, M96) == 65  # expired muni meter
    assert fines.fine(37, OTHER) == 35
    assert fines.fine(21, M96) == fines.fine(21, OTHER) == 65  # street cleaning
    assert fines.fine(None, M96) is None
    assert fines.fine(94, M96) is None  # not in DOF's table


def test_every_type_code_has_a_fine_and_one_type():
    codes = [c for cs in fines.TYPES.values() for c in cs]
    assert len(codes) == len(set(codes))
    assert all(c in fines.FINES for c in codes)
    assert fines.NOT_CURB_PARKING <= fines.TYPES.keys()
    assert fines.ticket_type(38) == "Parking meter"
    assert fines.ticket_type(0) == fines.ticket_type(None) == fines.OTHER


@pytest.mark.parametrize(
    ("boro", "street", "lon", "lat", "zone"),
    [
        (1, "W 96th St", -73.9718, 40.7947, M96),  # 96th itself counts as "and below"
        (1, "W 97th St", -73.9700, 40.7950, OTHER),
        (1, "W 72nd St", 0.0, 0.0, M96),  # numbered streets go by name, not by position
        (1, "Amsterdam Ave", -73.9712, 40.7928, M96),  # between 95th and 96th
        (1, "Amsterdam Ave", -73.9700, 40.7945, OTHER),  # between 96th and 97th
        (1, "Cathedral Pkwy", -73.9625, 40.8040, OTHER),
        (1, "Columbus Circle", -73.9819, 40.7681, M96),
        (3, "W 6th St", -73.98, 40.58, OTHER),  # Brooklyn
    ],
)
def test_fine_zone(boro, street, lon, lat, zone):
    assert fines.fine_zone(boro, street, lon, lat) == zone


# ---------------------------------------------------------------------------
# curb_stats
# ---------------------------------------------------------------------------

YEARS = [2016, 2026]


def _many_curbs(n: int, precinct: int = 20) -> dict[str, Curb]:
    return {f"c{i}": Curb(precinct, M96) for i in range(n)}


def test_curb_stats_types_fines_and_times():
    curbs = {"a": Curb(20, M96), "b": Curb(24, OTHER), "empty": Curb(20, M96)}
    by_code = [
        ("a", 21, 6),  # street cleaning, $65
        ("a", 37, 3),  # meter, $65 at or below 96th St
        ("a", 38, 1),  # meter too
        ("a", 71, 5),  # paperwork: counted, but not in the curb's fine
        ("a", 0, 1),  # no fine
        ("b", 37, 4),  # meter, $35 above 96th St
        ("elsewhere", 21, 100),  # not one of our curbs: ignored
    ]
    by_dow = [("a", 0, 10), ("a", 3, 6), ("b", 6, 4)]
    by_hod = [("a", 8, 12), ("a", 23, 4), ("b", 0, 4)]
    stats = blockstats.curb_stats(curbs, by_code, by_dow, by_hod, n_years=2.0, years=YEARS)

    a = stats["a"]
    assert a["n"] == 16 and a["per_year"] == 8.0 and a["years"] == "2016,2026"
    assert (a["type1"], a["type1_n"], a["type1_fine"]) == ("Street cleaning", 6, 65)
    assert (a["type2"], a["type2_n"], a["type2_fine"]) == (
        "Car paperwork (stickers, plates)",
        5,
        65,
    )
    assert (a["type3"], a["type3_n"], a["type3_fine"]) == ("Parking meter", 4, 65)
    assert (a["type4"], a["type4_n"], a["type4_fine"]) == (fines.OTHER, 1, None)
    assert a["fine"] == 65  # street cleaning + meters; paperwork and unpriced left out
    assert a["dow0"] == 10 and a["dow3"] == 6 and a["dow6"] == 0
    assert a["hod8"] == 12 and a["hod23"] == 4

    assert stats["b"]["type1_fine"] == 35 and stats["b"]["fine"] == 35
    assert stats["b"]["zone"] == OTHER

    empty = stats["empty"]
    assert empty["n"] == 0 and empty["fine"] is None and "type1" not in empty
    assert all(empty[k] == 0 for k in blockstats.DOW + blockstats.HOD)


def test_curb_stats_follow_the_contract():
    stats = blockstats.curb_stats(
        {"a": Curb(20, M96)}, [("a", 21, 1)], [("a", 0, 1)], [("a", 8, 1)], 1.0, YEARS
    )
    keys = set(stats["a"])
    fixed = {k for k in schema.BLOCKSTATS_PROPERTIES if "{" not in k}
    assert fixed <= keys
    assert set(blockstats.DOW + blockstats.HOD) <= keys
    assert {"type1", "type1_n", "type1_fine"} <= keys


def test_rank_within_precinct():
    curbs = _many_curbs(blockstats.MIN_AREA_CURBS)
    by_code = [(f"c{i}", 21, i) for i in range(blockstats.MIN_AREA_CURBS)]
    stats = blockstats.curb_stats(curbs, by_code, [], [], 1.0, YEARS)
    assert stats["c0"]["rank"] == 0
    assert stats[f"c{blockstats.MIN_AREA_CURBS - 1}"]["rank"] == 100
    assert stats["c0"]["area_per_year"] == round((blockstats.MIN_AREA_CURBS - 1) / 2, 1)


def test_small_precinct_is_compared_with_everyone():
    curbs = _many_curbs(blockstats.MIN_AREA_CURBS) | {"far": Curb(18, M96)}
    by_code = [("c0", 21, 50), ("far", 21, 10)]
    stats = blockstats.curb_stats(curbs, by_code, [], [], 1.0, YEARS)
    # Alone in precinct 18, "far" ranks against all curbs: above everyone but c0.
    assert stats["far"]["rank"] == 99  # 99 of the 100 other curbs have fewer tickets
    assert stats["c0"]["rank"] == 100  # c0 is still compared with precinct 20 only


def test_curb_stats_needs_years():
    with pytest.raises(ValueError):
        blockstats.curb_stats({}, [], [], [], 0, YEARS)


# ---------------------------------------------------------------------------
# DuckDB counts, block-faces and output
# ---------------------------------------------------------------------------


def test_counts():
    con = duckdb.connect()
    con.sql("create table tk (blockface_id varchar, issued_at timestamp, violation_code smallint)")
    con.executemany(
        "insert into tk values (?, ?, ?)",
        [
            ("a", datetime(2024, 1, 1, 8, 30), 21),  # a Monday
            ("a", datetime(2024, 1, 7, 23, 5), 21),  # a Sunday
            ("a", datetime(2024, 1, 1, 8, 45), 37),
        ],
    )
    by_code, by_dow, by_hod = blockstats.counts(con)
    assert sorted(by_code) == [("a", 21, 2), ("a", 37, 1)]
    assert sorted(by_dow) == [("a", 0, 2), ("a", 6, 1)]
    assert sorted(by_hod) == [("a", 8, 2), ("a", 23, 1)]


def _source() -> dict:
    return {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "geometry": {
                    "type": "LineString",
                    "coordinates": [[-73.9715, 40.7925], [-73.9712, 40.7928], [-73.9709, 40.7931]],
                },
                "properties": {"blockface_id": "a", "boro": 1, "street": "Amsterdam Ave",
                               "precinct": 24},
            },
            {
                "type": "Feature",
                "geometry": {
                    "type": "LineString",
                    "coordinates": [[-73.9705, 40.7942], [-73.9700, 40.7945]],
                },
                "properties": {"blockface_id": "b", "boro": 1, "street": "W 97th St",
                               "precinct": 24},
            },
        ],
    }  # fmt: skip


def test_curbs_from_geojson_and_features():
    source = _source()
    curbs = blockstats.curbs_from_geojson(source)
    assert curbs == {"a": Curb(24, M96), "b": Curb(24, OTHER)}
    stats = blockstats.curb_stats(curbs, [("a", 21, 2)], [], [], 1.0, YEARS)
    data = blockstats.features(source, stats)
    assert [f["properties"]["id"] for f in data["features"]] == ["a", "b"]
    assert data["features"][0]["geometry"] == source["features"][0]["geometry"]


def test_tippecanoe_command_uses_its_own_layer(tmp_path):
    cmd = blockstats.tippecanoe_command(tmp_path / "in.geojson", tmp_path / "out.pmtiles")
    assert f"--layer={schema.BLOCKSTATS_SOURCE_LAYER}" in cmd
    assert f"--layer={schema.RISK_SOURCE_LAYER}" not in cmd


def test_compare_decoded_reads_its_own_layer():
    decoded = {
        "features": [
            {
                "features": [
                    {
                        "properties": {"layer": schema.BLOCKSTATS_SOURCE_LAYER},
                        "features": [{"properties": {"id": "a", "n": 1}}],
                    },
                    {
                        "properties": {"layer": "other"},
                        "features": [{"properties": {"id": "x"}}],
                    },
                ]
            }
        ]
    }
    layer = schema.BLOCKSTATS_SOURCE_LAYER
    assert tiles.compare_decoded(decoded, {"a": {"id": "a", "n": 1}}, layer) == ({"a"}, 0)
    assert tiles.compare_decoded(decoded, {"a": {"id": "a", "n": 2}}, layer) == ({"a"}, 1)


def _image_ready() -> bool:
    if not shutil.which("docker") or not tiles.docker_available():
        return False
    import subprocess

    return subprocess.run(["docker", "image", "inspect", tiles.TIPPECANOE_IMAGE],
                          capture_output=True).returncode == 0  # fmt: skip


@pytest.mark.skipif(not _image_ready(), reason="needs Docker and the tippecanoe image")
def test_build_tiles_end_to_end(tmp_path):
    source = _source()
    stats = blockstats.curb_stats(
        blockstats.curbs_from_geojson(source), [("a", 21, 2)], [("a", 0, 2)], [], 1.0, YEARS
    )
    data = blockstats.features(source, stats)
    geojson = tmp_path / "blockstats.geojson"
    geojson.write_text(json.dumps(data), encoding="utf-8")
    out = tmp_path / "blockstats.pmtiles"
    blockstats.build_tiles(geojson, out, data)  # raises if anything was lost
    assert out.stat().st_size > 0
