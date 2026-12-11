"""Risk model v0: the chance an enforcement agent comes by each block-face, per hour.

Usage (from pipeline/):
    .venv/Scripts/python -m nycparking.model            # every year with clean tickets + matches
    .venv/Scripts/python -m nycparking.model 2026 2016  # just these years

Reads data/processed/tickets/fy=YYYY/tickets.parquet, .../matches/fy=YYYY/matches.parquet
and .../blockfaces/blockfaces.geojson. Writes data/processed/risk/risk.geojson in the risk
contract format (schema.RISK_PROPERTIES): one LineString feature per block-face with
id, street, from_street, to_street, side, conf and h0 ... h167.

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
   - street profile: all block-faces on the same street, pulled toward the area profile;
   - block-face prior: the street profile scaled by how busy this block-face is overall
     compared with its street (that ratio is itself pulled toward 1).
   The block-face's own hourly data is then blended with that prior, as if the prior were
   K_CELL extra weeks of data. Cells with a strong pattern (a street-cleaning window seen
   40 weeks out of 52) keep it; cells with little data lean on the prior.
6. Confidence from how much evidence the block-face has: weighted visited hours per
   weighted year (see CONF_*). Curbs outside the pilot precincts are capped at low,
   because some of their tickets are filed under a precinct we don't download.
"""

import argparse
import json
from collections import Counter
from pathlib import Path

import duckdb

from nycparking import config, schema

TICKETS_DIR = config.PROCESSED_DIR / "tickets"
MATCHES_DIR = config.PROCESSED_DIR / "matches"
BLOCKFACES_PARQUET = config.PROCESSED_DIR / "blockfaces" / "blockfaces.parquet"
BLOCKFACES_GEOJSON = config.PROCESSED_DIR / "blockfaces" / "blockfaces.geojson"
OUT_FILE = config.PROCESSED_DIR / "risk" / "risk.geojson"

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


def load(con: duckdb.DuckDBPyConnection, years: list[int]) -> None:
    """Tables `tk` (matched tickets), `days` (calendar days the data covers) and `bf`."""
    tickets = ", ".join(
        f"'{(TICKETS_DIR / f'fy={y}' / 'tickets.parquet').as_posix()}'" for y in years
    )
    matches = ", ".join(
        f"'{(MATCHES_DIR / f'fy={y}' / 'matches.parquet').as_posix()}'" for y in years
    )
    con.sql(
        f"""
        create or replace table all_tk as
        select t.summons_number, t.fiscal_year, t.issued_at, t.issuer_code, m.blockface_id
        from read_parquet([{tickets}], hive_partitioning=false) t
        join read_parquet([{matches}], hive_partitioning=false) m using (summons_number)
        """
    )
    # TODO(follow-up): tickets matched only to a block, not a side (~3,000 a year, mostly
    # Riverside Dr street cleaning) are unmatched in matches.parquet and so left out here.
    con.sql("create or replace table tk as select * from all_tk where blockface_id is not null")
    # A fiscal year covers July 1 to June 30. The current year's dataset is still growing,
    # so it covers up to its newest ticket.
    con.sql(
        """
        create or replace table days as
        with span as (
            select fiscal_year as fy,
                   least(make_date(fiscal_year, 6, 30), max(issued_at)::date) as last_day
            from all_tk group by 1
        )
        select unnest(generate_series(make_date(fy - 1, 7, 1), last_day, interval 1 day))::date
            as day
        from span
        """
    )
    con.sql(
        f"""
        create or replace table bf as
        select blockface_id, street_code, precinct
        from read_parquet('{BLOCKFACES_PARQUET.as_posix()}')
        """
    )


