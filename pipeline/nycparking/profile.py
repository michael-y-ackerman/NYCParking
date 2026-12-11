"""Summarize downloaded ticket data, to see what cleaning it needs.

Usage (from pipeline/):
    .venv/Scripts/python -m nycparking.profile
"""

import duckdb

from nycparking import config


def main() -> None:
    files = sorted(config.RAW_DIR.glob("fy=*/tickets.parquet"))
    if not files:
        raise SystemExit("No data. Run: python -m nycparking.fetch 2026")
    con = duckdb.connect()

    for f in files:
        fy = f.parent.name.removeprefix("fy=")
        # hive_partitioning=false: don't turn the "fy=YYYY" folder name into a column.
        src = f"read_parquet('{f.as_posix()}', hive_partitioning=false)"
        con.sql(f"create or replace view t as select * from {src}")
        n = con.sql("select count(*) from t").fetchall()[0][0]
        cols = [r[0] for r in con.sql("describe t").fetchall()]
        print(f"\n===== FY{fy}: {n:,} rows, {len(cols)} columns =====")
        print("columns:", ", ".join(cols))

        print("\n-- share empty, by column")
        for c in cols:
            empty = con.sql(
                f'select avg(("{c}" is null or trim("{c}"::varchar) = \'\')::int) from t'
            )
            share = empty.fetchall()[0][0]
            if share > 0:
                print(f"  {c:40s} {share:6.1%}")

        def show(title: str, sql: str) -> None:
            print(f"\n-- {title}")
            for row in con.sql(sql).fetchall():
                print("  ", " | ".join(str(v) for v in row))

        show(
            "issue_date range, and share outside the fiscal year",
            f"""select min(issue_date), max(issue_date),
                avg((issue_date::date not between date '{int(fy) - 1}-07-01'
                     and date '{fy}-06-30')::int)
            from t""",
        )
        show(
            "violation_time: sample values and formats",
            """select regexp_replace(violation_time, '[0-9]', '9', 'g') as shape,
                      count(*), any_value(violation_time)
               from t group by 1 order by 2 desc limit 8""",
        )
        show(
            "top violation codes",
            """select violation_code, any_value(violation_description), count(*)
               from t group by 1 order by 3 desc limit 15""",
        )
        show(
            "issuing agency",
            "select issuing_agency, count(*) from t group by 1 order by 2 desc limit 8",
        )
        show(
            "location detail: house number / street code / intersecting street",
            """select
                 avg((house_number is not null and trim(house_number) <> '')::int),
                 avg((street_code1 is not null and street_code1 <> '0')::int),
                 avg((street_code2 is not null and street_code2 <> '0')::int),
                 avg((intersecting_street is not null and trim(intersecting_street) <> '')::int)
               from t""",
        )
        show(
            "distinct locations",
            """select count(distinct (house_number, street_name)),
                      count(distinct street_name),
                      count(distinct (street_code1, street_code2, street_code3))
               from t""",
        )
        show(
            "most common street names (spelling variety)",
            "select street_name, count(*) from t group by 1 order by 2 desc limit 15",
        )
        show(
            "issuer_code: distinct agents, and share missing/zero",
            """select count(distinct issuer_code),
                      avg((issuer_code is null or issuer_code = '0')::int)
               from t""",
        )


if __name__ == "__main__":
    main()
