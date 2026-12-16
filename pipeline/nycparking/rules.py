"""Parking rules per block-face, from DOT's parking signs and meters (R1).

Usage (from pipeline/):
    .venv/Scripts/python -m nycparking.rules            # build rules for the pilot block-faces
    .venv/Scripts/python -m nycparking.rules --refresh  # download the sign and meter data again

Downloads (once) DOT's "Parking Regulation Locations and Signs" and "Parking Meters
Locations and Status" for the borough into data/raw/dot_signs/ and data/raw/dot_meters/.
Writes contract 6 (schema.RULE_*) to data/processed/rules/:
- rules.parquet: one row per block-face and rule, with its few weekly time windows.
- calendar.parquet: the same rules by hour of the week (minutes in force per hour).
- confidence.parquet: one row per block-face: how many signs it has, and how well the
  tickets written there agree with the parsed rules (rule_conf 0-2).

How it works:
1. Sign text is parsed into a rule: a kind (street cleaning, no parking, ...), weekly
   time windows, an optional time limit, months and a school-days flag. Information
   panels (bus routes, pay-by-cell numbers, ...) aren't rules and are skipped.
2. Each sign goes to the nearest block-face with the same street name and side
   (signs carry State Plane coordinates). Signs without coordinates use their order's
   street, cross streets and side.
3. Along each curb, a rule's signs and their arrows give the stretch it covers ("-->"
   starts or ends a stretch, "<->" sits inside one). coverage = the share of the curb.
4. Active meters fill in meter hours where no meter sign was matched.
5. Where a curb has no street-cleaning sign, its FY2026 street-cleaning tickets stand in
   (source 'tickets'): weekday hours with many cleaning tickets.
6. The tickets check the signs: the share of cleaning tickets inside the cleaning
   windows, and of meter tickets inside meter hours, sets rule_conf. School-day rules
   don't count on days schools are closed (school_calendar.py).
"""

import argparse
import re
from collections import defaultdict
from dataclasses import dataclass

import duckdb
import pyarrow as pa
import pyarrow.parquet as pq

from nycparking import config, schema, school_calendar
from nycparking.blockfaces import display_name

SIGNS_DATASET = "nfid-uabd"  # Parking Regulation Locations and Signs
METERS_DATASET = "693u-uax6"  # Parking Meters Locations and Status
SIGNS_DIR = config.RAW_DIR / "dot_signs"
METERS_DIR = config.RAW_DIR / "dot_meters"
BLOCKFACES_FILE = config.PROCESSED_DIR / "blockfaces" / "blockfaces.parquet"
TICKETS_DIR = config.PROCESSED_DIR / "tickets"
MATCHES_DIR = config.PROCESSED_DIR / "matches"
OUT_DIR = config.PROCESSED_DIR / "rules"

# The year whose tickets check the signs. Signs change, so the newest full year.
CHECK_YEAR = 2026
# A sign this far (feet) from every curb of its street and side isn't matched. Up to
# FAR_SIGN_FT is allowed beside a curb (not past its ends): on wide drives like Riverside
# Dr the signs stand 100-200 ft from our curb line.
MAX_SIGN_FT = 100.0
FAR_SIGN_FT = 250.0
# ... and one whose street name matches no block-face may go to any curb of the same
# side this close (DOT and LION sometimes name a street differently).
NEARBY_SIGN_FT = 40.0
# Grid for finding the curbs near a point (table bf_cells): without it, citywide, every
# sign is compared with every curb. Any search radius up to FAR_SIGN_FT works.
CELL_FT = 500.0
# Ticket checks need this many tickets on a curb to say anything.
MIN_CHECK_TICKETS = 10
# Ticket fallback for cleaning windows: a weekday hour with this many cleaning tickets
# and this share of the curb's cleaning tickets.
FALLBACK_MIN_TICKETS = 10
FALLBACK_MIN_SHARE = 0.15
CALENDAR_BATCH = 500_000  # calendar rows held in Python at a time

# Ticket violation codes for each check, and the rule kinds that make them legal to write.
CHECKS: dict[str, tuple[tuple[int, ...], tuple[str, ...]]] = {
    "cleaning": ((21,), ("cleaning",)),
    "meter": ((37, 38), ("meter",)),  # expired meter, no meter receipt
}
# Reported only (not used in rule_conf): other ticket types against other rule kinds.
EXTRA_CHECKS: dict[str, tuple[tuple[int, ...], tuple[str, ...]]] = {
    # 16 no standing (commercial vehicles), 31 commercial meter zone, 42 expired meter
    # and 69 no meter receipt in a commercial meter zone.
    "commercial": ((16, 31, 42, 69), ("commercial",)),
    "no_standing": ((14, 19), ("no_standing", "no_stopping")),
    "no_parking": ((20,), ("no_parking", "no_standing", "no_stopping", "cleaning")),
}

# ---------------------------------------------------------------------------
# Parsing sign and meter text
# ---------------------------------------------------------------------------
MINUTES_PER_DAY = 24 * 60
ALL_DAYS = frozenset(range(7))
WEEKDAYS = frozenset(range(5))

_DAY_NAMES = {
    "MONDAY": 0, "MON": 0, "TUESDAY": 1, "TUES": 1, "TUE": 1, "WEDNESDAY": 2, "WED": 2,
    "THURSDAY": 3, "THURS": 3, "THUR": 3, "THU": 3, "FRIDAY": 4, "FRI": 4, "SATURDAY": 5, "SAT": 5,
    "SUNDAY": 6, "SUN": 6,
}  # fmt: skip
_MONTH_NAMES = {
    "JANUARY": 1, "JAN": 1, "FEBRUARY": 2, "FEB": 2, "MARCH": 3, "MAR": 3, "APRIL": 4,
    "APR": 4, "MAY": 5, "JUNE": 6, "JUN": 6, "JULY": 7, "JUL": 7, "AUGUST": 8, "AUG": 8,
    "SEPTEMBER": 9, "SEPT": 9, "SEP": 9, "OCTOBER": 10, "OCT": 10, "NOVEMBER": 11,
    "NOV": 11, "DECEMBER": 12, "DEC": 12,
}  # fmt: skip

