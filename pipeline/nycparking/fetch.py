"""Download parking tickets from NYC Open Data into Parquet.

Usage (from pipeline/):
    .venv/Scripts/python -m nycparking.fetch 2026 2016
    .venv/Scripts/python -m nycparking.fetch 2026 --precincts 20 24

Writes data/raw/fy=YYYY/tickets.parquet. Every column is kept as text, exactly as
published (minus the vehicle columns in config.DROPPED_COLUMNS). Cleaning happens later.
"""

import argparse
import shutil
import sys
import time

import duckdb
import requests

from nycparking import config

PAGE_SIZE = 50_000


def _where(precincts: tuple[int, ...] | None) -> str | None:
    if not precincts:
        return None
    return f"violation_precinct in ({', '.join(str(p) for p in precincts)})"


def _get(url: str, params: dict[str, str], attempts: int = 5) -> requests.Response:
    headers = {"X-App-Token": config.SOCRATA_APP_TOKEN} if config.SOCRATA_APP_TOKEN else {}
    for attempt in range(1, attempts + 1):
        try:
            resp = requests.get(url, params=params, headers=headers, timeout=300)
            if resp.status_code == 200:
                return resp
            if resp.status_code not in (429, 500, 502, 503, 504):
                resp.raise_for_status()
        except (requests.ConnectionError, requests.Timeout):
            if attempt == attempts:
                raise
        time.sleep(2**attempt)
    resp.raise_for_status()
    return resp


def fetch_year(fy: int, precincts: tuple[int, ...] | None, force: bool = False) -> int:
    """Download one fiscal year. Returns the number of rows written (-1 if skipped)."""
    dataset = config.TICKET_DATASETS[fy]
    url = f"https://{config.SOCRATA_DOMAIN}/resource/{dataset}.csv"
    out_dir = config.RAW_DIR / f"fy={fy}"
    out_file = out_dir / "tickets.parquet"
    # A year is only written when every page has arrived, so an existing file is complete.
    if out_file.exists() and not force:
        print(f"  FY{fy}: already downloaded, skipping (use --force to redo)")
        return -1
    tmp_dir = out_dir / "_pages"
    shutil.rmtree(tmp_dir, ignore_errors=True)
    tmp_dir.mkdir(parents=True)

    where = _where(precincts)
    offset, page = 0, 0
    while True:
        params = {"$limit": str(PAGE_SIZE), "$offset": str(offset), "$order": ":id"}
        if where:
            params["$where"] = where
        body = _get(url, params).content
        lines = body.count(b"\n")
        if lines <= 1:  # header only: no more rows
            break
        (tmp_dir / f"{page:05d}.csv").write_bytes(body)
        rows = lines - 1
        offset += rows
        page += 1
        print(f"  FY{fy}: {offset:,} rows", flush=True)
        if rows < PAGE_SIZE:
            break

    if page == 0:
        print(f"  FY{fy}: no rows matched")
        shutil.rmtree(tmp_dir)
        return 0

    con = duckdb.connect()
    # hive_partitioning=false: don't turn the "fy=YYYY" folder name into a column.
    src = (
        f"read_csv('{tmp_dir.as_posix()}/*.csv', all_varchar=true, union_by_name=true, "
        "hive_partitioning=false)"
    )
    cols = {r[0] for r in con.sql(f"describe select * from {src}").fetchall()}
    present = [c for c in config.DROPPED_COLUMNS if c in cols]
    drop = ", ".join(f'"{c}"' for c in present)
    exclude = f"exclude ({drop})" if present else ""
    con.sql(
        f"copy (select * {exclude} from {src}) "
        f"to '{out_file.as_posix()}' (format parquet, compression zstd)"
    )
    count = con.sql(
        f"select count(*) from read_parquet('{out_file.as_posix()}', hive_partitioning=false)"
    ).fetchall()[0][0]
    shutil.rmtree(tmp_dir)
    return count


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("years", nargs="+", type=int, help="fiscal years, e.g. 2026 2016")
    parser.add_argument(
        "--precincts",
        nargs="*",
        type=int,
        default=list(config.PILOT_PRECINCTS),
        help="NYPD precincts to keep (default: pilot area). Pass --precincts with no "
        "values for citywide.",
    )
    parser.add_argument(
        "--force", action="store_true", help="download again even if the year already exists"
    )
    args = parser.parse_args(argv)

    unknown = [y for y in args.years if y not in config.TICKET_DATASETS]
    if unknown:
        sys.exit(f"Unknown fiscal year(s): {unknown}. Known: {sorted(config.TICKET_DATASETS)}")

    precincts = tuple(args.precincts) or None
    for fy in args.years:
        print(f"FY{fy} ({'precincts ' + str(precincts) if precincts else 'citywide'})")
        n = fetch_year(fy, precincts, force=args.force)
        if n >= 0:
            print(f"  wrote {n:,} rows to data/raw/fy={fy}/tickets.parquet")


if __name__ == "__main__":
    main()
