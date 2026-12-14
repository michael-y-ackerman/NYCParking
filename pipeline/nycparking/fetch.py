"""Download parking tickets from NYC Open Data into Parquet.

Usage (from pipeline/):
    .venv/Scripts/python -m nycparking.fetch 2026 2016
    .venv/Scripts/python -m nycparking.fetch 2027 --update        # add only new tickets
    .venv/Scripts/python -m nycparking.fetch 2026 --precincts 20 24
    .venv/Scripts/python -m nycparking.fetch --open-years         # years still changing

Writes data/raw/fy=YYYY/tickets.parquet. Every column is kept as text, exactly as
published (minus the vehicle columns in config.DROPPED_COLUMNS), plus `socrata_created_at`:
when the city added that row to the dataset. Cleaning happens later.

How new tickets are found. The city adds tickets to the current year's dataset in
batches, about once a month, and every row of a batch has the same `:created_at`. A batch
holds many late tickets (measured Dec 2026: 36-61% of each batch was dated before the
newest ticket already published, some up to 90 days before), so "tickets dated after
the newest one stored" would miss them. `--update` instead asks only for rows added after
the newest batch already stored. If a stored batch has disappeared or shrunk, the city
has reloaded the dataset (it reloaded FY2026 whole on 2026-08-18, after the year ended),
and the year is downloaded again in full.

Which dataset holds a year is looked up by name in the city's catalog on every run,
because the city reuses dataset IDs (see config.TICKET_DATASETS), so a new fiscal year
needs no code change. Before a full download, most of the dataset's tickets must be dated
inside that year, or the download stops.

Each page is converted to Parquet as it arrives, so a citywide year never sits on disk as
CSV (~6 GB). If a download stops, rerunning the same command resumes from the pages
already saved.
"""

import argparse
import datetime as dt
import functools
import json
import os
import re
import shutil
import sys
import time
from pathlib import Path

import duckdb
import requests

from nycparking import config

PAGE_SIZE = 50_000
CREATED = "socrata_created_at"

# A fiscal year still changes after it ends: the last batches arrive, and the city
# reloads the whole dataset (FY2026: 7 weeks after it ended). Until this many days after
# June 30, `--open-years` lists it and the weekly run keeps checking it. After that it's
# finished: downloaded once, never again.
SETTLE_DAYS = 180

# A new year's dataset appears some weeks after July 1 (FY2027: 7 weeks). If there's still
# none after this many days, `--open-years` lists the year anyway, so the weekly run fails.
NEW_YEAR_GRACE_DAYS = 90

DATASET_NAME = re.compile(r"Parking Violations Issued - Fiscal Year (\d{4})")


class CatalogError(Exception):
    """The city's catalog answered, but without any ticket datasets."""


def _warn(message: str) -> None:
    # stderr: the weekly run reads the list of years from stdout.
    print(f"warning: {message}", file=sys.stderr, flush=True)


def fiscal_year(day: dt.date) -> int:
    """The fiscal year a day falls in. FY N runs July 1 (N-1) to June 30 (N)."""
    return day.year + 1 if day.month >= 7 else day.year


@functools.cache
def catalog_datasets() -> dict[int, str]:
    """Fiscal year -> dataset ID, from the NYC Open Data catalog (asked once per run)."""
    params = {
        "domains": config.SOCRATA_DOMAIN,
        "search_context": config.SOCRATA_DOMAIN,
        "q": "Parking Violations Issued Fiscal Year",
        "only": "datasets",
        "provenance": "official",  # not a copy some user published under the same name
        "limit": "200",
    }
    url = f"https://{config.SOCRATA_DOMAIN}/api/catalog/v1"
    ids: dict[int, list[str]] = {}
    for result in _get(url, params, attempts=5).json()["results"]:
        resource = result["resource"]
        if match := DATASET_NAME.fullmatch(resource["name"]):
            ids.setdefault(int(match[1]), []).append(resource["id"])
    for fy, found in ids.items():
        if len(found) > 1:
            _warn(f"FY{fy}: several datasets have this name ({', '.join(found)}), using none")
    datasets = {fy: found[0] for fy, found in sorted(ids.items()) if len(found) == 1}
    if not datasets:
        raise CatalogError("no ticket datasets in the NYC Open Data catalog")
    return datasets


