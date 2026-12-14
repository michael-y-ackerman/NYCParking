import duckdb
import pytest

from nycparking import rules, schema
from nycparking.rules import Rule, coverage, minutes_by_hour, parse_meter_hours, parse_sign

MON, TUE, WED, THU, FRI, SAT, SUN = range(7)


def _h(hh: int, mm: int = 0) -> int:
    return hh * 60 + mm


def _days(rule: Rule) -> set[int]:
    return {d for d, _, _ in rule.windows}


# ---------------------------------------------------------------------------
# Sign text
# ---------------------------------------------------------------------------
def test_street_cleaning():
    r = parse_sign(
        "NO PARKING (SANITATION BROOM SYMBOL) TUESDAY FRIDAY 11AM-12:30PM <-> (SUPERSEDES SP-360C)"
    )
    assert r.kind == "cleaning"
    assert r.windows == ((TUE, _h(11), _h(12, 30)), (FRI, _h(11), _h(12, 30)))


def test_except_sunday_after_the_times():
    r = parse_sign("NO PARKING (SANITATION BROOM SYMBOL) 7:30AM-8AM EXCEPT SUNDAY <->")
    assert _days(r) == {MON, TUE, WED, THU, FRI, SAT}
    assert {(s, e) for _, s, e in r.windows} == {(_h(7, 30), _h(8))}


def test_meter_with_limit():
    r = parse_sign("2 HMP 9AM-7PM EXCEPT SUNDAY --> (SUPERSEDES R7-182RBA)")
    assert (r.kind, r.limit_min) == ("meter", 120)
    assert _days(r) == {MON, TUE, WED, THU, FRI, SAT}


def test_days_before_each_group_of_times():
    r = parse_sign("3 HMP MONDAY-FRIDAY 4PM-10PM SATURDAY 8AM-10PM <->")
    assert r.windows == tuple((d, _h(16), _h(22)) for d in range(5)) + ((SAT, _h(8), _h(22)),)


def test_commercial_meter_and_noon():
    r = parse_sign("1 HMP COMMERCIAL VEHICLES ONLY 8AM-NOON EXCEPT SUNDAY")
    assert (r.kind, r.limit_min) == ("commercial", 60)
    assert r.windows[0] == (MON, _h(8), _h(12))


def test_anytime_and_no_times():
    for text in ("NO STANDING ANYTIME -->", "NO STANDING HOTEL LOADING ZONE"):
        r = parse_sign(text)
        assert r.kind == "no_standing"
        assert r.windows == tuple((d, 0, 1440) for d in range(7))


def test_school_days():
    r = parse_sign("NO STANDING SCHOOL DAYS 7AM-4PM --> (SUPERSEDES SP-279CA)")
    assert r.school_days
    assert _days(r) == {MON, TUE, WED, THU, FRI}


def test_reserved_and_commercial_kinds():
    assert parse_sign("STAR (SYMBOL) AVO POLICE DEPARTMENT").kind == "reserved"
    assert parse_sign("CROSS (SYMBOL) DOCTOR LICENSE PLATES ONLY").kind == "reserved"
    assert parse_sign("TRUCK (SYMBOL) TRUCK LOADING ONLY MONDAY-FRIDAY 7AM-7PM").kind == (
        "commercial"
    )
    assert parse_sign("NO STOPPING ANYTIME <-> (SUPERSEDES SP-14A)").kind == "no_stopping"
    assert parse_sign("1 HOUR PARKING 9AM-7PM EXCEPT SUNDAY").limit_min == 60


def test_bus_stop_with_a_rider_is_kept():
    text = "NO STANDING HANDICAP BUS STOP(SYMBOL) W/4 ROUTES +(15X12,4 ROUTE RIDER-IF NECESSARY)"
    assert parse_sign(text).kind == "no_standing"


