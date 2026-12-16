"""Match clean tickets to block-faces (one curb side of one block).

Usage (from pipeline/):
    .venv/Scripts/python -m nycparking.match            # every year in data/processed/tickets/
    .venv/Scripts/python -m nycparking.match 2026 2016  # just these years

Reads data/processed/tickets/fy=YYYY/tickets.parquet and
data/processed/blockfaces/blockfaces.parquet. Writes
data/processed/matches/fy=YYYY/matches.parquet (columns: schema.MATCH_COLUMNS), one row
per ticket, matched or not, and block_only.parquet next to it (schema.BLOCK_ONLY_COLUMNS):
unmatched tickets that name a block but not a side, with their candidate curbs.

Tickets locate themselves in three ways, tried in this order:
1. house: a house number on a street (DOF street code). The block-face on that street
   whose house range holds the number, on the side with the same odd/even numbers.
   'O' (opposite) tickets are on the other side of the street from the address.
2. cross_streets: the street plus the two cross streets' codes, when the house number
   doesn't fall in any range (e.g. the house side has no numbers in LION). The side
   comes from the house number's odd/even, as in 1.
3. intersection: front_or_opposite 'I'. house_number holds the side of the street
   (N/S/E/W) and intersecting_street says where: "25ft N/of W 60th St". The cross
   street's name is cut to 10 characters, so it is matched by prefix against the
   names of the streets that meet the block's ends; the direction ("N/of") picks the
   block on that side of the cross street.
4. intersection_nearby: the same, when the cross street doesn't meet the block's ends
   in LION (e.g. side streets that meet Riverside Drive's service road, not the drive
   itself). Uses the map instead: the block-face on that street and side whose near
   end is within NEARBY_FT of the cross street, running in the ticket's direction; or,
   if no block-face ends there, the one passing within NEARBY_FT of it.

Every street-code lookup is within the ticket's borough: DOF street codes repeat between
boroughs (citywide about 2,000 codes are used in more than one borough). The borough
comes from the ticket's precinct, or its county when the precinct is missing or unknown.

House numbers: Queens numbers like "37-12" are stored in LION as 37012 (the part after
the hyphen padded to three digits), so tickets are read the same way. Queens tickets
that drop the hyphen ("3712") are tried both as written and as 37-12. Elsewhere a
hyphen usually means a range ("152-154"), so the first number is used, with the LION
form as a second try (a few Bronx and Staten Island streets are numbered like Queens).
"""

import argparse
import re

import duckdb

from nycparking import config, schema

TICKETS_DIR = config.PROCESSED_DIR / "tickets"
BLOCKFACES_FILE = config.PROCESSED_DIR / "blockfaces" / "blockfaces.parquet"
MATCHES_DIR = config.PROCESSED_DIR / "matches"

METHODS = ("house", "cross_streets", "intersection", "intersection_nearby")
# intersection_nearby: how close (feet) a block-face's end must be to the cross street.
NEARBY_FT = 250
FT_PER_DEGREE_LAT = 364_000
QUEENS = 4

# NYPD precinct number ranges -> borough (1 Manhattan, 2 Bronx, 3 Brooklyn, 4 Queens,
# 5 Staten Island). Ticket county codes (schema contract 1) -> borough.
PRECINCT_BOROS: tuple[tuple[int, int, int], ...] = (
    (1, 34, 1),
    (40, 52, 2),
    (60, 94, 3),
    (100, 115, 4),
    (120, 123, 5),
)
COUNTY_BOROS: dict[str, int] = {"NY": 1, "BX": 2, "K": 3, "Q": 4, "R": 5}

# SQL macros: compass letter -> bearing in degrees (0 = north, 90 = east), and the
# angle between two bearings (0-180).
_MACROS = """
create or replace macro letter_deg(x) as (strpos('NESW', x) - 1) * 90.0;
create or replace macro angle_diff(a, b) as abs(((a) - (b) + 540) % 360 - 180);
"""


def _bearing_sql(a: str, b: str) -> str:
    """Bearing in degrees from point a to point b (lon/lat), good enough over a block."""
    return (
        f"degrees(atan2((st_x({b}) - st_x({a})) * cos(radians(st_y({a}))), st_y({b}) - st_y({a})))"
    )


def norm_name(name: str | None) -> str | None:
    """Street name to a comparable key: 'W 110th St' and 'W 110 ST' -> 'W110ST'.

    Upper case, ordinal suffixes dropped, letters and digits only.
    """
    if name is None:
        return None
    name = re.sub(r"\b([0-9]+)(ST|ND|RD|TH)\b", r"\1", name.upper())
    return re.sub(r"[^A-Z0-9]", "", name) or None


