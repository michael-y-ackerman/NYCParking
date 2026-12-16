import io
import json
from datetime import date, datetime, timedelta

import duckdb
import pytest

from nycparking import model, schema

# 2024-01-01 is a Monday. 52 weeks of data.
START = date(2024, 1, 1)
DAYS = [START + timedelta(days=i) for i in range(52 * 7)]
MON_9 = 9  # hour of the week: Monday 09:00


def _con(tickets, blockfaces, precinct: int = 20) -> duckdb.DuckDBPyConnection:
    """tickets: (summons, issued_at, agent, blockface_id), all in `precinct`.
    blockfaces: (blockface_id, street_code, precinct), or with the borough first."""
    con = duckdb.connect()
    con.sql("create table tk (summons_number varchar, issued_at timestamp, "
            "issuer_code varchar, blockface_id varchar, precinct smallint)")  # fmt: skip
    con.executemany("insert into tk values (?, ?, ?, ?, ?)", [(*t, precinct) for t in tickets])
    con.sql("create table days (day date)")
    con.executemany("insert into days values (?)", [(d,) for d in DAYS])
    con.sql(
        "create table bf (boro smallint, blockface_id varchar, street_code integer, "
        "precinct smallint)"
    )
    con.executemany(
        "insert into bf values (?, ?, ?, ?)", [b if len(b) == 4 else (1, *b) for b in blockfaces]
    )
    model.estimate(con)
    return con


def _weekly(bf_id: str, hour: int, weeks: int, agent: str = "A") -> list[tuple]:
    """One ticket every Monday at `hour`:15 for `weeks` weeks (newest weeks first)."""
    last_monday = datetime.combine(DAYS[-7], datetime.min.time())
    at = [
        last_monday - timedelta(weeks=w) + timedelta(hours=hour, minutes=15) for w in range(weeks)
    ]
    return [(f"{bf_id}-{hour}-{i}", t, agent, bf_id) for i, t in enumerate(at)]


@pytest.fixture
def con():
    tickets = _weekly("busy", MON_9, 45) + _weekly("busy", 14, 10)
    # One visit of three tickets, then a second visit by the same agent 45 minutes later.
    t0 = datetime(2024, 6, 4, 10, 0)
    tickets += [
        ("v1", t0, "B", "quiet"),
        ("v2", t0 + timedelta(minutes=10), "B", "quiet"),
        ("v3", t0 + timedelta(minutes=20), "B", "quiet"),
        ("v4", t0 + timedelta(minutes=65), "B", "quiet"),
        ("v5", t0 + timedelta(minutes=5), "C", "quiet"),  # another agent: its own visit
    ]
    blockfaces = [("busy", 1, 20), ("quiet", 1, 20), ("empty", 1, 20), ("outside", 2, 18)]
    tickets += _weekly("outside", MON_9, 52)
    return _con(tickets, blockfaces)


def _p(con, bf_id: str, how: int) -> float:
    return con.sql(f"select p from risk where blockface_id = '{bf_id}' and how = {how}").fetchall()[
        0
    ][0]


def test_visits_group_one_agents_tickets(con):
    rows = con.sql(
        "select agent, tickets from visits where blockface_id = 'quiet' order by agent, start_at"
    ).fetchall()
    assert rows == [("B", 3), ("B", 1), ("C", 1)]


def test_regular_pattern_shows_up(con):
    assert _p(con, "busy", MON_9) > 0.7
    assert _p(con, "busy", MON_9 + 24) < 0.05  # Tuesday 09:00: never visited
    assert _p(con, "busy", MON_9) > _p(con, "busy", 14) > _p(con, "busy", 15)


def test_every_cell_is_a_probability(con):
    n, lo, hi = con.sql("select count(*), min(p), max(p) from risk").fetchall()[0]
    assert n == 4 * schema.HOURS_PER_WEEK
    assert 0 <= lo and hi <= model.P_MAX


def test_no_data_leans_on_the_street(con):
    # 'empty' has no tickets but shares a street with 'busy', so Monday 09:00 still stands out.
    assert _p(con, "empty", MON_9) > _p(con, "empty", MON_9 + 24)
    assert _p(con, "empty", MON_9) < _p(con, "busy", MON_9)


def test_confidence(con):
    conf = dict(con.sql("select blockface_id, conf from conf").fetchall())
    assert conf["empty"] == 0
    assert conf["quiet"] == 0
    assert conf["busy"] >= 1
    # Curb in precinct 18, with no precinct-18 tickets in the data (a download of the
    # pilot precincts only): capped at low.
    assert conf["outside"] == 0


def test_confidence_not_capped_where_the_precinct_was_downloaded():
    tickets = _weekly("outside", MON_9, 52)
    con = _con(tickets + [("x", datetime(2024, 3, 4, 9), "A", "outside")], [("outside", 2, 18)], 18)
    assert dict(con.sql("select blockface_id, conf from conf").fetchall())["outside"] >= 1