def test_not_rules():
    for text in (
        "PAY-BY-CELL LOCATOR NUMBER",
        "LOCAL MTA BUS ROUTE PANEL (TEXT TO BE MODIFIED AS REQUESTED)",
        "METERS ARE NOT IN EFFECT ABOVE TIMES (TO BE USED ONLY FOR CONFLICTING ...)",
        "BACK IN ANGLE PARKING ONLY",
        "NO STANDING ANYTIME HARD HAT (SYMBOL) TEMPORARY CONSTRUCTION REGULATION",
        "Description Not Available",
        None,
    ):
        assert parse_sign(text) is None, text


def test_past_midnight_splits_into_the_next_day():
    r = parse_sign("TRUCK (SYMBOL) TRUCK LOADING ONLY 10PM-6AM ALL DAYS SUNDAY 6AM-10PM")
    assert (MON, 0, _h(6)) in r.windows  # Sunday 10PM runs into Monday
    assert (MON, _h(22), 1440) in r.windows
    assert (SUN, 0, 1440) in r.windows  # 0-6, 6-22, 22-24 merged


def test_days_at_the_end():
    r = parse_sign("NO STANDING 9AM-5PM MON THRU FRI EXCEPT AUTHORIZED VEHICLES")
    assert _days(r) == {MON, TUE, WED, THU, FRI}


def test_months_and_midnight():
    r = parse_sign("NO STANDING MAY-JULY SUNDAY 10AM-8PM <->")
    assert r.months == (5, 6, 7)
    assert r.windows == ((SUN, _h(10), _h(20)),)
    assert parse_sign("2 HMP 7PM-MIDNIGHT EXCEPT SUNDAY").windows[0] == (MON, _h(19), 1440)


def test_other_times_means_all_week():
    r = parse_sign("TRUCK LOADING ONLY MONDAY-FRIDAY 7AM-6PM OTHER TIMES NO STANDING")
    assert r.windows == tuple((d, 0, 1440) for d in range(7))


# ---------------------------------------------------------------------------
# Meter hours
# ---------------------------------------------------------------------------
def test_meter_hours_commercial_then_passenger():
    com, pas = parse_meter_hours("2HR Com Mon-Sat 0700-1300 / 2HR Pas Mon-Sat 1300-1900")
    assert (com.kind, com.limit_min, com.windows[0]) == ("commercial", 120, (MON, _h(7), _h(13)))
    assert (pas.kind, pas.windows[-1]) == ("meter", (SAT, _h(13), _h(19)))


def test_meter_hours_inherit_days():
    _, pas = parse_meter_hours("1HR Com Mon-Fri 0800-1600 / 3HR Pas 1600-2200 Sat 0800-2200")
    assert pas.limit_min == 180
    assert (FRI, _h(16), _h(22)) in pas.windows
    assert (SAT, _h(8), _h(22)) in pas.windows
    assert (SUN, _h(16), _h(22)) not in pas.windows


def test_meter_hours_shared_and_minutes():
    com, pas = parse_meter_hours("3HR Com, 2HR Pas Mon, Tue, Thur, Fri 0900-2000")
    assert com.windows == pas.windows
    assert _days(pas) == {MON, TUE, THU, FRI}
    (short,) = parse_meter_hours("30Min Com Mon-Sat 0600-2200")
    assert short.limit_min == 30
    assert parse_meter_hours(None) == []


def test_minutes_by_hour():
    assert minutes_by_hour(((TUE, _h(11), _h(12, 30)),)) == {24 + 11: 60, 24 + 12: 30}
    assert minutes_by_hour(((SUN, _h(23, 45), 1440),)) == {167: 15}


# ---------------------------------------------------------------------------
# Coverage along the curb and confidence
# ---------------------------------------------------------------------------
def test_coverage():
    assert coverage([(0.1, 0), (0.6, 0)]) == 1.0  # "<->" signs along the whole curb
    assert coverage([(0.7, 1)]) == 0.3  # "-->" from 0.7 to the end
    assert coverage([(0.2, -1)]) == 0.2  # "<--" from the start to 0.2
    assert coverage([(0.5, 1), (0.6, 0), (0.75, -1)]) == 0.25  # a zone mid-block
    assert coverage([(0.1, -1), (0.9, 1)]) == pytest.approx(0.2)  # both corners