def boro_sql(precinct: str = "precinct", county: str = "county") -> str:
    """SQL: a ticket's borough from its precinct, else its county (NULL if neither)."""
    by_precinct = " ".join(
        f"when {precinct} between {lo} and {hi} then {b}" for lo, hi, b in PRECINCT_BOROS
    )
    by_county = " ".join(f"when '{c}' then {b}" for c, b in COUNTY_BOROS.items())
    return f"(case {by_precinct} else (case {county} {by_county} end) end)"


def _connect() -> duckdb.DuckDBPyConnection:
    con = duckdb.connect()
    con.sql("install spatial; load spatial")
    # Same as norm_name(), in SQL.
    con.sql(_MACROS)
    con.sql(
        "create or replace macro norm_name(x) as nullif(regexp_replace("
        "regexp_replace(upper(x), '\\b([0-9]+)(ST|ND|RD|TH)\\b', '\\1', 'g'), "
        "'[^A-Z0-9]', '', 'g'), '')"
    )
    return con


def prepare_blockfaces(con: duckdb.DuckDBPyConnection, source: str) -> None:
    """Table `bf`: block-faces plus what matching needs.

    source: a SQL table expression with the schema.BLOCKFACE_COLUMNS columns.
    """
    start, end = "st_startpoint(geometry)", "st_endpoint(geometry)"
    con.sql(
        f"""
        create or replace table bf as
        select
            blockface_id, boro, street_code, street, side, from_street_codes,
            to_street_codes,
            low_house, high_house, segment_ids,
            low_house % 2 as parity, geometry,
            -- Walking from the 'from' end to the 'to' end, which way are you heading?
            -- (Bearing in degrees. The curb is on the right: heading + 90.)
            {_bearing_sql(start, end)} as heading
        from {source}
        """
    )
    # The other side of the same block: same LION segments, different block-face.
    con.sql(
        """
        create or replace table bf as
        select bf.*, o.blockface_id as opposite_id,
            o.low_house is not null as opposite_has_houses
        from bf left join bf o
            on list_sort(o.segment_ids) = list_sort(bf.segment_ids)
            and o.blockface_id <> bf.blockface_id
        qualify row_number() over (partition by bf.blockface_id order by o.blockface_id) = 1
        """
    )


def prepare_tickets(con: duckdb.DuckDBPyConnection, source: str) -> None:
    """Table `t`: the location fields of the tickets, parsed.

    source: a SQL table expression with the schema.CLEAN_TICKET_COLUMNS columns.
    house: the house number as LION stores it (see the module docstring); house_alt: a
    second reading to try when house matches nothing (NULL if none).
    """
    hyphen = "'^([0-9]+)-+([0-9]+)[A-Z]?$'"
    con.sql(
        f"""
        create or replace table t as
        with p as (
            select *, {boro_sql()} as boro,
                try_cast(regexp_extract(house_number, '^[0-9]+') as integer) as lead,
                try_cast(regexp_extract(house_number, {hyphen}, 1) as integer) * 1000
                    + try_cast(regexp_extract(house_number, {hyphen}, 2) as integer)
                    as lion_form
            from {source}
        )
        select
            summons_number, fiscal_year, boro, street_name, street_code1, street_code2,
            street_code3, coalesce(front_or_opposite, 'F') as fo, intersecting_street,
            case when boro = {QUEENS} and lion_form is not null then lion_form else lead end
                as house,
            case when boro <> {QUEENS} then lion_form
                 when lion_form is null and regexp_full_match(house_number, '[0-9]{{3,5}}')
                     then lead // 100 * 1000 + lead % 100
            end as house_alt,
            -- Intersection tickets: side of the street, and where from the cross street.
            case when house_number in ('N', 'S', 'E', 'W') then house_number end as i_side,
            nullif(regexp_extract(intersecting_street, '^[0-9]+ ?ft ([NSEW])/', 1), '')
                as i_dir,
            norm_name(nullif(regexp_extract(intersecting_street, '/of (.*)$', 1), ''))
                as i_cross
        from p
        """
    )
    # Fill a missing street code from the street name, using the code most tickets
    # with the same name carry.
    con.sql(
        """
        create or replace table t as
        with names as (
            select boro, street_name, street_code1 as code
            from t where street_code1 is not null and street_name is not null
            group by boro, street_name, street_code1
            qualify row_number() over (
                partition by boro, street_name order by count(*) desc, street_code1) = 1
        )
        select t.* replace (coalesce(t.street_code1, names.code) as street_code1)
        from t left join names using (boro, street_name)
        """
    )
    # Street names -> codes, for the cross street of intersection tickets: the
    # block-faces' display names plus the names tickets use (e.g. 'W 110 ST' for
    # Cathedral Pkwy). A ticket name needs a few tickets behind it to count.
    con.sql(
        """
        create or replace table street_names as
        select distinct boro, street_code, norm_name(street) as key from bf
        union
        select boro, street_code1, norm_name(street_name) from t
        where street_code1 is not null and norm_name(street_name) is not null
        group by all having count(*) >= 3
        """
    )