def estimate(con: duckdb.DuckDBPyConnection) -> None:
    """From tables tk, days and bf, build `risk` (blockface_id, how, p) and `conf`.

    tk: summons_number, issued_at, issuer_code, blockface_id (matched tickets only).
    days: day (every calendar day the data covers). bf: blockface_id, street_code, precinct.
    """
    con.sql(
        f"""
        create or replace macro how(ts) as (isodow(ts) - 1) * 24 + hour(ts);
        create or replace macro day_weight(d) as
            pow(0.5, date_diff('day', d, (select max(day) from days))
                     / (365.25 * {HALF_LIFE_YEARS}));

        -- 1. Visits: same agent, same block-face, gaps of at most VISIT_GAP_MIN minutes.
        create or replace table visits as
        with ordered as (
            select blockface_id, coalesce(issuer_code, '?') as agent, issued_at,
                   lag(issued_at) over w as prev
            from tk
            window w as (partition by blockface_id, coalesce(issuer_code, '?') order by issued_at)
        ),
        numbered as (
            select *, sum(case when prev is null
                               or issued_at - prev > interval {VISIT_GAP_MIN} minute
                          then 1 else 0 end) over (
                       partition by blockface_id, agent order by issued_at
                       rows unbounded preceding) as visit_no
            from ordered
        )
        select blockface_id, agent, visit_no, min(issued_at) as start_at,
               max(issued_at) as end_at, count(*) as tickets
        from numbered group by all;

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
        -- TODO(follow-up): holidays (no meters, no street cleaning) count as normal days.
        create or replace table expo as
        select (isodow(day) - 1) * 24 + hr as how, sum(day_weight(day)) as w
        from days, range(24) t(hr) group by all;
        """
    )
    con.sql(
        f"""
        -- Every block-face x hour of the week, with its counts (0 where nothing was seen).
        create or replace table cell as
        select bf.blockface_id, bf.street_code, expo.how, expo.w, coalesce(n.n, 0) as n
        from bf cross join expo
        left join n using (blockface_id, how);

        -- 5a. Area profile.
        create or replace table area as
        select how, sum(n) / sum(w) as p_area from cell group by how;

        -- 5b. Street profile, pulled toward the area profile.
        create or replace table street as
        select street_code, how,
               (sum(n) + {K_STREET} * any_value(p_area)) / (sum(w) + {K_STREET}) as p_street
        from cell join area using (how) group by all;

        -- 5c. How busy each block-face is compared with its street, pulled toward 1.
        create or replace table level as
        select blockface_id,
               sum(n) as visited_hours,
               (sum(n) + {K_LEVEL}) / (sum(w * p_street) + {K_LEVEL}) as ratio
        from cell join street using (street_code, how) group by all;

        -- 5d. Blend the block-face's own data with its prior.
        create or replace table risk as
        select blockface_id, how,
               least({P_MAX},
                     (n + {K_CELL} * least({P_MAX}, p_street * ratio)) / (w + {K_CELL})) as p
        from cell join street using (street_code, how) join level using (blockface_id);

        -- 6. Confidence.
        create or replace table conf as
        with yrs as (select sum(day_weight(day)) / 365.25 as years from days),
        ev as (
            select blockface_id, precinct, visited_hours, visited_hours / years as per_year
            from level join bf using (blockface_id), yrs
        )
        select blockface_id, visited_hours, per_year,
               case when precinct not in {tuple(config.PILOT_PRECINCTS)} then 0
                    when per_year >= {CONF_HIGH} then 2
                    when per_year >= {CONF_MEDIUM} then 1
                    else 0 end as conf
        from ev;
        """
    )


def features(con: duckdb.DuckDBPyConnection, source: dict) -> dict:
    """Risk GeoJSON: the block-face lines in `source` with conf and h0 ... h167."""
    hourly: dict[str, list[float]] = {}
    for bf_id, ps in con.sql(
        f"select blockface_id, list(round(p, {DECIMALS}) order by how) from risk group by 1"
    ).fetchall():
        hourly[bf_id] = ps
    confs = dict(con.sql("select blockface_id, conf from conf").fetchall())
    out = []
    for f in source["features"]:
        p = f["properties"]
        bf_id = p["blockface_id"]
        props = {
            "id": bf_id,
            "street": p["street"],
            "from_street": p["from_street"],
            "to_street": p["to_street"],
            "side": p["side"],
            "conf": int(confs[bf_id]),
        }
        assert len(hourly[bf_id]) == schema.HOURS_PER_WEEK
        props.update({f"h{i}": v for i, v in enumerate(hourly[bf_id])})
        out.append({"type": "Feature", "geometry": f["geometry"], "properties": props})
    return {"type": "FeatureCollection", "features": out}


def available_years() -> list[int]:
    """Fiscal years with both clean tickets and matches."""

    def years(d: Path) -> set[int]:
        return {int(p.name.split("=")[1]) for p in d.glob("fy=*") if p.is_dir()}

    return sorted(years(TICKETS_DIR) & years(MATCHES_DIR))


def summarize(con: duckdb.DuckDBPyConnection) -> None:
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
    con = duckdb.connect()
    load(con, years)
    estimate(con)
    summarize(con)
    source = json.loads(BLOCKFACES_GEOJSON.read_text(encoding="utf-8"))
    data = features(con, source)
    OUT_FILE.parent.mkdir(parents=True, exist_ok=True)
    OUT_FILE.write_text(json.dumps(data, separators=(",", ":")), encoding="utf-8")
    print(f"wrote {len(data['features'])} block-faces to {OUT_FILE}")


if __name__ == "__main__":
    main()
