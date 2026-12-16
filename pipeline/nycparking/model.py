"""Risk model v0: the chance an enforcement agent comes by each block-face, per hour.

Usage (from pipeline/):
    .venv/Scripts/python -m nycparking.model            # every year with clean tickets + matches
    .venv/Scripts/python -m nycparking.model 2026 2016  # just these years

Reads data/processed/tickets/fy=YYYY/tickets.parquet, .../matches/fy=YYYY/matches.parquet
and .../blockfaces/blockfaces.parquet. Writes data/processed/risk/risk.geojson in the risk
contract format (schema.RISK_PROPERTIES): one LineString feature per block-face with
id, street, from_street, to_street, side, conf and h (168 hourly values, packed).

Citywide it handles ~100K block-faces x 168 hours (~17M values) and tens of millions of
tickets. The tables live in a DuckDB file next to the output (deleted at the end), so
DuckDB can move them to disk when memory runs short, and the GeoJSON is written a batch
of block-faces at a time. Python never holds all of it.

How it works, in plain words:
1. Visits. Tickets by the same agent on the same block-face, with no gap longer than
   VISIT_GAP_MIN minutes, are one visit. A visit "covers" every clock hour from its first
   ticket to its last. Tickets without an agent code are grouped the same way.
2. Visited hours. For each block-face and each calendar hour (say Tue 2026-03-03, 10:00),
   was there at least one visit? The data only shows visits that ended in a ticket, so
   this is the chance of a ticket-writing visit: what a driver parked against the rules
   cares about.
3. Recency. Every day gets the weight 0.5 ** (age / HALF_LIFE_YEARS), counted back from the
   newest day in the data. Old years still count, but much less.
4. Raw estimate per block-face and hour of the week (0 = Mon 00:00 ... 167 = Sun 23:00):
   weighted visited weeks / weighted weeks observed.
5. Pulling thin data toward averages (shrinkage), in three steps:
   - area profile: all block-faces together, per hour of the week;
   - street profile: all block-faces on the same street (borough + DOF street code: codes
     repeat between boroughs), pulled toward the area profile;
   - block-face prior: the street profile scaled by how busy this block-face is overall
     compared with its street (that ratio is itself pulled toward 1).
   The block-face's own hourly data is then blended with that prior, as if the prior were
   K_CELL extra weeks of data. Cells with a strong pattern (a street-cleaning window seen
   40 weeks out of 52) keep it; cells with little data lean on the prior.
6. Confidence from how much evidence the block-face has: weighted visited hours per
   weighted year (see CONF_*). Curbs in a precinct with no tickets in the data (just
   outside a download limited to some precincts, like the UWS pilot) are capped at low:
   many of their tickets are filed under that precinct, which wasn't downloaded.

Before step 1 (M4):
- Days off. Days when street cleaning is suspended are left out of both the tickets
  and the day counts, so every number describes an ordinary day: DOT's published
  holidays (holidays.py) plus days the data shows a suspension (snow) or a gap.
  See drop_days().
- Block-only tickets. Street-cleaning tickets that name a block but not the side
  (mostly Riverside Dr, from match.block_only) go to the curb whose own street-cleaning
  tickets come at that hour of the week, when that is clear. See add_block_only().
"""

import argparse
import json
from collections import Counter
from pathlib import Path
from typing import TextIO

import duckdb

from nycparking import config, holidays, schema

TICKETS_DIR = config.PROCESSED_DIR / "tickets"
MATCHES_DIR = config.PROCESSED_DIR / "matches"
BLOCKFACES_PARQUET = config.PROCESSED_DIR / "blockfaces" / "blockfaces.parquet"
OUT_FILE = config.PROCESSED_DIR / "risk" / "risk.geojson"
BATCH = 2_000  # block-faces per write