def _near_ctes(pairs: str) -> str:
    """CTEs ending in `near`: block-faces within NEARBY_FT of a cross street.

    pairs: a query giving boro, street_code1 (the ticket's street) and code (the cross
    street). near has those plus blockface_id, opposite_id, heading, d_line (distance to
    the cross street, degrees), d (its nearer end's distance), near_end and far_end.
    """
    return f"""
        pairs as ({pairs}),
        cross_geom as (
            select boro, street_code, st_union_agg(geometry) as geom from bf
            where (boro, street_code) in (select (boro, code) from pairs)
            group by all
        ),
        lines as (
            select p.boro, p.street_code1, p.code, b.blockface_id, b.opposite_id, b.heading,
                b.geometry, c.geom, st_distance(b.geometry, c.geom) as d_line
            from pairs p
            join bf b on b.boro = p.boro and b.street_code = p.street_code1
            join cross_geom c on c.boro = p.boro and c.street_code = p.code
        ),
        dists as (
            select * exclude (geometry, geom),
                st_startpoint(geometry) as s, st_endpoint(geometry) as e,
                st_distance(st_startpoint(geometry), geom) as d_start,
                st_distance(st_endpoint(geometry), geom) as d_end
            from lines where d_line * {FT_PER_DEGREE_LAT} <= {NEARBY_FT}
        ),
        near as (
            select boro, street_code1, code, blockface_id, opposite_id, heading, d_line,
                least(d_start, d_end) as d,
                case when d_start <= d_end then s else e end as near_end,
                case when d_start <= d_end then e else s end as far_end
            from dists
        )"""