def test_rule_confidence():
    assert rules.rule_confidence(0, [], False) == 0
    assert rules.rule_confidence(5, [(100, 0.97), (0, None)], False) == 2
    assert rules.rule_confidence(5, [(100, 0.97)], True) == 1  # cleaning from tickets
    assert rules.rule_confidence(5, [(100, 0.8)], False) == 1
    assert rules.rule_confidence(5, [(12, 0.0)], False) == 1  # a few unexplained tickets
    assert rules.rule_confidence(5, [(100, 0.2)], False) == 0  # many


# ---------------------------------------------------------------------------
# End to end on a made-up block: Amsterdam Ave between W 1st and W 2nd St
# ---------------------------------------------------------------------------
E, W = -73.97995, -73.98005
SIGNS = [
    # order, text, lon, lat (None: no coordinates), side, distance, arrow
    ("P1", "NO PARKING (SANITATION BROOM SYMBOL) MONDAY THURSDAY 8AM-9:30AM <->",
     E + 0.00002, 40.7803, "E", 70, None),
    ("P1", "NO PARKING (SANITATION BROOM SYMBOL) MONDAY THURSDAY 8AM-9:30AM <->",
     E + 0.00002, 40.7807, "E", 220, None),
    ("P1", "NO STANDING ANYTIME -->", E + 0.00002, 40.7807, "E", 220, "North"),
    ("P1", "PAY-BY-CELL LOCATOR NUMBER", E + 0.00002, 40.7807, "E", 220, None),
    ("P1", "NO STOPPING ANYTIME <->", None, None, "E", 10, None),
    ("P2", "NO PARKING (SANITATION BROOM SYMBOL) TUESDAY FRIDAY 8AM-9:30AM <->",
     W - 0.00002, 40.7805, "W", 140, None),
]  # fmt: skip


@pytest.fixture
def files(tmp_path, monkeypatch):
    con = duckdb.connect()
    con.sql("load spatial")
    bf = tmp_path / "blockfaces.parquet"
    con.sql(f"""
        copy (
            select * from (values
                ('A_E', 1::smallint, 11710, 'Amsterdam Ave', 'E', 'W 1st St', 'W 2nd St',
                 'LINESTRING({E} 40.7801, {E} 40.7809)'),
                ('A_W', 1::smallint, 11710, 'Amsterdam Ave', 'W', 'W 2nd St', 'W 1st St',
                 'LINESTRING({W} 40.7809, {W} 40.7801)'),
                ('S1', 1::smallint, 1, 'W 1st St', 'S', 'Amsterdam Ave', 'Columbus Ave',
                 'LINESTRING(-73.9799 40.78005, -73.979 40.78005)')
            ) v(blockface_id, boro, street_code, street, side, from_street, to_street, wkt)
        ) to '{bf.as_posix()}' (format parquet)
    """)
    con.sql(f"""
        copy (select *, 290.0 as length_ft, st_geomfromtext(wkt) as geometry
              from '{bf.as_posix()}') to '{bf.as_posix()}' (format parquet)
    """)

    def state_plane(lon, lat):
        if lon is None:
            return None, None
        x, y = con.sql(f"""
            with p as (select st_transform(st_point({lon}, {lat}), 'EPSG:4326', 'EPSG:2263',
                                           always_xy := true) as g)
            select st_x(g), st_y(g) from p
        """).fetchall()[0]
        return str(x), str(y)

    sign_rows = []
    for order, text, lon, lat, side, dist, arrow in SIGNS:
        x, y = state_plane(lon, lat)
        frm, to = ("WEST    1 STREET", "WEST    2 STREET")
        sign_rows.append((order, text, x, y, side, str(dist), arrow, frm, to, "2024-05-01"))
    signs = tmp_path / "signs.parquet"
    con.sql(
        "create table s (order_number varchar, sign_description varchar, sign_x_coord varchar, "
        "sign_y_coord varchar, side_of_street varchar, distance_from_intersection varchar, "
        "arrow_direction varchar, from_street varchar, to_street varchar, "
        "order_completed_on_date varchar)"
    )
    con.executemany("insert into s values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", sign_rows)
    con.sql(f"""
        copy (select *, 'AMSTERDAM AVENUE' as on_street, 'Manhattan' as borough from s)
        to '{signs.as_posix()}' (format parquet)
    """)
    mx, my = state_plane(W - 0.00002, 40.7802)
    meters = tmp_path / "meters.parquet"
    con.sql(f"""
        copy (select '1' as meter_number, '2HR Pas Mon-Sat 0900-1900' as meter_hours,
                     'Active' as status, 'On Street' as facility, '{mx}' as x, '{my}' as y,
                     'AMSTERDAM AVENUE' as on_street, 'W' as side_of_street)
        to '{meters.as_posix()}' (format parquet)
    """)
    # No tickets for the check.
    monkeypatch.setattr(rules, "TICKETS_DIR", tmp_path / "none")
    monkeypatch.setattr(rules, "MATCHES_DIR", tmp_path / "none")
    return bf, signs, meters, tmp_path / "rules"