VISIT_GAP_MIN = 30  # a longer gap between one agent's tickets on a block-face = new visit
HALF_LIFE_YEARS = 2.0  # a day's data counts half as much as one 2 years newer
K_STREET = 20.0  # street profile: pseudo block-face-weeks of the area profile
K_LEVEL = 20.0  # busyness ratio: pseudo visited hours at the street's level
K_CELL = 12.0  # block-face hour: pseudo weeks of the prior
P_MAX = 0.99  # never claim certainty
# Confidence: weighted visited hours per weighted year of data on the block-face.
CONF_MEDIUM = 15.0
CONF_HIGH = 60.0
DECIMALS = 3
COORD_DECIMALS = 6  # about 10 cm
# Days off (drop_days). Street cleaning (violation code 21) runs on fixed weekdays; a
# weekday whose cleaning tickets fall below SUSPEND_SHARE of that weekday's median (in
# its fiscal year) had its cleaning suspended (snow, emergencies). Only weekdays whose
# median is at least SUSPEND_MIN_MEDIAN area-wide are checked. A day with fewer than
# GAP_SHARE of the weekday's median tickets of any kind is a gap in the data.
STREET_CLEANING = 21
SUSPEND_SHARE = 0.1
SUSPEND_MIN_MEDIAN = 50
GAP_SHARE = 0.1
# Block-only tickets (add_block_only): a curb gets the ticket when it has at least
# SIDE_SHARE of the block's weighted street-cleaning tickets within SIDE_WINDOW_H hours
# of the ticket's hour of the week, and at least SIDE_MIN of them. A leave-one-day-out
# check on tickets whose side is known put 98% of them on the right curb (notes/M4.md).
SIDE_SHARE = 0.8
SIDE_MIN = 5.0
SIDE_WINDOW_H = 1


def _block_only_files(years: list[int]) -> list[Path]:
    return [MATCHES_DIR / f"fy={y}" / schema.BLOCK_ONLY_FILE for y in years]


def load(con: duckdb.DuckDBPyConnection, years: list[int]) -> None:
    """Tables `all_tk` (every ticket), `tk` (matched tickets), `blk` (block-only tickets,
    one row per candidate curb), `days` (calendar days the data covers) and `bf`
    (block-faces: blockface_id, boro, street_code, precinct, plus street, from_street,
    to_street, side and geometry for the output)."""
    tickets = ", ".join(
        f"'{(TICKETS_DIR / f'fy={y}' / 'tickets.parquet').as_posix()}'" for y in years
    )
    matches = ", ".join(
        f"'{(MATCHES_DIR / f'fy={y}' / 'matches.parquet').as_posix()}'" for y in years
    )
    con.sql("install spatial; load spatial")  # for the block-face geometry
    con.sql(
        f"""
        create or replace table all_tk as
        select t.summons_number, t.fiscal_year, t.issued_at, t.issuer_code,
            t.violation_code, t.precinct, m.blockface_id
        from read_parquet([{tickets}], hive_partitioning=false) t
        join read_parquet([{matches}], hive_partitioning=false) m using (summons_number)
        """
    )
    con.sql("create or replace table tk as select * from all_tk where blockface_id is not null")
    files = _block_only_files(years)
    missing = [f for f in files if not f.exists()]
    if missing:
        print(f"no block-only tickets for {len(missing)} year(s): rerun nycparking.match")
    present = ", ".join(f"'{f.as_posix()}'" for f in files if f.exists())
    source = (
        f"read_parquet([{present}], hive_partitioning=false)"
        if present
        else "(select null::varchar as summons_number, null::varchar as blockface_id limit 0)"
    )
    con.sql(
        f"""
        create or replace table blk as
        select t.summons_number, t.fiscal_year, t.issued_at, t.issuer_code,
            t.violation_code, t.precinct, b.blockface_id
        from {source} b join all_tk t using (summons_number)
        """
    )
    # A fiscal year covers July 1 to June 30. The current year's dataset is still growing,
    # so it covers up to its newest real day: the last one with at least GAP_SHARE of the
    # busiest day's tickets. (A few tickets a year have a mistyped date months ahead. Counting
    # up to those would add months without tickets and make every block look safer.) A
    # year's file also holds late-June tickets
    # from before its July 1 (schema, contract 1). Those days belong to the year before:
    # they count if that year is loaded, with the tickets from both files. If only that
    # year is loaded, its last days of June are nearly empty and drop_days calls them a gap.
    con.sql(
        f"""
        create or replace table days as
        with per_day as (
            select fiscal_year as fy, issued_at::date as day, count(*) as n
            from all_tk group by all
        ),
        span as (
            select fy, least(make_date(fy, 6, 30), max(day)) as last_day
            from (
                select * from per_day
                qualify n >= {GAP_SHARE} * max(n) over (partition by fy)
            )
            group by 1
        )
        select unnest(generate_series(make_date(fy - 1, 7, 1), last_day, interval 1 day))::date
            as day
        from span
        """
    )
    con.sql(
        f"""
        create or replace table bf as
        select blockface_id, boro, street_code, precinct, street, from_street, to_street,
            side, geometry
        from read_parquet('{BLOCKFACES_PARQUET.as_posix()}')
        """
    )