def test_recent_data_counts_more():
    old = _weekly("a", MON_9, 26)  # the newest 26 Mondays
    recent_cells = _con(old, [("a", 1, 20)])
    p_recent = _p(recent_cells, "a", MON_9)
    oldest = [(s, t - timedelta(weeks=26), a, b) for s, t, a, b in old]  # the oldest 26
    p_old = _p(_con(oldest, [("a", 1, 20)]), "a", MON_9)
    assert p_recent > p_old


def test_geojson_follows_the_risk_contract(con, monkeypatch):
    con.sql("install spatial; load spatial")
    con.sql(
        "create or replace table bf as select *, 'W 1st St' as street, 'A Ave' as from_street, "
        "'B Ave' as to_street, 'N' as side, "
        "st_geomfromtext('LINESTRING(-73.98 40.78, -73.9790000001 40.781)') as geometry from bf"
    )
    monkeypatch.setattr(model, "BATCH", 3)  # more than one batch
    out = io.StringIO()
    assert model.write_geojson(con, out) == 4
    data = json.loads(out.getvalue())
    assert data["type"] == "FeatureCollection"
    assert [f["properties"]["id"] for f in data["features"]] == [
        "busy",
        "empty",
        "outside",
        "quiet",
    ]
    for f in data["features"]:
        props = f["properties"]
        assert list(props)[:6] == ["id", "street", "from_street", "to_street", "side", "conf"]
        assert set(props) == set(schema.RISK_PROPERTIES)
        assert props["conf"] in (0, 1, 2)
        assert all(0 <= p <= model.P_MAX for p in schema.unpack_hourly(props["h"]))
        assert f["geometry"] == {
            "type": "LineString",
            "coordinates": [[-73.98, 40.78], [-73.979, 40.781]],
        }


def test_street_profile_is_per_borough():
    # Street code 1 in two boroughs: a busy Manhattan street and a quiet Brooklyn one.
    # An empty block-face borrows only from its own borough's street.
    tickets = _weekly("mn_busy", MON_9, 52)
    blockfaces = [(1, "mn_busy", 1, 20), (1, "mn_empty", 1, 20), (3, "bk_empty", 1, 20)]
    con = _con(tickets, blockfaces)
    assert _p(con, "mn_empty", MON_9) > 2 * _p(con, "bk_empty", MON_9)


def test_visits_same_minute_tickets_stay_in_their_visit():
    # Several tickets written in the same minute, months after the agent's first one:
    # two visits, never one that spans the months between.
    first = datetime(2024, 1, 8, 9, 0)
    later = datetime(2024, 6, 3, 10, 0)
    tickets = [("0", first, "A", "a")] + [(str(i), later, "A", "a") for i in range(1, 9)]
    con = _con(tickets, [("a", 1, 20)])
    rows = con.sql("select start_at, end_at, tickets from visits order by start_at").fetchall()
    assert rows == [(first, first, 1), (later, later, 8)]


def _write_year(tmp_path, fy: int, tickets: list[tuple[str, datetime]]) -> None:
    """Clean tickets and their matches for one fiscal year, as load() reads them."""
    con = duckdb.connect()
    con.sql(
        "create table t (summons_number varchar, fiscal_year smallint, issued_at timestamp, "
        "issuer_code varchar, violation_code smallint, precinct smallint)"
    )
    con.executemany(
        "insert into t values (?, ?, ?, 'A', 21, 20)", [(s, fy, at) for s, at in tickets]
    )
    for folder, name, select in (
        ("tickets", "tickets", "*"),
        ("matches", "matches", "summons_number, 'a' as blockface_id"),
    ):
        out = tmp_path / folder / f"fy={fy}" / f"{name}.parquet"
        out.parent.mkdir(parents=True)
        con.sql(f"copy (select {select} from t) to '{out.as_posix()}' (format parquet)")


def test_load_reads_a_june_day_from_both_years(tmp_path, monkeypatch):
    june = datetime(2025, 6, 27, 9, 0)
    _write_year(tmp_path, 2025, [("old", june)])
    _write_year(tmp_path, 2026, [("early", june), ("new", datetime(2025, 7, 2, 9, 0))])
    bf = tmp_path / "blockfaces.parquet"
    duckdb.connect().sql(
        "install spatial; load spatial; "
        f"copy (select 'a' as blockface_id, 1 as boro, 1 as street_code, 20 as precinct, "
        "'W 1st St' as street, null as from_street, null as to_street, 'N' as side, "
        "st_geomfromtext('LINESTRING(0 0, 1 1)') as geometry) "
        f"to '{bf.as_posix()}' (format parquet)"
    )
    monkeypatch.setattr(model, "TICKETS_DIR", tmp_path / "tickets")
    monkeypatch.setattr(model, "MATCHES_DIR", tmp_path / "matches")
    monkeypatch.setattr(model, "BLOCKFACES_PARQUET", bf)

    def loaded(years):
        con = duckdb.connect()
        model.load(con, years)
        n = con.sql(f"select count(*) from tk where issued_at = timestamp '{june}'").fetchall()
        covered = con.execute("select count(*) from days where day = ?", [june.date()]).fetchall()
        return n[0][0], covered[0][0]

    assert loaded([2025, 2026]) == (2, 1)
    # Without FY2025 the day is left out: most of its tickets would be missing.
    assert loaded([2026]) == (1, 0)