def refresh_datasets() -> None:
    """Replace config.TICKET_DATASETS with what the catalog lists now."""
    found = catalog_datasets()
    config.TICKET_DATASETS.clear()
    config.TICKET_DATASETS.update(found)


def dataset_id(fy: int) -> str:
    """The dataset that holds a fiscal year today. Exits if there is none."""
    refresh_datasets()
    if fy not in config.TICKET_DATASETS:
        sys.exit(
            f"FY{fy}: no dataset named 'Parking Violations Issued - Fiscal Year {fy}' in the "
            f"NYC Open Data catalog. Listed: {sorted(config.TICKET_DATASETS)}"
        )
    return config.TICKET_DATASETS[fy]


def open_years(today: dt.date) -> list[int]:
    """Fiscal years whose data may still change: started, and not yet settled.

    A year without a dataset is left out for NEW_YEAR_GRACE_DAYS, then listed anyway so
    that downloading it fails and someone finds out."""
    try:
        refresh_datasets()
    except (requests.RequestException, CatalogError) as e:
        # Still list the years: downloading them asks the catalog again, and fails there.
        _warn(f"couldn't read the catalog ({e}), using the known list")
    years = []
    for fy in range(min(config.TICKET_DATASETS), fiscal_year(today) + 1):
        if today > dt.date(fy, 6, 30) + dt.timedelta(SETTLE_DAYS):
            continue
        if fy not in config.TICKET_DATASETS:
            if today <= dt.date(fy - 1, 7, 1) + dt.timedelta(NEW_YEAR_GRACE_DAYS):
                _warn(f"FY{fy} has started but the city hasn't published its dataset yet")
                continue
            _warn(
                f"FY{fy}: still no dataset named 'Parking Violations Issued - Fiscal Year {fy}'. "
                "Check NYC Open Data for a new name."
            )
        years.append(fy)
    return years


def _where(precincts: tuple[int, ...] | None) -> str | None:
    if not precincts:
        return None
    return f"violation_precinct in ({', '.join(str(p) for p in precincts)})"


def _and(*clauses: str | None) -> str | None:
    parts = [f"({c})" for c in clauses if c]
    return " and ".join(parts) or None


def _get(url: str, params: dict[str, str], attempts: int = 8) -> requests.Response:
    """GET with retries. The city's server sometimes drops a connection mid-page
    (seen in the first citywide test run), so any network error is retried."""
    headers = {"X-App-Token": config.SOCRATA_APP_TOKEN} if config.SOCRATA_APP_TOKEN else {}
    for attempt in range(1, attempts + 1):
        try:
            resp = requests.get(url, params=params, headers=headers, timeout=300)
            if resp.status_code == 200:
                return resp
            if resp.status_code not in (429, 500, 502, 503, 504) or attempt == attempts:
                resp.raise_for_status()
        except requests.HTTPError:
            raise
        except requests.RequestException as e:
            if attempt == attempts:
                raise
            _warn(f"network error ({type(e).__name__}), retrying")
        time.sleep(min(2**attempt, 120))
    raise AssertionError("unreachable")


def _url(fy: int, kind: str) -> str:
    return f"https://{config.SOCRATA_DOMAIN}/resource/{dataset_id(fy)}.{kind}"


def _parquet(path: Path) -> str:
    # hive_partitioning=false: don't turn the "fy=YYYY" folder name into a column.
    return f"read_parquet('{path.as_posix()}', union_by_name=true, hive_partitioning=false)"


def _count(path: Path) -> int:
    return duckdb.sql(f"select count(*) from {_parquet(path)}").fetchall()[0][0]


def remote_batches(fy: int, where: str | None) -> dict[str, int]:
    """Rows per `:created_at` batch in the city's dataset (one small query)."""
    params = {"$select": ":created_at, count(*) as n", "$group": ":created_at", "$limit": "50000"}
    if where:
        params["$where"] = where
    return {r[":created_at"]: int(r["n"]) for r in _get(_url(fy, "json"), params).json()}