def _macros(con: duckdb.DuckDBPyConnection) -> None:
    con.sql(
        f"""
        create or replace macro how(ts) as (isodow(ts) - 1) * 24 + hour(ts);
        create or replace macro day_weight(d) as
            pow(0.5, date_diff('day', d, (select max(day) from days))
                     / (365.25 * {HALF_LIFE_YEARS}));
        """
    )


def drop_days(con: duckdb.DuckDBPyConnection) -> None:
    """Remove days off from `days`; table `days_off` (day, reason) lists them.

    Reads all_tk (issued_at, violation_code: every ticket, matched or not) and days.
    Reasons: 'holiday' (holidays.py), 'suspended' (street cleaning missing on a cleaning
    weekday, e.g. snow), 'gap' (hardly any tickets of any kind: the newest days of a
    year still being filled in, or a blizzard).
    """
    # holidays.py covers 2013-2027 (FY2014-FY2027). Add each new year from DOT's PDF,
    # or its holidays count as normal days (drop_days prints a warning).
    con.sql("create or replace table hol (day date)")
    con.executemany("insert into hol values (?)", [(d,) for d in holidays.HOLIDAYS])
    con.sql(
        f"""
        create or replace table days_off as
        with counts as (
            select issued_at::date as day, count(*) as n_all,
                count(*) filter (where violation_code = {STREET_CLEANING}) as n_clean
            from all_tk group by 1
        ),
        d as (
            select days.day, coalesce(n_all, 0) as n_all, coalesce(n_clean, 0) as n_clean,
                days.day in (select day from hol) as holiday,
                year(days.day) + (month(days.day) >= 7)::int as fy, isodow(days.day) as dow
            from days left join counts using (day)
        ),
        med as (
            select fy, dow, median(n_all) as med_all, median(n_clean) as med_clean
            from d where not holiday group by all
        )
        select day,
            case when holiday then 'holiday'
                 when n_all < {GAP_SHARE} * med_all then 'gap'
                 else 'suspended' end as reason
        from d join med using (fy, dow)
        where holiday
            or n_all < {GAP_SHARE} * med_all
            or (med_clean >= {SUSPEND_MIN_MEDIAN} and n_clean < {SUSPEND_SHARE} * med_clean);

        delete from days where day in (select day from days_off);
        """
    )
    unknown = sum(not holidays.covered(d) for (d,) in con.sql("select day from days").fetchall())
    if unknown:
        print(f"warning: holidays.py has no holiday list for {unknown} of the days")


def add_block_only(con: duckdb.DuckDBPyConnection) -> None:
    """Put street-cleaning tickets from `blk` on a curb and add them to `tk`.

    Each curb's street-cleaning tickets (from tk, weighted by recency) within
    SIDE_WINDOW_H hours of the ticket's hour of the week vote; a curb with at least
    SIDE_SHARE of the votes, and at least SIDE_MIN of them, gets the ticket. Other
    block-only tickets (any other violation, or no clear curb) stay out. Table
    `blk_pick` keeps every street-cleaning ticket's vote for reporting.
    """
    # TODO(follow-up): block-only tickets for other violations (340 in FY2016, 104 in
    # FY2026) stay out: their side can't be learned from a schedule.
    _macros(con)
    con.sql(
        f"""
        create or replace table side_prof as
        select blockface_id, how(issued_at) as how, sum(day_weight(issued_at::date)) as n
        from tk
        where violation_code = {STREET_CLEANING} and issued_at::date in (select day from days)
        group by all;

        create or replace table blk_pick as
        with votes as (
            select b.summons_number, b.blockface_id, coalesce(sum(p.n), 0) as n
            from blk b left join side_prof p
                on p.blockface_id = b.blockface_id
                and p.how between how(b.issued_at) - {SIDE_WINDOW_H}
                              and how(b.issued_at) + {SIDE_WINDOW_H}
            where b.violation_code = {STREET_CLEANING}
            group by all
        )
        select summons_number, arg_max(blockface_id, n) as blockface_id,
            sum(n) as votes, max(n) / nullif(sum(n), 0) as share,
            sum(n) >= {SIDE_MIN} and max(n) >= {SIDE_SHARE} * sum(n) as picked
        from votes group by 1;

        insert into tk by name
        select b.*, p.blockface_id
        from blk_pick p
        join (select distinct * exclude (blockface_id) from blk) b using (summons_number)
        where p.picked;
        """
    )