def test_mistyped_future_dates_add_no_days(tmp_path, monkeypatch):
    for name, path in (
        ("TICKETS_DIR", "tickets"),
        ("MATCHES_DIR", "matches"),
        ("BLOCKFACES_PARQUET", "blockfaces.parquet"),
    ):
        monkeypatch.setattr(model, name, tmp_path / path)
    tickets = [(f"{d}-{i}", datetime(2025, 7, d, 9, i)) for d in (1, 2, 3) for i in range(20)]
    _write_year(tmp_path, 2026, [*tickets, ("typo", datetime(2026, 5, 3, 9))])
    con = duckdb.connect()
    con.sql("install spatial; load spatial")
    con.sql(f"""copy (select 'a' as blockface_id, 1 as boro, 1 as street_code, 20 as precinct,
        'S' as street, 'A' as from_street, 'B' as to_street, 'N' as side,
        st_point(0, 0) as geometry) to '{model.BLOCKFACES_PARQUET.as_posix()}' (format parquet)""")
    model.load(con, [2026])
    assert con.sql("select count(*), max(day)::varchar from days").fetchall() == [(3, "2025-07-03")]


def _all_tk(con, rows) -> None:
    con.sql("create table all_tk (issued_at timestamp, violation_code smallint)")
    con.executemany("insert into all_tk values (?, ?)", rows)


def test_drop_days(monkeypatch):
    holiday = START + timedelta(days=7 * 10 + 2)  # a Wednesday
    suspended = START + timedelta(days=7 * 20)  # a Monday without street cleaning
    gap = START + timedelta(days=7 * 30 + 1)  # a Tuesday without any tickets
    monkeypatch.setattr(model.holidays, "HOLIDAYS", {holiday: ("Test Day", False)})
    rows = []
    for d in DAYS:
        at = datetime.combine(d, datetime.min.time())
        if d != gap:
            rows += [(at + timedelta(hours=12), 40)] * 20
        if d.isoweekday() == 1 and d != suspended:
            rows += [(at + timedelta(hours=9), model.STREET_CLEANING)] * 60
    con = duckdb.connect()
    _all_tk(con, rows)
    con.sql("create table days (day date)")
    con.executemany("insert into days values (?)", [(d,) for d in DAYS])
    model.drop_days(con)
    off = dict(con.sql("select day, reason from days_off").fetchall())
    assert off == {holiday: "holiday", suspended: "suspended", gap: "gap"}
    assert con.sql("select count(*) from days").fetchall()[0][0] == len(DAYS) - 3


def test_add_block_only():
    con = duckdb.connect()
    cols = (
        "summons_number varchar, fiscal_year smallint, issued_at timestamp, "
        "issuer_code varchar, violation_code smallint, blockface_id varchar"
    )
    con.sql(f"create table tk ({cols})")
    con.sql(f"create table blk ({cols})")
    con.sql("create table days (day date)")
    con.executemany("insert into days values (?)", [(d,) for d in DAYS])
    sc = model.STREET_CLEANING
    # Street cleaning: north curb on Tuesdays 9am, south curb on Thursdays 9am.
    known = []
    for w in range(20):
        tue = datetime.combine(DAYS[-6], datetime.min.time()) - timedelta(weeks=w)
        known.append((f"n{w}", 2024, tue + timedelta(hours=9, minutes=15), "A", sc, "n"))
        thu = tue + timedelta(days=2)
        known.append((f"s{w}", 2024, thu + timedelta(hours=9, minutes=15), "A", sc, "s"))
    con.executemany("insert into tk values (?, ?, ?, ?, ?, ?)", known)
    tue = datetime.combine(DAYS[-6], datetime.min.time())
    side_less = [
        ("tue", tue + timedelta(hours=9, minutes=40), sc),  # north curb's cleaning hour
        ("wed", tue + timedelta(days=1, hours=9, minutes=40), sc),  # nobody cleans: no vote
        ("other", tue + timedelta(hours=9, minutes=40), 14),  # not street cleaning
    ]
    for summons, at, code in side_less:
        for curb in ("n", "s"):
            con.execute("insert into blk values (?, 2024, ?, 'B', ?, ?)", [summons, at, code, curb])
    model.add_block_only(con)
    added = con.sql(
        "select summons_number, blockface_id from tk "
        "where summons_number in ('tue', 'wed', 'other')"
    ).fetchall()
    assert added == [("tue", "n")]