_DAY = "(?:" + "|".join(sorted(_DAY_NAMES, key=len, reverse=True)) + r")\b"
_MONTH = "(?:" + "|".join(sorted(_MONTH_NAMES, key=len, reverse=True)) + r")\b"
_DAY_ITEM = rf"{_DAY}(?:\s*(?:-|THRU|TO)\s*{_DAY})?"
_DAY_LIST = rf"{_DAY_ITEM}(?:\s*(?:&|AND|,)?\s*{_DAY_ITEM})*"
# 9AM, 8:30AM, NOON, MIDNIGHT (signs) or 0830, 830 (meters).
_TIME = r"(?:\d{1,2}(?::\d\d)?\s*[AP]M|NOON|MIDNIGHT|\d{3,4})"
_MONTH_RANGE = re.compile(rf"\b({_MONTH})(?:\s*\d{{1,2}})?\s*-\s*({_MONTH})(?:\s*\d{{1,2}})?")

_TOKENS = re.compile(
    rf"""
    (?P<except>\bEXCEPT\s+(?P<except_days>{_DAY_LIST}))
  | (?P<all>\bALL\s+DAYS\b|\bINCLUDING\s+SUNDAY\b|\bDAILY\b)
  | (?P<school>\bSCHOOL\s+DAYS\b)
  | (?P<anytime>\bANYTIME\b)
  | (?P<time>(?<![\d:])(?P<t1>{_TIME})\s*-\s*(?P<t2>{_TIME})(?![\d:]))
  | (?P<days>\b{_DAY_LIST})
    """,
    re.VERBOSE,
)

# Text in signs that's about the sign, not the rule.
_NOISE = re.compile(
    r"\((?:SUPERSEDE|SYPERSEDE|REPLACED|THIS SMO|REQUIRES|REVISED|PUBLIC SCHOOL|PRIVATE SCHOOL)"
    r"[^)]*\)|<-+>|-+>|<-+|W/ ?SINGLE ARROW|\(SINGLE ARROW\)"
)
# TODO(follow-up): "METERS ARE NOT IN EFFECT ABOVE TIMES" riders (626 in Manhattan) suspend
# the meter during street cleaning on that curb. Not modeled: no one may park then anyway.
# Signs that aren't parking rules: bus route panels, pay-by-cell numbers, information
# signs, riders, angle-parking instructions, idling warnings. Bus stop signs are kept
# even when they mention a route panel or rider. Temporary construction signs (HARD HAT)
# are skipped too: the dataset doesn't say when they end.
_NOT_A_RULE = re.compile(
    r"PANEL|PAY-BY-CELL|METERS ARE NOT IN EFFECT|INFORMATION|RIDER|BACK IN|REVERSE CURVE"
    r"|REAL TIME|NO BUS LAYOVER|IDLING LAW|^NO ENGINE IDLING|MICROHUB SIGN"
    r"|CURBSIDE EV CHARGING SIGN|DESCRIPTION NOT AVAILABLE|^\S+\s*/\s*\S+ LTD"
)
_TEMPORARY = re.compile(r"HARD ?HAT|TEMPORARY CONSTRUCTION")
# Spots reserved for someone else (authorized vehicles, taxis, doctors, carshare,
# EV charging, ...): for an ordinary car they're no standing.
_RESERVED = re.compile(
    r"\bAVO\b|AUTHORIZED VEHICLES ONLY|LICENSE PLATES|AMBULETTE|AMBULANCE|TAXI|\bFHV\b"
    r"|FARMERS MARKET|CHARGING ONLY|CARSHARE|MICROHUB|LAYOVER ONLY|ARCHDIOCESE|LOADING ONLY"
    r"|PERMIT ONLY|VEHICLES$"
)
_COMMERCIAL = re.compile(r"TRUCK LOADING ONLY|COMMERCIAL VEHICLES ONLY|EXCEPT TRUCKS")
_TOW = re.compile(r"\bTOW[- ]?AWAY\b")
_METER = re.compile(r"\b(\d+)\s*HMP\b")
_TIME_LIMIT = re.compile(r"\b(\d+)\s*(HOUR|MINUTE)S?\s+PARKING\b")

KINDS = (
    "cleaning",  # no parking for street cleaning (the broom symbol)
    "no_parking",
    "no_standing",  # includes bus stops, hotel loading and fire zones
    "no_stopping",
    "meter",  # metered parking, pay up to limit_min
    "time_limit",  # free parking up to limit_min
    "commercial",  # commercial vehicles only (truck loading, commercial meters)
    "reserved",  # authorized vehicles, taxis, carshare, EV charging, ... only
)


@dataclass(frozen=True)
class Rule:
    kind: str
    # (weekday 0 = Monday, start minute, end minute), end > start, within one day.
    windows: tuple[tuple[int, int, int], ...]
    limit_min: int | None = None  # meters and time limits
    months: tuple[int, ...] | None = None  # None = all year
    # Only on school days (stored as Monday-Friday; school_calendar.school_day says which).
    school_days: bool = False
    # The sign says TOW-AWAY ZONE. TODO(follow-up): only 2 of Manhattan's 76k signs do, so
    # W25's tow-away flag needs another source.
    tow_away: bool = False


def clean_text(text: str) -> str:
    """Sign text without supersedes notes, arrows and extra spaces, upper case."""
    return " ".join(_NOISE.sub(" ", text.upper()).split())


def _minutes(t: str, *, end: bool) -> int:
    t = t.replace(" ", "")
    if t == "NOON":
        return 12 * 60
    if t == "MIDNIGHT":
        return MINUTES_PER_DAY if end else 0
    if t.endswith(("AM", "PM")):
        hh, _, mm = t[:-2].partition(":")
        h = int(hh) % 12 + (12 if t.endswith("PM") else 0)
        m = h * 60 + int(mm or 0)
    else:  # 24-hour clock without colon: '0830', '830', '2400'
        m = int(t[:-2]) * 60 + int(t[-2:])
    return MINUTES_PER_DAY if end and m == 0 else min(m, MINUTES_PER_DAY)