def match(con: duckdb.DuckDBPyConnection) -> None:
    """Table `m`: one row per ticket in `t`, with blockface_id and match_method."""
    # 1. House number in a block-face's range, same odd/even side.
    # TODO(follow-up): next to parks LION has only odd ranges (Riverside Dr, Central
    # Park West), so even numbers that fall between two ranges (260 between 259 and 261
    # Riverside Dr) match nothing. About 300 tickets a year.
    con.sql(
        """
        create or replace table m_house as
        with th as (
            select *, false as alt from t where house is not null and fo <> 'I'
            union all
            select * replace (house_alt as house), true from t
            where house_alt is not null and fo <> 'I'
        )
        select t.summons_number,
            case when t.fo = 'O' then bf.opposite_id else bf.blockface_id end as blockface_id
        from th t join bf
            on bf.boro = t.boro and bf.street_code = t.street_code1
            and t.house between bf.low_house and bf.high_house
            -- Odd/even says the side, except where the other side has no numbers (a
            -- park): there, buildings use both, e.g. 50 and 55 Riverside Dr.
            and (t.house % 2 = bf.parity or not bf.opposite_has_houses)
        -- The ticket's main reading of the house number first. Overlapping ranges:
        -- prefer the same odd/even, then the block whose cross streets agree.
        qualify row_number() over (
            partition by t.summons_number
            order by t.alt, (t.house % 2 = bf.parity) desc,
                (list_contains(bf.from_street_codes, t.street_code2)
                      or list_contains(bf.to_street_codes, t.street_code2))::int
                   + (list_contains(bf.from_street_codes, t.street_code3)
                      or list_contains(bf.to_street_codes, t.street_code3))::int desc,
                bf.blockface_id
        ) = 1
        """
    )
    # 2. Street + both cross-street codes; side from the house number's odd/even.
    #    Each block has two block-faces. Without a usable house number, or when neither
    #    side's numbers say which, the side is unknown and the ticket stays unmatched.
    #    Those, and free-text tickets like "VE 100' N/O WEST 89", go to block_only().
    con.sql(
        """
        create or replace table m_cross as
        with cand as (
            select t.summons_number, t.fo, t.house, bf.blockface_id, bf.parity,
                bf.opposite_id
            from t join bf
                on bf.boro = t.boro and bf.street_code = t.street_code1
                and ((list_contains(bf.from_street_codes, t.street_code2)
                      and list_contains(bf.to_street_codes, t.street_code3))
                  or (list_contains(bf.from_street_codes, t.street_code3)
                      and list_contains(bf.to_street_codes, t.street_code2)))
            where t.fo <> 'I'
                and t.summons_number not in (select summons_number from m_house)
        ),
        side as (
            -- This candidate is the address's side if its numbers have the same odd/even.
            -- The car is on the address's side, or across the street for 'O'.
            select summons_number, blockface_id, opposite_id,
                ((house % 2 = parity) <> (fo = 'O')) as car_side
            from cand
            where house is not null and parity is not null
        )
        select summons_number,
            case when car_side then blockface_id else opposite_id end as blockface_id
        from side
        qualify row_number() over (
            partition by summons_number order by car_side desc, blockface_id
        ) = 1
        """
    )
    # 3. Intersection tickets: side letter + direction from a named cross street.
    # Cross street names are cut to 10 characters: match by prefix. Done once per distinct
    # name, not per ticket: citywide there are over a million of these tickets a year.
    con.sql(
        """
        create or replace table cross_codes as
        with keys as (
            select distinct boro, i_cross from t where fo = 'I' and length(i_cross) >= 3
        )
        select distinct k.boro, k.i_cross, s.street_code as cross_code
        from keys k join street_names s
            on s.boro = k.boro and starts_with(s.key, k.i_cross)
        """
    )
    con.sql(
        """
        create or replace table m_inter as
        with ends as (
            -- Each block-face end, and the way you head walking away from that end
            -- along the block.
            select blockface_id, boro, street_code, heading,
                unnest(from_street_codes) as code, heading as away
            from bf
            union all
            select blockface_id, boro, street_code, heading, unnest(to_street_codes),
                heading + 180
            from bf
        )
        -- Officers name sides and directions loosely ("W side" of Riverside Dr where it
        -- bends east-west), so compare angles: the curb faces within 90 degrees of the
        -- ticket's side, and the block runs within 90 degrees of its direction.
        select t.summons_number, e.blockface_id
        from t
        join cross_codes c on c.boro = t.boro and c.i_cross = t.i_cross
        join ends e
            on e.boro = t.boro and e.street_code = t.street_code1
            and e.code = c.cross_code
            and angle_diff(e.heading + 90, letter_deg(t.i_side)) < 90
            and angle_diff(e.away, letter_deg(t.i_dir)) < 90
        where t.fo = 'I'
        qualify row_number() over (
            partition by t.summons_number
            order by angle_diff(e.heading + 90, letter_deg(t.i_side))
                + angle_diff(e.away, letter_deg(t.i_dir)), e.blockface_id
        ) = 1
        """
    )
    # 4. Intersection tickets the ends didn't place: nearest block-face on the map.
    # Worked out once per distinct place (street, cross street, side, direction).
    away = _bearing_sql("near_end", "far_end")
    con.sql(
        f"""
        create or replace table near_todo as
        select summons_number, boro, street_code1, i_side, i_dir, i_cross
        from t
        where fo = 'I' and length(i_cross) >= 3
            and summons_number not in (select summons_number from m_inter);

        create or replace table near_place as
        with places as (
            select distinct p.boro, p.street_code1, p.i_side, p.i_dir, p.i_cross,
                c.cross_code as code
            from (select distinct * exclude (summons_number) from near_todo) p
            join cross_codes c on c.boro = p.boro and c.i_cross = p.i_cross
        ),
        {_near_ctes("select distinct boro, street_code1, code from places")},
        ends as (
            select p.boro, p.street_code1, p.i_side, p.i_dir, p.i_cross, n.*
                exclude (boro, street_code1, code)
            from places p join near n
                on n.boro = p.boro and n.street_code1 = p.street_code1 and n.code = p.code
                and angle_diff(n.heading + 90, letter_deg(p.i_side)) < 90
        )
        select boro, street_code1, i_side, i_dir, i_cross, blockface_id
        from ends
        -- Ends at the cross street: must run the ticket's way from it.
        -- Passes it mid-block: the ticket is on it either way.
        where d * {FT_PER_DEGREE_LAT} > {NEARBY_FT}
            or angle_diff({away}, letter_deg(i_dir)) < 90
        qualify row_number() over (
            partition by boro, street_code1, i_side, i_dir, i_cross
            order by d_line, d, blockface_id
        ) = 1;

        create or replace table m_near as
        select t.summons_number, p.blockface_id
        from near_todo t join near_place p
            using (boro, street_code1, i_side, i_dir, i_cross)
        """
    )
    con.sql(
        """
        create or replace table m as
        select t.summons_number, t.fiscal_year,
            coalesce(h.blockface_id, c.blockface_id, i.blockface_id, n.blockface_id)
                as blockface_id,
            case
                when h.blockface_id is not null then 'house'
                when c.blockface_id is not null then 'cross_streets'
                when i.blockface_id is not null then 'intersection'
                when n.blockface_id is not null then 'intersection_nearby'
            end as match_method
        from t
        left join m_house h using (summons_number)
        left join m_cross c using (summons_number)
        left join m_inter i using (summons_number)
        left join m_near n using (summons_number)
        """
    )