def test_build_writes_contract_6(files):
    bf, signs, meters, out = files
    summary = rules.build(bf, signs, meters, out)
    con = duckdb.connect()
    for name, columns in (
        (schema.RULES_FILE, schema.RULE_COLUMNS),
        (schema.RULE_CALENDAR_FILE, schema.RULE_CALENDAR_COLUMNS),
        (schema.RULE_CONFIDENCE_FILE, schema.RULE_CONFIDENCE_COLUMNS),
    ):
        got = con.sql(f"describe select * from '{(out / name).as_posix()}'").fetchall()
        assert [(c, t) for c, t, *_ in got] == list(columns.items()), name

    found = {
        (b, k): (cov, src, n)
        for b, k, cov, src, n in con.sql(
            f"select blockface_id, kind, coverage, source, n_signs "
            f"from '{(out / schema.RULES_FILE).as_posix()}'"
        ).fetchall()
    }
    assert found[("A_E", "cleaning")] == (1.0, "signs", 2)
    cov, _, _ = found[("A_E", "no_standing")]
    assert 0.15 < cov < 0.35  # "-->" north from about 3/4 along the curb
    assert found[("A_E", "no_stopping")][1:] == ("signs", 1)  # matched by street names
    assert found[("A_W", "cleaning")] == (1.0, "signs", 1)
    assert found[("A_W", "meter")] == (1.0, "meters", 1)
    assert len(found) == 5  # the pay-by-cell sign isn't a rule

    cal = con.sql(
        f"select hour_of_week, minutes from '{(out / schema.RULE_CALENDAR_FILE).as_posix()}' "
        "where blockface_id = 'A_E' and kind = 'cleaning' order by 1"
    ).fetchall()
    assert cal == [(8, 60), (9, 30), (3 * 24 + 8, 60), (3 * 24 + 9, 30)]

    conf = dict(
        con.sql(
            f"select blockface_id, rule_conf "
            f"from '{(out / schema.RULE_CONFIDENCE_FILE).as_posix()}'"
        ).fetchall()
    )
    assert conf == {"A_E": 2, "A_W": 2, "S1": 0}
    assert summary["with_sign_rules"] == 2
    assert summary["no_rules"] == 1


def test_school_day_rule_not_in_force_when_schools_are_closed():
    con = duckdb.connect()
    school = Rule("no_standing", ((0, 420, 960),), school_days=True)
    rules._windows_table(con, [rules.CurbRule("A", school, 1.0, 1, "signs", "")])
    con.sql(
        "create temp table tickets as select 'A' as blockface_id, 14 as code, day::date as day, "
        "0 as weekday, 600 as minute, month(day::date) as month "
        "from (values ('2026-03-02'), ('2026-04-06')) v(day)"  # school day, spring recess
    )
    rules._table(con, "school_off", [{"day": "2026-04-06"}], {"day": "DATE"})
    assert rules.ticket_checks(con)["no_standing"]["A"] == (2, 0.5)