def _days(spec: str) -> frozenset[int]:
    """'MONDAY-FRIDAY', 'MONDAY THURSDAY', 'SATURDAY & SUNDAY', 'MON THRU FRI' -> weekdays."""
    out: set[int] = set()
    for m in re.finditer(_DAY_ITEM, spec):
        names = re.findall(_DAY, m.group(0))
        a = _DAY_NAMES[names[0]]
        b = _DAY_NAMES[names[-1]]
        out.update(range(a, b + 1) if a <= b else [*range(a, 7), *range(0, b + 1)])
    return frozenset(out)


def _months(text: str) -> tuple[tuple[int, ...] | None, str]:
    """Months a sign applies ('MAY-JULY', 'JUNE 1-NOV 30'), and the text without them."""
    m = _MONTH_RANGE.search(text)
    if not m:
        return None, text
    a, b = _MONTH_NAMES[m.group(1)], _MONTH_NAMES[m.group(2)]
    months = tuple(range(a, b + 1)) if a <= b else (*range(a, 13), *range(1, b + 1))
    return months, text[: m.start()] + " " + text[m.end() :]


def parse_schedule(
    text: str, default_days: frozenset[int] = ALL_DAYS
) -> tuple[list[tuple[frozenset[int], int, int]], bool]:
    """Day and time groups in a sign's text, and whether it's school days only.

    Days before the times apply to them ('MONDAY-FRIDAY 7AM-10AM 4PM-7PM'); so do
    'EXCEPT SUNDAY' and 'ALL DAYS' after them, and days at the very end
    ('9AM-5PM MON THRU FRI'). Times with no days get default_days. No times at all
    means all day ('NO STANDING ANYTIME', 'TRUCK LOADING ONLY', 'SUNDAY').
    Returns [(days, start minute, end minute)]; an end at or before the start runs
    past midnight.
    """
    tokens = list(_TOKENS.finditer(text))
    groups: list[tuple[frozenset[int], int, int]] = []
    pending: list[tuple[int, int]] = []  # times waiting for their days
    days: frozenset[int] | None = None
    school = False

    for i, tok in enumerate(tokens):
        if tok.group("time"):
            t = (_minutes(tok.group("t1"), end=False), _minutes(tok.group("t2"), end=True))
            if days is None:
                pending.append(t)
            else:
                groups.append((days, *t))
            continue
        if tok.group("anytime"):
            groups.append((days or ALL_DAYS, 0, MINUTES_PER_DAY))
            continue
        if tok.group("except"):
            spec = ALL_DAYS - _days(tok.group("except_days"))
        elif tok.group("all"):
            spec = ALL_DAYS
        elif tok.group("school"):
            spec, school = WEEKDAYS, True
        else:
            spec = _days(tok.group("days"))
        more_times = any(t.group("time") for t in tokens[i + 1 :])
        postfix = bool(tok.group("except") or tok.group("all")) or not more_times
        if pending and postfix:
            groups += [(spec, *t) for t in pending]
            pending = []
            days = None
        else:
            groups += [(default_days, *t) for t in pending]
            pending = []
            days = spec
    groups += [(days or default_days, *t) for t in pending]
    if not groups:
        groups = [(days or default_days, 0, MINUTES_PER_DAY)]
    return groups, school


def _windows(groups: list[tuple[frozenset[int], int, int]]) -> tuple[tuple[int, int, int], ...]:
    """Day groups to sorted, merged (weekday, start, end) windows; overnight ones split."""
    by_day: dict[int, list[tuple[int, int]]] = defaultdict(list)
    for days, start, end in groups:
        for d in days:
            if end > start:
                by_day[d].append((start, end))
            else:  # past midnight: the rest of this day and the start of the next
                by_day[d].append((start, MINUTES_PER_DAY))
                if end > 0:
                    by_day[(d + 1) % 7].append((0, end))
    out = []
    for d in sorted(by_day):
        spans = sorted(by_day[d])
        merged = [list(spans[0])]
        for s, e in spans[1:]:
            if s <= merged[-1][1]:
                merged[-1][1] = max(merged[-1][1], e)
            else:
                merged.append([s, e])
        out += [(d, s, e) for s, e in merged]
    return tuple(out)


def parse_sign(text: str | None) -> Rule | None:
    """A DOT sign description to a Rule, or None if it isn't a parking rule."""
    if not text:
        return None
    t = clean_text(text)
    bus_stop = t.startswith(("NO STANDING", "BUS STOP SIGN"))
    if _TEMPORARY.search(t) or (_NOT_A_RULE.search(t) and not bus_stop):
        return None
    limit = None
    if "SANITATION BROOM" in t:
        kind = "cleaning"
    elif m := _METER.search(t):
        kind = "commercial" if "COMMERCIAL" in t else "reserved" if "ONLY" in t else "meter"
        limit = int(m.group(1)) * 60
        t = t[: m.start()] + t[m.end() :]
    elif m := _TIME_LIMIT.search(t):
        kind = "time_limit"
        limit = int(m.group(1)) * (60 if m.group(2) == "HOUR" else 1)
        t = t[: m.start()] + t[m.end() :]
    elif "NO STOPPING" in t:
        kind = "no_stopping"
    elif _COMMERCIAL.search(t):
        kind = "commercial"
    elif _RESERVED.search(t):
        kind = "reserved"
    elif "NO STANDING" in t or "BUS STOP" in t:
        kind = "no_standing"
    elif "NO PARKING" in t:
        kind = "no_parking"
    else:
        return None
    months, t = _months(t)
    groups, school = parse_schedule(t)
    if "OTHER TIMES" in t:  # '... 7AM-7PM OTHER TIMES NO STANDING': restricted all week
        groups = [(ALL_DAYS, 0, MINUTES_PER_DAY)]
    return Rule(kind, _windows(groups), limit, months, school, bool(_TOW.search(t)))


_METER_PART = re.compile(r"(\d+)\s*(HRS?|MIN)\s+(COM|PAS+)\b")