def block_only(con: duckdb.DuckDBPyConnection) -> None:
    """Table `m_block`: tickets `match` left unmatched that name a block but not a side.

    One row per ticket and candidate block-face: the two curbs of the block (four where
    two parallel roadways qualify). The risk model decides which curb, or leaves the
    ticket out. Run after `match`. Two kinds:
    - cross streets: street + both cross-street codes, but no usable house number;
    - free text: no house number or codes, only intersecting_street like
      "VE 80' N/O WEST 101" (the tail of "RIVERSIDE DRIVE 80' N/O WEST 101 STREET"):
      the block of the street_name's street that starts at W 101st St and runs north.
      Mostly Sanitation's Riverside Dr street-cleaning tickets. Found from the block
      ends like `intersection` tickets, or else on the map like `intersection_nearby`.
    """
    con.sql(
        """
        create or replace table blk_todo as
        select t.* from t join m using (summons_number) where m.blockface_id is null;

        create or replace table blk_codes as
        select todo.summons_number, bf.blockface_id
        from blk_todo todo join bf
            on bf.boro = todo.boro and bf.street_code = todo.street_code1
            and ((list_contains(bf.from_street_codes, todo.street_code2)
                  and list_contains(bf.to_street_codes, todo.street_code3))
              or (list_contains(bf.from_street_codes, todo.street_code3)
                  and list_contains(bf.to_street_codes, todo.street_code2)))
        where todo.fo <> 'I';

        -- "... 80' N/O WEST 101 S": direction N, cross street key 'W101'. The text is a
        -- 20-character window, so a number at its very end may be cut ("WEST 10[5]").
        create or replace table blk_text as
        with parsed as (
            select summons_number, boro, street_code1,
                regexp_extract(intersecting_street, '([NSEW])/O ', 1) as dir,
                norm_name(regexp_replace(regexp_replace(
                    regexp_extract(intersecting_street, '[NSEW]/O (.*)$', 1),
                    '^WEST ([0-9])', 'W \\1'), '^EAST ([0-9])', 'E \\1')) as raw_key
            from blk_todo
            where street_code1 is not null and house is null and fo <> 'I'
                and summons_number not in (select summons_number from blk_codes)
                and regexp_matches(intersecting_street, '[NSEW]/O ')
                and not (length(intersecting_street) >= 20
                         and regexp_matches(intersecting_street, '[0-9]$'))
        ),
        keyed as (
            -- Numbered streets: keep the number only ('W101' from 'W101STREET', 'W101S').
            select *, coalesce(nullif(regexp_extract(raw_key,
                       '^([WE][0-9]+)(S|ST|STR|STRE|STREE|STREET)?$', 1), ''),
                   raw_key) as cross_key
            from parsed
        ),
        codes as (
            -- Once per distinct name, not per ticket.
            select distinct k.boro, k.cross_key, s.street_code as code
            from (select distinct boro, cross_key from keyed where length(raw_key) >= 3) k
            join street_names s
                on s.boro = k.boro
                and (starts_with(s.key, k.cross_key)
                     or (length(s.key) >= 6 and starts_with(k.cross_key, s.key)))
        )
        select distinct k.summons_number, k.boro, k.street_code1, k.dir, c.code
        from keyed k join codes c on c.boro = k.boro and c.cross_key = k.cross_key
        where length(k.raw_key) >= 3 and c.code <> k.street_code1;

        -- Block ends at the cross street, running the ticket's way from it.
        create or replace table blk_ends as
        with ends as (
            select blockface_id, boro, street_code, unnest(from_street_codes) as code,
                heading as away
            from bf
            union all
            select blockface_id, boro, street_code, unnest(to_street_codes), heading + 180
            from bf
        )
        select distinct c.summons_number, e.blockface_id
        from blk_text c join ends e
            on e.boro = c.boro and e.street_code = c.street_code1 and e.code = c.code
            and angle_diff(e.away, letter_deg(c.dir)) < 90;
        """
    )
    # Free-text tickets the ends didn't place: the nearest block on the map (see
    # intersection_nearby), then both its curbs.
    away = _bearing_sql("near_end", "far_end")
    con.sql(
        f"""
        create or replace table blk_near as
        with todo as (
            select * from blk_text
            where summons_number not in (select summons_number from blk_ends)
        ),
        {_near_ctes("select distinct boro, street_code1, code from todo")},
        ends as (
            select todo.summons_number, todo.dir, n.*
            from todo join near n using (boro, street_code1, code)
        ),
        best as (
            select summons_number, blockface_id, opposite_id
            from ends
            where d * {FT_PER_DEGREE_LAT} > {NEARBY_FT}
                or angle_diff({away}, letter_deg(dir)) < 90
            qualify row_number() over (
                partition by summons_number order by d_line, d, blockface_id
            ) = 1
        )
        select summons_number, blockface_id from best
        union all
        select summons_number, opposite_id from best where opposite_id is not null
        """
    )
    # Keep tickets with at most two blocks (four curbs): where Riverside Dr has a
    # service road, "N/O WEST 104" can mean the drive or the service road.
    con.sql(
        """
        create or replace table m_block as
        with cand as (
            select * from blk_codes
            union select * from blk_ends
            union select * from blk_near
        )
        select summons_number, blockface_id
        from cand
        where summons_number in (
            select c.summons_number
            from cand c join bf using (blockface_id)
            group by c.summons_number
            having count(distinct blockface_id) <= 4
                and count(distinct list_sort(bf.segment_ids)) <= 2
        )
        """
    )


