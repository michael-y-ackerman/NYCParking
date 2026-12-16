"""Turn raw ticket downloads into the clean-ticket format (schema.CLEAN_TICKET_COLUMNS).

Usage (from pipeline/):
    .venv/Scripts/python -m nycparking.clean            # every year in data/raw/
    .venv/Scripts/python -m nycparking.clean 2026 2016  # just these years

Reads data/raw/fy=YYYY/tickets.parquet, writes data/processed/tickets/fy=YYYY/tickets.parquet.

What cleaning does:
- Merges columns renamed between years (e.g. violation_in_front_of_or_opposite).
- Builds issued_at from issue_date + violation_time ("0914A" = 9:14 AM).
- Drops rows with a missing or impossible date/time, or a date outside the fiscal year.
  Exception: tickets dated up to EARLY_DAYS before July 1 are kept under their real date.
  The city files most late-June tickets in the next year's dataset.
- Drops such an early ticket if the previous year's raw file also has it, so a ticket
  is never in two years. (Clean a year again if you download the year before it later.)
- Drops camera tickets (see CAMERA): the model is about agents on foot or in cars.
- Normalizes county codes and street names; turns "0" codes into NULL.
- Keeps one row per summons_number.
"""

import argparse
import datetime as dt
import re
from dataclasses import dataclass
from pathlib import Path

import duckdb
import pyarrow as pa

from nycparking import config, schema

# Raw column name(s) for each clean column that is renamed between years.
# The first name present in a year's file is used.
RENAMED: dict[str, tuple[str, ...]] = {
    "front_or_opposite": ("violation_in_front_of_or_opposite", "violation_in_front_of_or"),
}

# Tickets dated this many days before their file's fiscal year are kept. Most are from
# the last week of June; much older dates are data-entry errors.
EARLY_DAYS = 31

# Camera tickets: agency V (DOT: speed, red light, bus lane) and M (MTA bus cameras), filed
# without a precinct. 43% of FY2026 citywide. Decision in PROJECT.md: model only tickets
# written by agents. A V or M ticket with a precinct is kept.
CAMERA = """(coalesce(upper(trim(issuing_agency)) in ('V', 'M'), false)
    and coalesce(try_cast(trim(violation_precinct) as integer), 0) = 0)"""

# violation_county spellings seen across years -> borough code used in the contract.
COUNTY_CODES: dict[str, str] = {
    "NY": "NY", "MN": "NY", "MAN": "NY", "NEWY": "NY", "NEW Y": "NY", "NYC": "NY",
    "MANHATTAN": "NY",
    "BX": "BX", "BRONX": "BX",
    "K": "K", "BK": "K", "KINGS": "K", "BROOKLYN": "K",
    "Q": "Q", "QN": "Q", "QNS": "Q", "QUEEN": "Q", "QUEENS": "Q",
    "R": "R", "ST": "R", "RICH": "R", "RICHMOND": "R", "STATEN ISLAND": "R",
}  # fmt: skip


# ---------------------------------------------------------------------------
# Street names
# ---------------------------------------------------------------------------

# Whole-word replacements, including the truncations the source makes (names are cut
# at 20 characters, e.g. "W/S of RIVERSIDE DRI").
_WORDS: dict[str, str] = {
    "AVENUE": "AVE", "AVENU": "AVE", "AVEN": "AVE", "AVEUNE": "AVE", "AV": "AVE", "AE": "AVE",
    "STREET": "ST", "STREE": "ST", "STRE": "ST", "STR": "ST",
    "DRIVE": "DR", "DRIV": "DR", "DRI": "DR",
    "PLACE": "PL", "PLAC": "PL",
    "BOULEVARD": "BLVD", "BOULEVAR": "BLVD", "BOULEVA": "BLVD", "BOULEV": "BLVD",
    "BOULE": "BLVD", "BOUL": "BLVD",
    "PARKWAY": "PKWY",
    "TERRACE": "TER",
    "CIRCLE": "CIR", "CIRCL": "CIR", "CIRC": "CIR",
    "SQUARE": "SQ",
}  # fmt: skip

