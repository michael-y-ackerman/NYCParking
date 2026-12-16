import datetime as dt

import duckdb
import pytest

from nycparking import clean, config, schema


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("West End Ave", "WEST END AVE"),
        ("WEST END AVENUE", "WEST END AVE"),
        ("WEST END AV", "WEST END AVE"),
        ("WEST END  AVE", "WEST END AVE"),
        ("WEST END", "WEST END AVE"),
        ("CPW", "CENTRAL PARK WEST"),
        ("Central Park West.", "CENTRAL PARK WEST"),
        ("CENTRAL PARK W", "CENTRAL PARK WEST"),
        ("W 87th St", "W 87 ST"),
        ("WEST 86 STREET", "W 86 ST"),
        ("W 103RD", "W 103 ST"),
        ("WEST 82", "W 82 ST"),
        ("E 63rd St", "E 63 ST"),
        ("W/S of RIVERSIDE DRI", "RIVERSIDE DR"),
        ("S/S W 94", "W 94 ST"),
        ("S.S 93 ST", "93 ST"),
        ("E/S WEST END AVE", "WEST END AVE"),
        ("Broadway", "BROADWAY"),
        ("12TH AVENUE", "12 AVE"),
        ("  ", None),
        (None, None),
    ],
)
def test_normalize_street(raw, expected):
    assert clean.normalize_street(raw) == expected


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("0914A", dt.time(9, 14)),
        ("1112A", dt.time(11, 12)),
        ("1205A", dt.time(0, 5)),
        ("0005A", dt.time(0, 5)),
        ("1240P", dt.time(12, 40)),
        ("0213P", dt.time(14, 13)),
        ("1159P", dt.time(23, 59)),
        ("0015P", dt.time(12, 15)),
        ("433P", dt.time(16, 33)),
        ("0843", dt.time(8, 43)),
        ("1830P", dt.time(18, 30)),
        (" 0914a ", dt.time(9, 14)),
        ("25P", None),
        ("013.P", None),
        ("8730P", None),
        ("1375A", None),
        ("0960A", None),
        ("", None),
        (None, None),
    ],
)
def test_parse_violation_time(raw, expected):
    con = duckdb.connect()
    clean.register_macros(con)
    assert con.execute("select parse_violation_time(?::varchar)", [raw]).fetchall()[0][0] == (
        expected
    )


def _raw_row(**overrides) -> dict[str, str | None]:
    row = {
        "summons_number": "1",
        "registration_state": "NY",
        "plate_type": "PAS",
        "issue_date": "2025-09-02T00:00:00.000",
        "violation_code": "21",
        "issuing_agency": "T",
        "street_code1": "13610",
        "street_code2": "35610",
        "street_code3": "0",
        "violation_precinct": "24",
        "issuer_code": "355672",
        "violation_time": "0914A",
        "violation_county": "NY",
        "house_number": "2487",
        "street_name": "Broadway",
        "intersecting_street": None,
        "violation_description": "21-No Parking (street clean)",
    }
    row.update(overrides)
    return row


def _write_raw(tmp_path, rows: list[dict], front_col: str):
    con = duckdb.connect()
    cols = list(rows[0]) + [front_col]
    con.execute(f"create table r ({', '.join(f'{c} varchar' for c in cols)})")
    for r in rows:
        con.execute(
            f"insert into r values ({', '.join('?' * len(cols))})",
            [*r.values(), "F"],
        )
    path = tmp_path / "raw.parquet"
    con.sql(f"copy r to '{path.as_posix()}' (format parquet)")
    return path