def match_year(fy: int, con: duckdb.DuckDBPyConnection | None = None) -> dict[str, int]:
    """Match one fiscal year. Returns ticket counts per match_method ('none' = unmatched),
    plus 'block_only': how many of the unmatched name a block but not a side."""
    con = con or _connect()
    tickets = TICKETS_DIR / f"fy={fy}" / "tickets.parquet"
    prepare_blockfaces(con, f"read_parquet('{BLOCKFACES_FILE.as_posix()}')")
    prepare_tickets(con, f"read_parquet('{tickets.as_posix()}', hive_partitioning=false)")
    match(con)
    out = MATCHES_DIR / f"fy={fy}" / "matches.parquet"
    out.parent.mkdir(parents=True, exist_ok=True)
    cols = ", ".join(f"{c}::{t} as {c}" for c, t in schema.MATCH_COLUMNS.items())
    con.sql(
        f"copy (select {cols} from m order by summons_number) "
        f"to '{out.as_posix()}' (format parquet, compression zstd)"
    )
    block_only(con)
    cols = ", ".join(f"{c}::{t} as {c}" for c, t in schema.BLOCK_ONLY_COLUMNS.items())
    con.sql(
        f"copy (select {cols} from m_block join t using (summons_number) "
        f"order by summons_number, blockface_id) "
        f"to '{(out.parent / schema.BLOCK_ONLY_FILE).as_posix()}' "
        "(format parquet, compression zstd)"
    )
    counts = dict(
        con.sql("select coalesce(match_method, 'none'), count(*) from m group by 1").fetchall()
    )
    counts["block_only"] = con.sql("select count(distinct summons_number) from m_block").fetchall()[
        0
    ][0]
    return counts


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("years", nargs="*", type=int, help="fiscal years (default: all)")
    args = parser.parse_args(argv)
    years = args.years or sorted(
        int(p.name.split("=")[1]) for p in TICKETS_DIR.glob("fy=*") if p.is_dir()
    )
    for fy in years:
        counts = match_year(fy)
        block = counts.pop("block_only")
        total = sum(counts.values())
        matched = total - counts.get("none", 0)
        print(f"FY{fy}: {matched:,} of {total:,} tickets matched ({matched / total:.1%})")
        for method in (*METHODS, "none"):
            n = counts.get(method, 0)
            print(f"  {method:<14} {n:>9,}  {n / total:6.1%}")
        print(f"  of the unmatched, {block:,} name a block but not a side (block_only.parquet)")


if __name__ == "__main__":
    main()