def estimate(con: duckdb.DuckDBPyConnection) -> None:
    """From tables tk, days and bf, build `risk` (blockface_id, how, p) and `conf`.

    tk: summons_number, issued_at, issuer_code, precinct, blockface_id (matched tickets
    only). days: day (every calendar day the data covers). bf: blockface_id, boro,
    street_code, precinct.
    """
    _macros(con)
    con.sql(
        f"""
        -- 1. Visits: same agent, same block-face, gaps of at most VISIT_GAP_MIN minutes.
        create or replace table visits as
        -- Both windows order by summons_number too: tickets written in the same minute
        -- must be in the same order in each, or a ticket can join an old visit.
        with ordered as (
            select summons_number, blockface_id, coalesce(issuer_code, '?') as agent,
                   issued_at, lag(issued_at) over w as prev
            from tk
            window w as (partition by blockface_id, coalesce(issuer_code, '?')
                         order by issued_at, summons_number)
        ),
        numbered as (
            select *, sum(case when prev is null
                               or issued_at - prev > interval {VISIT_GAP_MIN} minute
                          then 1 else 0 end) over (
                       partition by blockface_id, agent order by issued_at, summons_number
                       rows unbounded preceding) as visit_no
            from ordered
        )
        select blockface_id, agent, visit_no, min(issued_at) as start_at,
               max(issued_at) as end_at, count(*) as tickets
        from numbered group by blockface_id, agent, visit_no;

        -- 2. Calendar hours with at least one visit, per block-face, with the day's weight.
        create or replace table visited as
        select distinct blockface_id, h as hour_at
        from (
            select blockface_id, unnest(generate_series(
                date_trunc('hour', start_at), date_trunc('hour', end_at), interval 1 hour)) as h
            from visits
        )
        where h::date in (select day from days);

        create or replace table n as
        select blockface_id, how(hour_at) as how, sum(day_weight(hour_at::date)) as n
        from visited group by all;

        -- Weighted weeks observed, per hour of the week (the same for every block-face).
        -- Days off (drop_days) are already out of `days`.
        create or replace table expo as
        select (isodow(day) - 1) * 24 + hr as how, sum(day_weight(day)) as w
        from days, range(24) t(hr) group by all;
        """
    )
    con.sql(
        f"""
        -- Every block-face x hour of the week, with its counts (0 where nothing was seen).
        create or replace table cell as
        select bf.blockface_id, bf.boro, bf.street_code, expo.how, expo.w,
            coalesce(n.n, 0) as n
        from bf cross join expo
        left join n using (blockface_id, how);

        -- 5a. Area profile.
        create or replace table area as
        select how, sum(n) / sum(w) as p_area from cell group by how;

        -- 5b. Street profile, pulled toward the area profile.
        create or replace table street as
        select boro, street_code, how,
               (sum(n) + {K_STREET} * any_value(p_area)) / (sum(w) + {K_STREET}) as p_street
        from cell join area using (how) group by all;

        -- 5c. How busy each block-face is compared with its street, pulled toward 1.
        create or replace table level as
        select blockface_id,
               sum(n) as visited_hours,
               (sum(n) + {K_LEVEL}) / (sum(w * p_street) + {K_LEVEL}) as ratio
        from cell join street using (boro, street_code, how) group by all;

        -- 5d. Blend the block-face's own data with its prior.
        create or replace table risk as
        select blockface_id, how,
               least({P_MAX},
                     (n + {K_CELL} * least({P_MAX}, p_street * ratio)) / (w + {K_CELL})) as p
        from cell join street using (boro, street_code, how)
        join level using (blockface_id);

        -- 6. Confidence. Precincts with tickets in the data were downloaded.
        create or replace table conf as
        with yrs as (select sum(day_weight(day)) / 365.25 as years from days),
        ev as (
            select blockface_id, precinct, visited_hours, visited_hours / years as per_year
            from level join bf using (blockface_id), yrs
        )
        select blockface_id, visited_hours, per_year,
               case when precinct not in (select distinct precinct from tk
                                          where precinct is not null) then 0
                    when per_year >= {CONF_HIGH} then 2
                    when per_year >= {CONF_MEDIUM} then 1
                    else 0 end as conf
        from ev;
        """
    )