def parse_meter_hours(text: str | None) -> list[Rule]:
    """A meter's hours ('2HR Com Mon-Sat 0700-1300 / 2HR Pas Mon-Sat 1300-1900') to Rules.

    Passenger hours are 'meter' rules; commercial hours are 'commercial' rules. A part
    can name both ('3HR Com, 2HR Pas Mon-Fri 0900-2000'). Times with no days take the
    days of the part before ('1HR Com Mon-Fri 0800-1600 / 3HR Pas
    1600-2200 Sat 0800-2200': passenger 16:00-22:00 is Monday-Friday).
    """
    if not text:
        return []
    rules = []
    days = ALL_DAYS
    for part in text.upper().split("/"):
        heads = list(_METER_PART.finditer(part))
        if not heads:
            continue
        groups, _ = parse_schedule(part[heads[-1].end() :].replace(",", " "), default_days=days)
        days = groups[-1][0]
        for m in heads:
            kind = "commercial" if m.group(3) == "COM" else "meter"
            limit = int(m.group(1)) * (1 if m.group(2) == "MIN" else 60)
            rules.append(Rule(kind, _windows(groups), limit))
    return rules


def minutes_by_hour(windows: tuple[tuple[int, int, int], ...]) -> dict[int, int]:
    """Minutes in force in each hour of the week (0 = Monday 00:00-00:59), hours with any."""
    out: dict[int, int] = defaultdict(int)
    for d, start, end in windows:
        for h in range(start // 60, (end + 59) // 60):
            overlap = min(end, (h + 1) * 60) - max(start, h * 60)
            if overlap > 0:
                out[d * 24 + h] += overlap
    return dict(out)


# ---------------------------------------------------------------------------
# Downloads
# ---------------------------------------------------------------------------
def _download(dataset: str, borough: str, out_file, refresh: bool) -> None:
    """Every row of a DOT dataset for one borough, as text columns, once."""
    if out_file.exists() and not refresh:
        return
    from nycparking.fetch import _get  # the shared Socrata GET with retries

    url = f"https://{config.SOCRATA_DOMAIN}/resource/{dataset}.json"
    rows: list[dict] = []
    page = 50_000
    while True:
        params = {
            "$where": f"borough='{borough}'",
            "$limit": str(page),
            "$offset": str(len(rows)),
            "$order": ":id",
        }
        batch = _get(url, params).json()
        rows += batch
        if len(batch) < page:
            break
    cols = sorted({k for r in rows for k in r if not k.startswith(":@") and k != "location"})
    table = pa.table({c: [None if r.get(c) is None else str(r[c]) for r in rows] for c in cols})
    out_file.parent.mkdir(parents=True, exist_ok=True)
    pq.write_table(table, out_file)
    print(f"downloaded {table.num_rows:,} rows of {dataset} ({borough}) -> {out_file}")


def signs_file(borough: str):
    return SIGNS_DIR / f"{borough.lower().replace(' ', '_')}.parquet"


def meters_file(borough: str):
    return METERS_DIR / f"{borough.lower().replace(' ', '_')}.parquet"


def download(borough: str = "Manhattan", refresh: bool = False) -> None:
    _download(SIGNS_DATASET, borough, signs_file(borough), refresh)
    _download(METERS_DATASET, borough, meters_file(borough), refresh)


# ---------------------------------------------------------------------------
# Signs and meters to block-faces
# ---------------------------------------------------------------------------
_BOROUGHS = {1: "Manhattan", 2: "Bronx", 3: "Brooklyn", 4: "Queens", 5: "Staten Island"}


def _connect() -> duckdb.DuckDBPyConnection:
    con = duckdb.connect()
    con.sql("install spatial; load spatial")
    con.sql("""
        create or replace macro angle_diff(a, b) as abs(((a) - (b) + 540) % 360 - 180);
        create or replace macro compass_deg(x) as
            (strpos('NESW', upper(left(x, 1))) - 1) * 90.0;
    """)
    return con


def _street_names(con: duckdb.DuckDBPyConnection, table: str, cols: list[str]) -> None:
    """A table mapping every DOT street name in the columns to our display name."""
    raw = set()
    for c in cols:
        raw |= {r[0] for r in con.sql(f"select distinct {c} from {table}").fetchall() if r[0]}
    rows = [{"raw": n, "disp": display_name(n.upper())} for n in sorted(raw)]
    _table(con, "street_names", rows, {"raw": "VARCHAR", "disp": "VARCHAR"})


def load_blockfaces(con: duckdb.DuckDBPyConnection, source: str) -> None:
    con.sql(f"""
        create or replace temp table bf as
        select blockface_id, boro, street, side, from_street, to_street, length_ft,
               st_transform(geometry, 'EPSG:4326', 'EPSG:2263', always_xy := true) as g
        from read_parquet({source})
    """)
    con.sql("""
        create or replace temp table bf as
        select *, st_length(g) as curb_ft,
               degrees(atan2(st_x(st_endpoint(g)) - st_x(st_startpoint(g)),
                             st_y(st_endpoint(g)) - st_y(st_startpoint(g)))) as bearing
        from bf
    """)
    index_blockfaces(con)


def index_blockfaces(con: duckdb.DuckDBPyConnection) -> None:
    """Table bf_cells: every grid cell within FAR_SIGN_FT of a block-face's bounding box."""
    con.sql(f"""
        create or replace temp table bf_cells as
        with x as (
            select *, unnest(generate_series(
                floor((st_xmin(g) - {FAR_SIGN_FT}) / {CELL_FT})::int,
                floor((st_xmax(g) + {FAR_SIGN_FT}) / {CELL_FT})::int)) as cx
            from bf
        )
        select *, unnest(generate_series(
            floor((st_ymin(g) - {FAR_SIGN_FT}) / {CELL_FT})::int,
            floor((st_ymax(g) + {FAR_SIGN_FT}) / {CELL_FT})::int)) as cy
        from x
    """)


def in_cell(pt: str, b: str = "b") -> str:
    """SQL join condition: point `pt` (EPSG:2263) is in the bf_cells row `b`'s cell."""
    return (
        f"({b}.cx = floor(st_x({pt}) / {CELL_FT})::int"
        f" and {b}.cy = floor(st_y({pt}) / {CELL_FT})::int)"
    )


def load_signs(con: duckdb.DuckDBPyConnection, source: str) -> None:
    """Signs near the block-faces, each with its curb, position along it and arrow.

    Columns: sign_id, order_number, text, blockface_id, pos (0-1 along the curb from its
    start), arrow (+1 toward the curb's end, -1 toward its start, 0 both or unknown),
    method ('street_side', 'nearby', 'names'; NULL if unmatched).
    """
    con.sql(f"""
        create or replace temp table raw_signs as
        select row_number() over () as sign_id, *,
               case when try_cast(sign_x_coord as double) > 0
                    then st_point(sign_x_coord::double, sign_y_coord::double) end as pt
        from read_parquet({source}, union_by_name=true)
    """)
    _street_names(con, "raw_signs", ["on_street", "from_street", "to_street"])
    # Only signs in the block-faces' area (with a margin). Signs without coordinates: those
    # whose order has a sign in the area, or whose street, side and cross streets match a
    # block-face. (Both worked out first: as conditions below they take hours citywide.)
    con.sql(f"""
        create or replace temp table near_orders as
        with area as (select st_buffer(st_envelope_agg(g), {FAR_SIGN_FT}) as a from bf)
        select distinct order_number from raw_signs, area
        where pt is not null and st_intersects(pt, area.a)
    """)
    con.sql("""
        create or replace temp table named_signs as
        with ends as (
            select street, side, from_street as a, to_street as b from bf
            union
            select street, side, to_street, from_street from bf
        )
        select distinct r.sign_id
        from raw_signs r
        join street_names n1 on n1.raw = r.on_street
        join street_names n2 on n2.raw = r.from_street
        join street_names n3 on n3.raw = r.to_street
        join ends e on e.street = n1.disp and e.side = upper(trim(r.side_of_street))
            and e.a = n2.disp and e.b = n3.disp
        where r.pt is null
    """)
    con.sql(f"""
        create or replace temp table s as
        with area as (select st_buffer(st_envelope_agg(g), {FAR_SIGN_FT}) as a from bf)
        select r.sign_id, r.order_number, r.sign_description as text, r.pt,
               case lower(r.borough) when 'manhattan' then 1 when 'bronx' then 2
                    when 'brooklyn' then 3 when 'queens' then 4 when 'staten island' then 5
               end as boro,
               upper(trim(r.side_of_street)) as side,
               try_cast(r.distance_from_intersection as double) as dist,
               r.arrow_direction as arrow_dir,
               n1.disp as on_street, n2.disp as from_street, n3.disp as to_street
        from raw_signs r
        left join street_names n1 on n1.raw = r.on_street
        left join street_names n2 on n2.raw = r.from_street
        left join street_names n3 on n3.raw = r.to_street
        , area
        where (r.pt is not null and st_intersects(r.pt, area.a))
           or (r.pt is null and r.order_number in (select order_number from near_orders))
           or r.sign_id in (select sign_id from named_signs)
    """)
    con.sql(f"""
        create or replace temp table sign_match as
        with by_street as (
            select s.sign_id, b.blockface_id, 'street_side' as method,
                   st_linelocatepoint(b.g, s.pt) as pos
            from s join bf_cells b on {in_cell("s.pt")}
                and b.street = s.on_street and b.side = s.side
                and st_dwithin(b.g, s.pt, {FAR_SIGN_FT})
            where st_dwithin(b.g, s.pt, {MAX_SIGN_FT})
               or st_linelocatepoint(b.g, s.pt) between 0.001 and 0.999
            qualify row_number() over (partition by s.sign_id order by st_distance(b.g, s.pt)) = 1
        ), nearby as (
            select s.sign_id, b.blockface_id, 'nearby' as method,
                   st_linelocatepoint(b.g, s.pt) as pos
            from s join bf_cells b on {in_cell("s.pt")}
                and b.side = s.side and st_dwithin(b.g, s.pt, {NEARBY_SIGN_FT})
            where s.sign_id not in (select sign_id from by_street)
              and s.on_street not in (select street from bf)
            qualify row_number() over (partition by s.sign_id order by st_distance(b.g, s.pt)) = 1
        ), by_names as (
            select s.sign_id, b.blockface_id, 'names' as method,
                   least(greatest(case when b.from_street = s.from_street then s.dist
                                       else b.length_ft - s.dist end / b.length_ft, 0), 1) as pos
            from s join bf b on b.street = s.on_street and b.side = s.side and b.boro = s.boro
                and ((b.from_street = s.from_street and b.to_street = s.to_street)
                  or (b.from_street = s.to_street and b.to_street = s.from_street))
            where s.sign_id not in (select sign_id from by_street)
              and s.sign_id not in (select sign_id from nearby)
            qualify row_number() over (partition by s.sign_id order by b.blockface_id) = 1
        )
        select * from by_street union all select * from nearby union all select * from by_names
    """)
    con.sql("""
        create or replace temp table signs as
        select s.sign_id, s.order_number, s.text, m.blockface_id, m.method, m.pos,
               case when s.arrow_dir is null or m.blockface_id is null then 0
                    when angle_diff(compass_deg(s.arrow_dir), b.bearing) < 60 then 1
                    when angle_diff(compass_deg(s.arrow_dir), b.bearing) > 120 then -1
                    else 0 end as arrow
        from s left join sign_match m using (sign_id)
        left join bf b using (blockface_id)
    """)


def load_meters(con: duckdb.DuckDBPyConnection, source: str) -> None:
    """Active on-street meters with their curb: meter_number, meter_hours, blockface_id."""
    con.sql(f"""
        create or replace temp table raw_meters as
        select *, st_point(try_cast(x as double), try_cast(y as double)) as pt
        from read_parquet({source}, union_by_name=true)
        where status = 'Active' and lower(facility) = 'on street' and try_cast(x as double) > 0
    """)
    _street_names(con, "raw_meters", ["on_street"])
    con.sql(f"""
        create or replace temp table meters as
        select r.meter_number, r.meter_hours, b.blockface_id
        from raw_meters r join street_names n on n.raw = r.on_street
        join bf_cells b on {in_cell("r.pt")}
            and b.street = n.disp and b.side = upper(trim(r.side_of_street))
            and st_dwithin(b.g, r.pt, {MAX_SIGN_FT})
        qualify row_number() over (partition by r.meter_number order by st_distance(b.g, r.pt)) = 1
    """)


# ---------------------------------------------------------------------------
# Rules per curb
# ---------------------------------------------------------------------------
def coverage(signs: list[tuple[float, int]]) -> float:
    """Share of the curb a rule covers, from its signs' (position 0-1, arrow) pairs.

    A sign's arrow points the way the rule runs from it: +1 toward the curb's end, -1
    toward its start, 0 both ways ("<->", or unknown). Walking the curb from its start:
    a +1 sign opens a stretch, a -1 sign closes one (opened at the curb's start or the
    last close if none is open), and a 0 sign is inside a stretch (opening one back to
    the last close if none is open). A stretch still open at the end runs to the end.
    """
    stretches = []
    open_at: float | None = None
    last_close = 0.0
    for pos, arrow in sorted(signs):
        if arrow > 0:
            if open_at is None:
                open_at = pos
        elif arrow < 0:
            stretches.append((last_close if open_at is None else open_at, pos))
            open_at, last_close = None, pos
        elif open_at is None:
            open_at = last_close
    if open_at is not None:
        stretches.append((open_at, 1.0))
    return round(min(1.0, sum(max(0.0, b - a) for a, b in stretches)), 3)


@dataclass
class CurbRule:
    blockface_id: str
    rule: Rule
    coverage: float
    n_signs: int
    source: str
    text: str


def sign_rules(con: duckdb.DuckDBPyConnection) -> list[CurbRule]:
    """Rules from matched signs: one per curb and distinct parsed rule."""
    groups: dict[tuple[str, Rule], list[tuple[float, int]]] = defaultdict(list)
    texts: dict[tuple[str, Rule], str] = {}
    parsed: dict[str, Rule | None] = {}
    rows = con.sql(
        "select blockface_id, pos, arrow, text from signs where blockface_id is not null "
        # Signs with the same rule can read differently ("BUS STOP ..." and "NO STANDING
        # ANYTIME"); the first text is kept, so the order must not change between runs.
        "order by blockface_id, text, pos, arrow"
    ).fetchall()
    for bf_id, pos, arrow, text in rows:
        if text not in parsed:
            parsed[text] = parse_sign(text)
        rule = parsed[text]
        if rule is None:
            continue
        groups[(bf_id, rule)].append((pos, arrow))
        texts.setdefault((bf_id, rule), clean_text(text))
    return [
        CurbRule(bf_id, rule, coverage(sg), len(sg), "signs", texts[(bf_id, rule)])
        for (bf_id, rule), sg in groups.items()
    ]


def meter_rules(con: duckdb.DuckDBPyConnection, have: set[str]) -> list[CurbRule]:
    """Meter hours for curbs with meters but no meter sign (have = curbs with one)."""
    counts: dict[tuple[str, Rule], int] = defaultdict(int)
    texts: dict[tuple[str, Rule], str] = {}
    for bf_id, hours in con.sql("select blockface_id, meter_hours from meters").fetchall():
        if bf_id in have:
            continue
        for rule in parse_meter_hours(hours):
            counts[(bf_id, rule)] += 1
            texts.setdefault((bf_id, rule), hours)
    return [CurbRule(b, r, 1.0, n, "meters", texts[(b, r)]) for (b, r), n in counts.items()]


def _windows_table(con: duckdb.DuckDBPyConnection, rules: list[CurbRule]) -> None:
    """Temp table win: one row per rule window, with what limits the days it applies."""
    columns = {
        "blockface_id": "VARCHAR", "kind": "VARCHAR", "weekday": "SMALLINT",
        "start_min": "SMALLINT", "end_min": "SMALLINT", "months": "SMALLINT[]",
        "source": "VARCHAR", "school_days": "BOOLEAN",
    }  # fmt: skip
    values = [
        (cr.blockface_id, cr.rule.kind, d, s, e, cr.rule.months, cr.source, cr.rule.school_days)
        for cr in rules
        for d, s, e in cr.rule.windows
    ]
    _table(con, "win", [dict(zip(columns, v, strict=True)) for v in values], columns)


def load_tickets(con: duckdb.DuckDBPyConnection, year: int = CHECK_YEAR) -> bool:
    """Temp tables for one year: tickets (blockface_id, code, day, weekday, minute, month)
    and school_off (day), the ticket days when school-day rules aren't in force."""
    tickets = TICKETS_DIR / f"fy={year}" / "tickets.parquet"
    matches = MATCHES_DIR / f"fy={year}" / "matches.parquet"
    if not (tickets.exists() and matches.exists()):
        con.sql(
            "create or replace temp table tickets (blockface_id varchar, code smallint, "
            "day date, weekday smallint, minute smallint, month smallint)"
        )
        _table(con, "school_off", [], {"day": "DATE"})
        return False
    con.sql(f"""
        create or replace temp table tickets as
        select m.blockface_id, t.violation_code as code, t.issued_at::date as day,
               (isodow(t.issued_at) - 1)::smallint as weekday,
               (hour(t.issued_at) * 60 + minute(t.issued_at))::smallint as minute,
               month(t.issued_at)::smallint as month
        from read_parquet('{tickets.as_posix()}', hive_partitioning=false) t
        join read_parquet('{matches.as_posix()}', hive_partitioning=false) m
            using (summons_number)
        where m.blockface_id in (select blockface_id from bf)
    """)
    days = con.sql("select distinct day from tickets order by 1").fetchall()
    off = [{"day": d} for (d,) in days if not school_calendar.school_day(d)]
    _table(con, "school_off", off, {"day": "DATE"})
    return True


def ticket_rules(con: duckdb.DuckDBPyConnection, have: set[str]) -> list[CurbRule]:
    """Cleaning windows from cleaning tickets, for curbs without a cleaning sign.

    A weekday hour counts if it has at least FALLBACK_MIN_TICKETS cleaning tickets and
    FALLBACK_MIN_SHARE of the curb's cleaning tickets. Whole hours: DOT's windows start
    at :00 or :30, which tickets alone can't tell apart.
    """
    rows = con.sql(f"""
        with h as (
            select blockface_id, weekday, minute // 60 as hour, count(*) as n
            from tickets where code = 21 group by all
        )
        select blockface_id, weekday, hour from h
        qualify n >= {FALLBACK_MIN_TICKETS}
            and n >= {FALLBACK_MIN_SHARE} * sum(n) over (partition by blockface_id)
        order by all
    """).fetchall()
    by_bf: dict[str, list[tuple[frozenset[int], int, int]]] = defaultdict(list)
    for bf_id, d, h in rows:
        if bf_id not in have:
            by_bf[bf_id].append((frozenset([d]), h * 60, h * 60 + 60))
    return [
        CurbRule(b, Rule("cleaning", _windows(g)), 1.0, 0, "tickets", "from cleaning tickets")
        for b, g in by_bf.items()
    ]


def ticket_checks(con: duckdb.DuckDBPyConnection) -> dict[str, dict[str, tuple[int, float | None]]]:
    """Per check: {blockface_id: (tickets, share written while a matching rule was in force)}.

    Only sign and meter rules count (not 'tickets' rules, which come from the same tickets).
    A ticket written in a window's last minute counts as inside it.
    """
    out = {}
    for name, (codes, kinds) in {**CHECKS, **EXTRA_CHECKS}.items():
        rows = con.sql(f"""
            select t.blockface_id, count(*) as n,
                   count(*) filter (where exists (
                       select 1 from win w
                       where w.blockface_id = t.blockface_id and w.source != 'tickets'
                         and w.kind in {tuple(kinds) + ("",)}
                         and w.weekday = t.weekday
                         and t.minute between w.start_min and w.end_min
                         and (w.months is null or list_contains(w.months, t.month))
                         and not (w.school_days and t.day in (select day from school_off))
                   )) as inside
            from tickets t where t.code in {tuple(codes) + (-1,)}
            group by 1
        """).fetchall()
        out[name] = {b: (n, inside / n if n else None) for b, n, inside in rows}
    return out


def rule_confidence(
    n_signs: int, checks: list[tuple[int, float | None]], from_tickets: bool
) -> int:
    """0 low, 1 medium, 2 high (see schema.RULE_CONFIDENCE_COLUMNS).

    checks: (tickets, share inside) for the curb's cleaning and meter checks.
    """
    if n_signs == 0:
        return 0
    checked = [(n, share) for n, share in checks if n >= MIN_CHECK_TICKETS and share is not None]
    if any(share < 0.5 and n >= 3 * MIN_CHECK_TICKETS for n, share in checked):
        return 0  # many tickets the rules can't explain: signs missing or out of date
    if from_tickets or any(share < 0.9 for _, share in checked):
        return 1
    return 2


# ---------------------------------------------------------------------------
# Build and write contract 6
# ---------------------------------------------------------------------------
def build(
    blockfaces_file=BLOCKFACES_FILE,
    signs_source=None,
    meters_source=None,
    out_dir=OUT_DIR,
    con: duckdb.DuckDBPyConnection | None = None,
) -> dict:
    """Build contract 6 for the block-faces. Returns summary numbers for the report."""
    con = con or _connect()
    load_blockfaces(con, f"'{blockfaces_file.as_posix()}'")
    boroughs = [_BOROUGHS[b] for (b,) in con.sql("select distinct boro from bf").fetchall()]
    signs_sources = [signs_source] if signs_source else [signs_file(b) for b in boroughs]
    meters_sources = [meters_source] if meters_source else [meters_file(b) for b in boroughs]
    as_list = lambda files: "[" + ", ".join(f"'{f.as_posix()}'" for f in files) + "]"  # noqa: E731
    load_signs(con, as_list(signs_sources))
    load_meters(con, as_list(meters_sources))
    load_tickets(con)

    rules = sign_rules(con)
    with_meter_sign = {
        r.blockface_id for r in rules if r.rule.kind in ("meter", "commercial") and r.rule.limit_min
    }
    rules += meter_rules(con, with_meter_sign)
    with_cleaning_sign = {r.blockface_id for r in rules if r.rule.kind == "cleaning"}
    rules += ticket_rules(con, with_cleaning_sign)
    rules.sort(key=lambda r: (r.blockface_id, r.rule.kind, r.rule.windows, r.text))
    _windows_table(con, rules)
    checks = ticket_checks(con)

    out_dir.mkdir(parents=True, exist_ok=True)
    _write_rules(con, rules, out_dir)
    conf = _write_confidence(con, rules, checks, out_dir)
    return summarize(con, rules, checks, conf)


def _write_rules(con: duckdb.DuckDBPyConnection, rules: list[CurbRule], out_dir) -> None:
    rule_rows, cal_rows = [], []
    _table(con, "cal", [], schema.RULE_CALENDAR_COLUMNS)
    for rule_id, cr in enumerate(rules, start=1):
        r = cr.rule
        rule_rows.append({
            "blockface_id": cr.blockface_id,
            "rule_id": rule_id,
            "kind": r.kind,
            "windows": [{"weekday": d, "start_min": s, "end_min": e} for d, s, e in r.windows],
            "limit_min": r.limit_min,
            "months": list(r.months) if r.months else None,
            "school_days": r.school_days,
            "tow_away": r.tow_away,
            "coverage": cr.coverage,
            "n_signs": cr.n_signs,
            "source": cr.source,
            "text": cr.text,
        })  # fmt: skip
        for hour, minutes in sorted(minutes_by_hour(r.windows).items()):
            cal_rows.append(
                (cr.blockface_id, rule_id, r.kind, hour, minutes, cr.coverage, cr.source)
            )
        # In batches: citywide this is tens of millions of rows, too many for Python.
        if len(cal_rows) >= CALENDAR_BATCH:
            _append_calendar(con, cal_rows)
            cal_rows = []
    _append_calendar(con, cal_rows)
    _write(con, rule_rows, schema.RULE_COLUMNS, out_dir / schema.RULES_FILE)
    con.sql(f"copy cal to '{(out_dir / schema.RULE_CALENDAR_FILE).as_posix()}' (format parquet)")


def _append_calendar(con: duckdb.DuckDBPyConnection, rows: list[tuple]) -> None:
    """Add rows (in RULE_CALENDAR_COLUMNS order) to temp table cal."""
    if not rows:
        return
    columns = schema.RULE_CALENDAR_COLUMNS
    data = dict(zip(columns, map(list, zip(*rows, strict=True)), strict=True))
    con.register("cal_rows", pa.table(data))
    casts = ", ".join(f"{c}::{t}" for c, t in columns.items())
    con.sql(f"insert into cal select {casts} from cal_rows")
    con.unregister("cal_rows")


def _write_confidence(con, rules: list[CurbRule], checks, out_dir) -> list[dict]:
    rule_signs: dict[str, int] = defaultdict(int)
    for cr in rules:
        if cr.source == "signs":
            rule_signs[cr.blockface_id] += cr.n_signs
    n_meters = dict(con.sql("select blockface_id, count(*) from meters group by 1").fetchall())
    from_tickets = {cr.blockface_id for cr in rules if cr.source == "tickets"}
    rows = []
    for (bf_id,) in con.sql("select blockface_id from bf order by 1").fetchall():
        cl = checks["cleaning"].get(bf_id, (0, None))
        me = checks["meter"].get(bf_id, (0, None))
        signs, meters = rule_signs.get(bf_id, 0), n_meters.get(bf_id, 0)
        rows.append({
            "blockface_id": bf_id,
            "n_signs": signs,
            "n_meters": meters,
            "cleaning_tickets": cl[0],
            "cleaning_in_window": cl[1],
            "meter_tickets": me[0],
            "meter_in_window": me[1],
            "rule_conf": rule_confidence(signs + meters, [cl, me], bf_id in from_tickets),
        })  # fmt: skip
    _write(con, rows, schema.RULE_CONFIDENCE_COLUMNS, out_dir / schema.RULE_CONFIDENCE_FILE)
    return rows


def _table(con: duckdb.DuckDBPyConnection, name: str, rows: list[dict], columns: dict[str, str]):
    """Rows (dicts) to a temp table with these columns and types, in this order."""
    cols = ", ".join(f"{c} {t}" for c, t in columns.items())
    con.sql(f"create or replace temp table {name} ({cols})")
    if rows:
        arrow_rows = pa.Table.from_pylist([{c: r[c] for c in columns} for r in rows])
        con.register("arrow_rows", arrow_rows)
        casts = ", ".join(f"{c}::{t}" for c, t in columns.items())
        con.sql(f"insert into {name} select {casts} from arrow_rows")
        con.unregister("arrow_rows")


def _write(con: duckdb.DuckDBPyConnection, rows: list[dict], columns: dict[str, str], path):
    """Rows to Parquet with the contract's column order and types."""
    _table(con, "out", rows, columns)
    con.sql(f"copy out to '{path.as_posix()}' (format parquet)")


def _share(per_curb: dict[str, tuple[int, float | None]], curbs=None) -> tuple[int, float | None]:
    """Total tickets and the share inside the rules, over the curbs (default: all)."""
    vals = [v for b, v in per_curb.items() if curbs is None or b in curbs]
    n = sum(v[0] for v in vals)
    inside = sum(v[0] * (v[1] or 0) for v in vals)
    return n, (round(inside / n, 3) if n else None)


def summarize(con, rules: list[CurbRule], checks, conf: list[dict]) -> dict:
    """Coverage and ticket-check numbers (printed by main, kept in the R1 notes)."""
    curbs = defaultdict(set)  # (source, kind) -> block-faces
    for cr in rules:
        curbs[(cr.source, cr.rule.kind)].add(cr.blockface_id)
    signed = {cr.blockface_id for cr in rules if cr.source == "signs"}
    metered = {b for (src, _), v in curbs.items() if src == "meters" for b in v}
    methods = con.sql(
        "select coalesce(method, 'unmatched'), count(*) from signs group by 1 order by 1"
    ).fetchall()
    unmatched_pilot = con.sql("""
        select count(*) from signs join s using (sign_id)
        where signs.blockface_id is null and s.on_street in (select street from bf)
    """).fetchall()[0][0]
    years = con.sql("""
        select quantile_disc(year(try_cast(r.order_completed_on_date as date)), [0.1, 0.5])
        from signs join raw_signs r using (sign_id) where signs.blockface_id is not null
    """).fetchall()[0][0]
    return {
        "blockfaces": len(conf),
        "with_sign_rules": len(signed),
        "with_cleaning_sign": len(curbs[("signs", "cleaning")]),
        "with_meter_sign": len(curbs[("signs", "meter")]),
        "meters_only": len(metered - signed),
        "meter_hours_from_meters": len(metered),
        "cleaning_from_tickets": len(curbs[("tickets", "cleaning")]),
        "no_rules": len({c["blockface_id"] for c in conf} - signed - metered),
        "signs_by_method": dict(methods),
        "unmatched_signs_on_pilot_streets": unmatched_pilot,
        "sign_order_year_p10_median": years,
        "checks_all_curbs": {name: _share(v) for name, v in checks.items()},
        "checks_signed_curbs": {name: _share(v, signed) for name, v in checks.items()},
        "rule_conf": {k: sum(1 for c in conf if c["rule_conf"] == k) for k in (0, 1, 2)},
    }


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--refresh", action="store_true", help="download the DOT data again")
    args = parser.parse_args(argv)
    con = _connect()
    load_blockfaces(con, f"'{BLOCKFACES_FILE.as_posix()}'")
    for (b,) in con.sql("select distinct boro from bf").fetchall():
        download(_BOROUGHS[b], refresh=args.refresh)
    summary = build(con=con)
    for k, v in summary.items():
        print(f"{k}: {v}")
    print(f"wrote {OUT_DIR}")


if __name__ == "__main__":
    main()