def check_dataset_year(fy: int, where: str | None) -> None:
    """Exit unless most of the dataset's tickets are dated inside the fiscal year. Guards a
    stored year against being overwritten with another year's tickets, in case the city
    renames a dataset and swaps its data at different times. (~2% of dates are outside.)"""
    in_year = f"issue_date between '{fy - 1}-07-01T00:00:00' and '{fy}-06-30T23:59:59'"

    def count(clause: str | None) -> int:
        params = {"$select": "count(*) as n"}
        if clause:
            params["$where"] = clause
        return int(_get(_url(fy, "json"), params).json()[0]["n"])

    total, inside = count(where), count(_and(where, in_year))
    if inside * 2 < total:
        sys.exit(
            f"FY{fy}: only {inside:,} of {total:,} tickets in dataset {dataset_id(fy)} are dated "
            "inside this fiscal year. It seems to hold another year. Nothing was changed."
        )


def local_batches(file: Path) -> dict[str, int] | None:
    """Rows per batch in a stored file. None if the file has no batch column (older format)."""
    if CREATED not in duckdb.sql(f"select * from {_parquet(file)}").columns:
        return None
    rows = duckdb.sql(f'select "{CREATED}", count(*) from {_parquet(file)} group by 1').fetchall()
    return {c: n for c, n in rows if c is not None}


def plan_update(local: dict[str, int] | None, remote: dict[str, int]) -> str | None:
    """What `--update` must fetch. Returns "full" for a fresh download, else the newest
    stored batch (fetch rows added after it), or None if nothing is new.

    Stored batches can be a little smaller than the city's (a later batch may replace a
    ticket by summons number), never bigger and never missing. Anything else means the
    city reloaded the dataset."""
    if not local:
        return "full"
    for created, n in local.items():
        if remote.get(created, 0) < n:
            return "full"
    newest = max(local)
    if any(created not in local and created < newest for created in remote):
        return "full"
    return newest if any(created > newest for created in remote) else None


def _download_pages(fy: int, where: str | None, pages_dir: Path) -> int:
    """Download every row matching `where` into numbered Parquet pages. Resumes from the
    pages already in pages_dir if they were made by the same query. Returns rows saved."""
    query_file = pages_dir / "query.json"
    query = {"dataset": dataset_id(fy), "fy": fy, "where": where, "page_size": PAGE_SIZE}
    if not (query_file.exists() and json.loads(query_file.read_text()) == query):
        shutil.rmtree(pages_dir, ignore_errors=True)
        pages_dir.mkdir(parents=True)
        query_file.write_text(json.dumps(query))

    pages = sorted(pages_dir.glob("*.parquet"))
    offset = sum(_count(p) for p in pages)
    if pages:
        print(f"  FY{fy}: resuming after {offset:,} rows", flush=True)
        if _count(pages[-1]) < PAGE_SIZE:
            return offset  # the last page was short: the download had already finished

    con = duckdb.connect()
    page = len(pages)
    csv_file = pages_dir / "page.csv"
    while True:
        # :id gives a stable order, so paging by offset neither skips nor repeats rows.
        params = {
            "$select": "*, :created_at",
            "$order": ":id",
            "$limit": str(PAGE_SIZE),
            "$offset": str(offset),
        }
        if where:
            params["$where"] = where
        body = _get(_url(fy, "csv"), params).content
        if body.count(b"\n") <= 1:  # header only: no more rows
            break
        csv_file.write_bytes(body)
        src = f"read_csv('{csv_file.as_posix()}', all_varchar=true, hive_partitioning=false)"
        cols = [r[0] for r in con.sql(f"describe select * from {src}").fetchall()]
        keep = [
            f'"{c}"' if c != ":created_at" else f'":created_at" as {CREATED}'
            for c in cols
            if c not in config.DROPPED_COLUMNS
        ]
        part = pages_dir / f"{page:05d}.parquet"
        tmp = part.with_suffix(".tmp")
        con.sql(
            f"copy (select {', '.join(keep)} from {src}) "
            f"to '{tmp.as_posix()}' (format parquet, compression zstd)"
        )
        rows = _count(tmp)
        os.replace(tmp, part)  # a page counts only once it's fully written
        csv_file.unlink()
        offset += rows
        page += 1
        print(f"  FY{fy}: {offset:,} rows", flush=True)
        if rows < PAGE_SIZE:
            break
    return offset