# Whole-name aliases, applied after the word replacements.
_ALIASES: dict[str, str] = {
    "CPW": "CENTRAL PARK WEST",
    "CENTRAL PARK W": "CENTRAL PARK WEST",
    "CENTRAL PARK WES": "CENTRAL PARK WEST",
    "CENTRAL PARK WESWT": "CENTRAL PARK WEST",
    "WEST END": "WEST END AVE",
    "AMSTERDAM": "AMSTERDAM AVE",
    "AMSTERDAN": "AMSTERDAM AVE",
    "COLUMBUS": "COLUMBUS AVE",
    "RIVERSIDE": "RIVERSIDE DR",
}

# "W/S of ", "S/S ", "N/E ", "S.S ", "W/S" at the start: which side the agent noted,
# not part of the name.
_SIDE_PREFIX = re.compile(r"^(?:[NSEW]{1,2}\s*[/.]\s*(?:[NSEW]|S)\s*(?:OF\s+)?)(?=\S)")
_ORDINAL = re.compile(r"\b(\d+)(?:ST|ND|RD|TH)\b")
# "WEST 86", "W 86", "W86" ... a numbered street with a direction in front.
_NUMBERED = re.compile(r"^(?:(WEST|EAST|W|E)\s*)(\d+)(?:\s+(ST))?$")


def normalize_street(name: str | None) -> str | None:
    """Make spellings of one street agree: 'WEST 86 STREET', 'W 86th St' -> 'W 86 ST'.

    Conservative: anything it doesn't recognize is returned trimmed and upper-cased.
    Street codes (street_code1..3) remain the reliable way to identify a street.
    """
    if name is None:
        return None
    s = name.upper().strip()
    s = re.sub(r"\s+", " ", s)
    s = s.rstrip(".,;:- ")
    s = _SIDE_PREFIX.sub("", s).strip()
    if not s:
        return None
    s = _ORDINAL.sub(r"\1", s)
    s = " ".join(_WORDS.get(w, w) for w in s.split(" "))
    s = _ALIASES.get(s, s)
    m = _NUMBERED.match(s)
    if m:
        direction = "W" if m.group(1) in ("W", "WEST") else "E"
        s = f"{direction} {m.group(2)} ST"
    return s


# ---------------------------------------------------------------------------
# Times
# ---------------------------------------------------------------------------

# DuckDB macro: violation_time text -> TIME, or NULL if impossible.
#   "0914A" -> 09:14   "1205A" -> 00:05   "0130P" -> 13:30   "1240P" -> 12:40
#   "433P"  -> 16:33 (leading zero missing)
#   "0843"  -> 08:43 (no A/P: read as a 24-hour clock)
#   "1830P" -> 18:30 (already 24-hour, P is redundant)
#   "0015P" -> 12:15 (hour 00 with P: noon)
#   "25P", "013.P", "8730P", "1375A" -> NULL
_TIME_MACROS = (
    r"""
    create or replace macro _vt_parts(raw) as
        regexp_extract(upper(trim(raw)), '^(\d{1,2})(\d{2})([AP]?)$', ['h', 'mi', 'ap'])
    """,
    """
    create or replace macro _vt_time(h, mi, ap) as case
        when h is null or mi is null or mi > 59 or h > 23 then null
        when h > 12 and ap = 'A' then null
        when ap = 'P' and h between 1 and 11 then make_time(h + 12, mi, 0)
        when ap = 'P' and h = 0 then make_time(12, mi, 0)
        when ap = 'A' and h = 12 then make_time(0, mi, 0)
        else make_time(h, mi, 0)
    end
    """,
    """
    create or replace macro parse_violation_time(raw) as _vt_time(
        try_cast(_vt_parts(raw).h as integer),
        try_cast(_vt_parts(raw).mi as integer),
        _vt_parts(raw).ap
    )
    """,
)


def register_macros(con: duckdb.DuckDBPyConnection) -> None:
    for sql in _TIME_MACROS:
        con.sql(sql)


# ---------------------------------------------------------------------------
# Cleaning one year
# ---------------------------------------------------------------------------


@dataclass
class CleanStats:
    fiscal_year: int
    raw_rows: int
    bad_time: int
    bad_date: int
    outside_fy: int
    in_previous_year: int  # early tickets the previous year's file also has
    duplicates: int
    clean_rows: int
    early: int  # kept rows dated before the fiscal year
    camera: int = 0  # camera tickets, dropped first (the counts above leave them out)

    def __str__(self) -> str:
        dropped = self.raw_rows - self.camera - self.clean_rows
        return (
            f"FY{self.fiscal_year}: {self.raw_rows:,} raw -> {self.clean_rows:,} clean "
            f"(dropped {dropped:,} = {dropped / max(self.raw_rows, 1):.2%}: "
            f"{self.bad_time:,} bad/missing time, {self.bad_date:,} bad/missing date, "
            f"{self.outside_fy:,} outside the fiscal year, "
            f"{self.in_previous_year:,} already in the previous year, "
            f"{self.duplicates:,} duplicate or missing ticket IDs; "
            f"plus {self.camera:,} camera tickets left out); "
            f"{self.early:,} kept from before July 1"
        )