@pytest.mark.parametrize(
    "front_col", ["violation_in_front_of_or_opposite", "violation_in_front_of_or"]
)
def test_clean_file(tmp_path, front_col):
    rows = [
        _raw_row(),
        # dropped: impossible time, date outside FY2026, missing date
        _raw_row(summons_number="2", violation_time="25P"),
        _raw_row(summons_number="3", issue_date="2025-05-30T00:00:00.000"),  # 32 days early
        _raw_row(summons_number="4", issue_date=None),
        # kept, with cleanup
        _raw_row(
            summons_number="5",
            issue_date="06/30/2026",
            violation_time="1205A",
            issuer_code="0",
            street_code1="0",
            violation_county="MN",
            street_name="WEST 86 STREET",
            violation_description=" ",
        ),
        # duplicate ticket ID: one copy kept
        _raw_row(summons_number="1"),
        # camera tickets (no precinct) are left out; a V ticket with a precinct isn't one
        _raw_row(summons_number="6", issuing_agency="V", violation_precinct="0"),
        _raw_row(summons_number="7", issuing_agency="M", violation_precinct=None),
        _raw_row(summons_number="8", issuing_agency="V", violation_time="25P"),
    ]
    raw = _write_raw(tmp_path, rows, front_col)
    out = tmp_path / "out" / "tickets.parquet"
    con = duckdb.connect()
    stats = clean.clean_file(con, raw, out, 2026)

    assert (stats.raw_rows, stats.clean_rows, stats.camera) == (9, 2, 2)
    assert (stats.bad_time, stats.bad_date, stats.outside_fy, stats.duplicates) == (2, 1, 1, 1)

    src = f"read_parquet('{out.as_posix()}', hive_partitioning=false)"
    described = con.sql(f"describe select * from {src}").fetchall()
    assert [(r[0], r[1]) for r in described] == list(schema.CLEAN_TICKET_COLUMNS.items())

    got = {
        r[0]: r
        for r in con.sql(
            f"""select summons_number, issued_at, issuer_code, street_code1, county,
                       street_name, violation_description, front_or_opposite, fiscal_year,
                       street_code3
                from {src}"""
        ).fetchall()
    }
    assert set(got) == {"1", "5"}
    assert got["1"][1] == dt.datetime(2025, 9, 2, 9, 14)
    assert got["1"][3] == 13610
    assert got["1"][7] == "F"
    assert got["1"][8] == 2026
    assert got["1"][9] is None  # street code "0"
    assert got["5"][1:7] == (dt.datetime(2026, 6, 30, 0, 5), None, None, "NY", "W 86 ST", None)


def test_clean_keeps_early_tickets(tmp_path):
    june = "2025-06-27T00:00:00.000"
    previous = tmp_path / "previous"
    previous.mkdir()
    prev_raw = _write_raw(
        previous,
        [_raw_row(summons_number="3", issue_date=june)],
        "violation_in_front_of_or",
    )
    raw = _write_raw(
        tmp_path,
        [
            _raw_row(summons_number="1", issue_date="2025-05-31T00:00:00.000"),  # 31 days
            _raw_row(summons_number="2", issue_date=june),
            _raw_row(summons_number="3", issue_date=june),  # the previous year has it
            _raw_row(summons_number="4", issue_date="2025-05-30T00:00:00.000"),  # too early
            _raw_row(summons_number="5", issue_date="2026-07-01T00:00:00.000"),  # too late
        ],
        "violation_in_front_of_or",
    )
    out = tmp_path / "tickets.parquet"
    con = duckdb.connect()
    stats = clean.clean_file(con, raw, out, 2026, prev_raw)

    assert (stats.outside_fy, stats.in_previous_year, stats.duplicates) == (2, 1, 0)
    assert (stats.clean_rows, stats.early) == (2, 2)
    src = f"read_parquet('{out.as_posix()}', hive_partitioning=false)"
    rows = con.sql(f"select summons_number, issued_at, fiscal_year from {src}").fetchall()
    assert sorted(rows) == [
        ("1", dt.datetime(2025, 5, 31, 9, 14), 2026),
        ("2", dt.datetime(2025, 6, 27, 9, 14), 2026),
    ]


def _have_raw(fy: int) -> bool:
    return (config.RAW_DIR / f"fy={fy}" / "tickets.parquet").exists()


@pytest.mark.parametrize("fy", [2016, 2026])
def test_clean_real_year(tmp_path, fy):
    """End-to-end on a downloaded year (skipped if it hasn't been downloaded)."""
    if not _have_raw(fy):
        pytest.skip(f"no raw data for FY{fy}")
    out = tmp_path / "tickets.parquet"
    con = duckdb.connect()
    stats = clean.clean_file(con, config.RAW_DIR / f"fy={fy}" / "tickets.parquet", out, fy)
    assert stats.clean_rows / stats.raw_rows > 0.95

    src = f"read_parquet('{out.as_posix()}', hive_partitioning=false)"
    described = con.sql(f"describe select * from {src}").fetchall()
    assert [(r[0], r[1]) for r in described] == list(schema.CLEAN_TICKET_COLUMNS.items())
    (outside, null_ts, dupes, bad_county, front_null) = con.sql(
        f"""select
            count(*) filter (where issued_at::date not between
                date '{fy - 1}-07-01' - {clean.EARLY_DAYS} and date '{fy}-06-30'),
            count(*) filter (where issued_at is null),
            count(*) - count(distinct summons_number),
            count(*) filter (where county not in ('NY', 'BX', 'K', 'Q', 'R')),
            avg((front_or_opposite is null)::int)
        from {src}"""
    ).fetchall()[0]
    assert (outside, null_ts, dupes, bad_county) == (0, 0, 0, 0)
    assert front_null < 0.05  # the renamed column was picked up