def _write(out_file: Path, select_sql: str) -> None:
    """Write a query to out_file, replacing it only once the new file is complete."""
    tmp = out_file.with_name("tickets.parquet.tmp")
    duckdb.sql(f"copy ({select_sql}) to '{tmp.as_posix()}' (format parquet, compression zstd)")
    os.replace(tmp, out_file)


def fetch_year(
    fy: int, precincts: tuple[int, ...] | None, force: bool = False, update: bool = False
) -> int:
    """Download one fiscal year. Returns the number of new rows written (-1 if skipped).

    Without update, an existing file is left alone: it was only written once every page
    had arrived, so it's complete. With update, only batches the city added since are
    downloaded and merged in."""
    out_dir = config.RAW_DIR / f"fy={fy}"
    out_file = out_dir / "tickets.parquet"
    pages_dir = out_dir / "_pages"
    where = _where(precincts)
    since = "full"

    if out_file.exists() and not force:
        if not update:
            print(f"  FY{fy}: already downloaded, skipping (--update for new tickets)")
            return -1
        since = plan_update(local_batches(out_file), remote_batches(fy, where))
        if since is None:
            print(f"  FY{fy}: up to date")
            return 0
        if since == "full":
            print(f"  FY{fy}: the city reloaded this year (or old file format), downloading all")

    if since == "full":
        check_dataset_year(fy, where)
        n = _download_pages(fy, where, pages_dir)
        if n == 0:
            print(f"  FY{fy}: no rows matched")
            shutil.rmtree(pages_dir)
            return 0
        _write(out_file, f"select * from {_parquet(pages_dir / '*.parquet')}")
        shutil.rmtree(pages_dir)
        return n

    print(f"  FY{fy}: fetching rows added after {since}")
    n = _download_pages(fy, _and(where, f":created_at > '{since}'"), pages_dir)
    if n:
        pages, old = _parquet(pages_dir / "*.parquet"), _parquet(out_file)
        # A ticket that arrives again replaces the stored copy (the city may have corrected it).
        _write(
            out_file,
            f"""select * from {pages}
                union all by name
                select * from {old}
                where summons_number is null
                   or summons_number not in (select summons_number from {pages}
                                             where summons_number is not null)""",
        )
    shutil.rmtree(pages_dir)
    return n


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("years", nargs="*", type=int, help="fiscal years, e.g. 2026 2016")
    parser.add_argument(
        "--precincts",
        nargs="*",
        type=int,
        default=list(config.PILOT_PRECINCTS),
        help="NYPD precincts to keep (default: pilot area). Pass --precincts with no "
        "values for citywide.",
    )
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument(
        "--force", action="store_true", help="download again even if the year already exists"
    )
    mode.add_argument("--update", action="store_true", help="add tickets the city added since")
    parser.add_argument(
        "--open-years",
        action="store_true",
        help="print the fiscal years whose data may still change, and exit",
    )
    args = parser.parse_args(argv)

    if args.open_years:
        print(" ".join(str(fy) for fy in open_years(dt.date.today())))
        return
    if not args.years:
        parser.error("give at least one fiscal year")
    precincts = tuple(args.precincts) or None
    for fy in args.years:
        print(f"FY{fy} ({'precincts ' + str(precincts) if precincts else 'citywide'})")
        n = fetch_year(fy, precincts, force=args.force, update=args.update)
        if n > 0:
            print(f"  wrote {n:,} new rows to data/raw/fy={fy}/tickets.parquet")


if __name__ == "__main__":
    main()