def _blank_to_null(col: str) -> str:
    return f"nullif(trim(\"{col}\"), '')"


def _zero_code(col: str) -> str:
    """Street code / precinct text -> integer, NULL for blank, non-numeric or 0."""
    return f'nullif(try_cast(trim("{col}") as integer), 0)'


def _county_sql() -> str:
    whens = " ".join(f"when '{k}' then '{v}'" for k, v in COUNTY_CODES.items())
    return f"case upper(trim(violation_county)) {whens} else null end"


def _select_sql(raw_cols: set[str], fy: int) -> str:
    """SELECT list mapping the raw view `raw` to the clean columns, plus helpers."""

    def pick(clean: str) -> str:
        for name in RENAMED.get(clean, (clean,)):
            if name in raw_cols:
                return name
        return ""

    def text(clean: str, upper: bool = True) -> str:
        col = pick(clean)
        if not col:
            return "null::varchar"
        expr = f"regexp_replace({_blank_to_null(col)}, '\\s+', ' ', 'g')"
        return f"upper({expr})" if upper else expr

    exprs = {
        "summons_number": f"{_blank_to_null('summons_number')}",
        "fiscal_year": f"{fy}::smallint",
        "issued_at": "issue_day + violation_tod",
        "violation_code": "try_cast(trim(violation_code) as smallint)",
        "violation_description": text("violation_description", upper=False),
        "issuing_agency": text("issuing_agency"),
        "issuer_code": "nullif(trim(issuer_code), '0')",
        "precinct": "try_cast(nullif(trim(violation_precinct), '') as smallint)",
        "county": _county_sql(),
        "house_number": text("house_number"),
        "street_name": "s.clean_name",
        "street_code1": _zero_code("street_code1"),
        "street_code2": _zero_code("street_code2"),
        "street_code3": _zero_code("street_code3"),
        "intersecting_street": text("intersecting_street", upper=False),
        "front_or_opposite": text("front_or_opposite"),
        "plate_type": text("plate_type"),
        "registration_state": text("registration_state"),
    }
    assert list(exprs) == list(schema.CLEAN_TICKET_COLUMNS), "keep in contract order"
    return ",\n".join(
        f"cast({expr} as {schema.CLEAN_TICKET_COLUMNS[name]}) as {name}"
        for name, expr in exprs.items()
    )


