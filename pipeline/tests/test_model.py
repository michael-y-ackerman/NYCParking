from datetime import date, datetime, timedelta

import duckdb
import pytest

from nycparking import model, schema

# 2024-01-01 is a Monday. 52 weeks of data.
START = date(2024, 1, 1)
DAYS = [START + timedelta(days=i) for i in range(52 * 7)]
MON_9 = 9  # hour of the week: Monday 09:00


def _con(tickets, blockfaces) -> duckdb.DuckDBPyConnection:
    con = duckdb.connect()
    con.sql("create table tk (summons_number varchar, issued_at timestamp, "
            "issuer_code varchar, blockface_id varchar)")  # fmt: skip
    con.executemany("insert into tk values (?, ?, ?, ?)", tickets)
    con.sql("create table days (day date)")
    con.executemany("insert into days values (?)", [(d,) for d in DAYS])
    con.sql("create table bf (blockface_id varchar, street_code integer, precinct smallint)")
    con.executemany("insert into bf values (?, ?, ?)", blockfaces)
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
    assert conf["outside"] == 0  # curb outside the pilot precincts: capped at low


def test_recent_data_counts_more():
    old = _weekly("a", MON_9, 26)  # the newest 26 Mondays
    recent_cells = _con(old, [("a", 1, 20)])
    p_recent = _p(recent_cells, "a", MON_9)
    oldest = [(s, t - timedelta(weeks=26), a, b) for s, t, a, b in old]  # the oldest 26
    p_old = _p(_con(oldest, [("a", 1, 20)]), "a", MON_9)
    assert p_recent > p_old


def test_features_follow_the_risk_contract(con):
    line = {"type": "LineString", "coordinates": [[-73.98, 40.78], [-73.979, 40.781]]}
    source = {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "geometry": line,
                "properties": {
                    "blockface_id": bf,
                    "street": "W 1st St",
                    "from_street": "A Ave",
                    "to_street": "B Ave",
                    "side": "N",
                },
            }
            for bf in ("busy", "quiet", "empty", "outside")
        ],
    }
    data = model.features(con, source)
    fixed = {k for k in schema.RISK_PROPERTIES if k != "h{n}"}
    hourly = {f"h{n}" for n in range(schema.HOURS_PER_WEEK)}
    assert len(data["features"]) == 4
    for f in data["features"]:
        props = f["properties"]
        assert set(props) == fixed | hourly
        assert props["conf"] in (0, 1, 2)
        assert all(0 <= props[h] <= 1 for h in hourly)