def write_geojson(con: duckdb.DuckDBPyConnection, out: TextIO) -> int:
    """Write the risk GeoJSON to `out`: the block-face lines with conf and h (packed).

    Reads tables bf (with geometry), risk and conf, BATCH block-faces at a time, in
    blockface_id order. Returns the number of features written.
    """
    con.sql("install spatial; load spatial")
    cur = con.execute(
        f"""
        with hourly as (
            select blockface_id, list(round(p, {DECIMALS}) order by how) as ps
            from risk group by 1
        )
        select bf.blockface_id, bf.street, bf.from_street, bf.to_street, bf.side,
            conf.conf, hourly.ps, st_asgeojson(bf.geometry)
        from bf join conf using (blockface_id) join hourly using (blockface_id)
        order by bf.blockface_id
        """
    )
    out.write('{"type":"FeatureCollection","features":[')
    n = 0
    while rows := cur.fetchmany(BATCH):
        parts = []
        for bf_id, street, from_street, to_street, side, conf, ps, geojson in rows:
            assert len(ps) == schema.HOURS_PER_WEEK
            geom = json.loads(geojson)
            geom["coordinates"] = [
                [round(x, COORD_DECIMALS), round(y, COORD_DECIMALS)] for x, y in geom["coordinates"]
            ]
            props = {
                "id": bf_id,
                "street": street,
                "from_street": from_street,
                "to_street": to_street,
                "side": side,
                "conf": int(conf),
                "h": schema.pack_hourly(ps),
            }
            feature = {"type": "Feature", "geometry": geom, "properties": props}
            parts.append(json.dumps(feature, separators=(",", ":")))
        out.write(("," if n else "") + ",".join(parts))
        n += len(rows)
    out.write("]}")
    return n


def available_years() -> list[int]:
    """Fiscal years with both clean tickets and matches."""

    def years(d: Path) -> set[int]:
        return {int(p.name.split("=")[1]) for p in d.glob("fy=*") if p.is_dir()}

    return sorted(years(TICKETS_DIR) & years(MATCHES_DIR))


def summarize(con: duckdb.DuckDBPyConnection) -> None:
    for reason, n in con.sql(
        "select reason, count(*) from days_off group by 1 order by 1"
    ).fetchall():
        print(f"days left out: {n} {reason}")
    total, picked = con.sql(
        "select count(*), count(*) filter (where picked) from blk_pick"
    ).fetchall()[0]
    print(f"block-only street-cleaning tickets: {picked:,} of {total:,} put on a curb")
    v, t = con.sql("select count(*), sum(tickets) from visits").fetchall()[0]
    print(f"{t:,} matched tickets -> {v:,} agent visits ({t / v:.2f} tickets per visit)")
    counts = Counter(c for (c,) in con.sql("select conf from conf").fetchall())
    print(
        "confidence: "
        + ", ".join(f"{k} {counts[i]}" for i, k in enumerate(("low", "medium", "high")))
    )
    row = con.sql("select quantile_cont(p, [0.1, 0.5, 0.9, 0.99]), avg(p) from risk").fetchall()[0]
    print(f"hourly p: p10/p50/p90/p99 {[round(x, 3) for x in row[0]]}, mean {row[1]:.3f}")


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("years", nargs="*", type=int, help="fiscal years (default: all)")
    args = parser.parse_args(argv)
    years = args.years or available_years()
    print(f"fiscal years: {years}")
    OUT_FILE.parent.mkdir(parents=True, exist_ok=True)
    # A database file, not memory: DuckDB moves tables to disk when memory runs short.
    db = OUT_FILE.parent / "_model.duckdb"
    _remove_db(db)
    con = duckdb.connect(str(db), config={"preserve_insertion_order": False})
    try:
        load(con, years)
        drop_days(con)
        add_block_only(con)
        estimate(con)
        summarize(con)
        tmp = OUT_FILE.with_suffix(".tmp")
        with tmp.open("w", encoding="utf-8", newline="\n") as out:
            n = write_geojson(con, out)
        tmp.replace(OUT_FILE)
        print(f"wrote {n:,} block-faces to {OUT_FILE}")
    finally:
        con.close()
        _remove_db(db)


def _remove_db(db: Path) -> None:
    for f in (db, db.with_name(db.name + ".wal")):
        f.unlink(missing_ok=True)


if __name__ == "__main__":
    main()