def clean_file(
    con: duckdb.DuckDBPyConnection,
    raw_file: Path,
    out_file: Path,
    fy: int,
    previous_raw_file: Path | None = None,
):
    """Clean one fiscal year's raw file into out_file. Returns CleanStats.

    previous_raw_file is the raw file of fiscal year fy - 1, if downloaded: early tickets
    it also has are left to that year.
    """
    register_macros(con)
    src = f"read_parquet('{raw_file.as_posix()}', hive_partitioning=false)"
    raw_cols = {r[0] for r in con.sql(f"describe select * from {src}").fetchall()}
    located = {"issuing_agency", "violation_precinct"} <= raw_cols
    con.sql(
        f"create or replace temp view raw as "
        f"select *, {CAMERA if located else 'false'} as camera from {src}"
    )
    for needed in ("issue_date", "violation_time", "summons_number", "street_name"):
        if needed not in raw_cols:
            raise ValueError(f"{raw_file}: missing column {needed}")

    # Street names: normalize each distinct spelling once, in Python.
    names = [r[0] for r in con.sql("select distinct street_name from raw").fetchall()]
    con.execute("create or replace temp table street_names (raw_name varchar, clean_name varchar)")
    names = [n for n in names if n is not None]
    # Through Arrow: a citywide year has ~100K spellings, too slow to insert one by one.
    arrow_names = pa.table(
        {
            "raw_name": pa.array(names, pa.string()),
            "clean_name": pa.array([normalize_street(n) for n in names], pa.string()),
        }
    )
    con.register("arrow_names", arrow_names)
    con.sql("insert into street_names select raw_name, clean_name from arrow_names")
    con.unregister("arrow_names")

    # issue_date: ISO from the API ("2026-04-02T00:00:00.000"); also accept MM/DD/YYYY.
    con.sql(
        """
        create or replace temp view parsed as
        select raw.*,
            coalesce(
                try_cast(left(trim(issue_date), 10) as date),
                try_strptime(trim(issue_date), '%m/%d/%Y')::date
            ) as issue_day,
            parse_violation_time(violation_time) as violation_tod
        from raw
        where not camera
        """
    )
    fy_start, fy_end = dt.date(fy - 1, 7, 1), dt.date(fy, 6, 30)
    first_day = fy_start - dt.timedelta(days=EARLY_DAYS)

    con.execute("create or replace temp table previous_ids (summons_number varchar)")
    if previous_raw_file:
        con.sql(
            f"""
            insert into previous_ids
            select trim(summons_number)
            from read_parquet('{previous_raw_file.as_posix()}', hive_partitioning=false)
            where nullif(trim(summons_number), '') is not null
            """
        )
    in_window = f"issue_day between date '{first_day}' and date '{fy_end}'"
    # Early rows that the previous year's file has too.
    repeated = f"""(issue_day < date '{fy_start}'
        and coalesce(trim(summons_number) in (select summons_number from previous_ids), false))"""
    counts = con.sql(
        f"""
        select count(*),
            count(*) filter (where violation_tod is null),
            count(*) filter (where violation_tod is not null and issue_day is null),
            count(*) filter (where violation_tod is not null and issue_day is not null
                and not {in_window}),
            count(*) filter (where violation_tod is not null and {in_window} and {repeated})
        from parsed
        """
    ).fetchall()[0]

    out_file.parent.mkdir(parents=True, exist_ok=True)
    con.sql(
        f"""
        copy (
            select {_select_sql(raw_cols, fy)}
            from parsed
            left join street_names s on s.raw_name = parsed.street_name
            where violation_tod is not null
              and {in_window}
              and not {repeated}
              and nullif(trim(summons_number), '') is not null
            qualify row_number() over (
                partition by trim(summons_number) order by issue_day, violation_tod
            ) = 1
            order by issued_at, summons_number
        ) to '{out_file.as_posix()}' (format parquet, compression zstd)
        """
    )
    clean_rows, early = con.sql(
        f"""select count(*), count(*) filter (where issued_at < date '{fy_start}')
            from read_parquet('{out_file.as_posix()}', hive_partitioning=false)"""
    ).fetchall()[0]
    (camera,) = con.sql("select count(*) from raw where camera").fetchall()[0]
    agent_rows, bad_time, bad_date, outside_fy, in_previous_year = counts
    dropped_before_ids = bad_time + bad_date + outside_fy + in_previous_year
    return CleanStats(
        fiscal_year=fy,
        raw_rows=agent_rows + camera,
        bad_time=bad_time,
        bad_date=bad_date,
        outside_fy=outside_fy,
        in_previous_year=in_previous_year,
        duplicates=agent_rows - dropped_before_ids - clean_rows,
        clean_rows=clean_rows,
        early=early,
        camera=camera,
    )


def clean_year(fy: int) -> CleanStats:
    raw_file = config.RAW_DIR / f"fy={fy}" / "tickets.parquet"
    out_file = config.PROCESSED_DIR / "tickets" / f"fy={fy}" / "tickets.parquet"
    if not raw_file.exists():
        raise SystemExit(f"No raw data for FY{fy}. Run: python -m nycparking.fetch {fy}")
    with duckdb.connect() as con:
        previous = config.RAW_DIR / f"fy={fy - 1}" / "tickets.parquet"
        return clean_file(con, raw_file, out_file, fy, previous if previous.exists() else None)


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("years", nargs="*", type=int, help="fiscal years (default: all raw)")
    args = parser.parse_args(argv)
    years = args.years or sorted(
        int(p.parent.name.removeprefix("fy=")) for p in config.RAW_DIR.glob("fy=*/tickets.parquet")
    )
    if not years:
        raise SystemExit("No raw data. Run: python -m nycparking.fetch 2026")
    for fy in years:
        print(clean_year(fy), flush=True)


if __name__ == "__main__":
    main()
