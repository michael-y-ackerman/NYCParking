"""Shared settings: dataset IDs, pilot area, file locations."""

import os
import subprocess
from pathlib import Path

from dotenv import load_dotenv

REPO_ROOT = Path(__file__).resolve().parents[2]


def _main_checkout(repo_root: Path) -> Path:
    """The main checkout's folder, even when running inside a git worktree.

    data/ and .env are gitignored, so they only exist in the main checkout. Agents
    working in worktrees share them from there instead of each downloading their own.
    """
    try:
        common = subprocess.run(
            ["git", "rev-parse", "--path-format=absolute", "--git-common-dir"],
            cwd=repo_root,
            capture_output=True,
            text=True,
            check=True,
        ).stdout.strip()
        return Path(common).parent
    except (OSError, subprocess.CalledProcessError):
        return repo_root


MAIN_ROOT = _main_checkout(REPO_ROOT)
DATA_DIR = Path(os.getenv("NYCPARKING_DATA_DIR") or MAIN_ROOT / "data")
RAW_DIR = DATA_DIR / "raw"
PROCESSED_DIR = DATA_DIR / "processed"
TILES_DIR = DATA_DIR / "tiles"

load_dotenv(MAIN_ROOT / ".env")
SOCRATA_APP_TOKEN = os.getenv("SOCRATA_APP_TOKEN") or None

SOCRATA_DOMAIN = "data.cityofnewyork.us"

# "Parking Violations Issued - Fiscal Year N" on NYC Open Data. A fiscal year runs July 1
# (N-1) to June 30 (N).
#
# The city REUSES dataset IDs: pvqr-7yc4 is its "current year" slot (it has been FY2018,
# 2019, ... 2027), and a finished year moves to a new ID. So never download by these IDs.
# fetch.py looks each year up by name in the catalog and replaces this list at run time.
# The values below (seen 2026-12-14) only stand in when the catalog can't be read.
TICKET_DATASETS: dict[int, str] = {
    2014: "jt7v-77mi",
    2015: "c284-tqph",
    2016: "kiv2-tbus",
    2017: "2bnn-yakx",
    2018: "a5td-mswe",
    2019: "faiq-9dfq",
    2020: "p7t3-5i9s",
    2021: "kvfd-bves",
    2022: "7mxj-7a6y",
    2023: "869v-vr48",
    2024: "8zf9-spf8",
    2025: "m5vz-tzqv",
    2026: "9mwx-gamw",
    2027: "pvqr-7yc4",
}

# Pilot area: Upper West Side = NYPD precincts 20 and 24.
PILOT_PRECINCTS: tuple[int, ...] = (20, 24)

# Columns never stored: they identify or describe a specific vehicle and aren't needed.
DROPPED_COLUMNS: tuple[str, ...] = (
    "plate_id",
    "vehicle_body_type",
    "vehicle_make",
    "vehicle_expiration_date",
    "vehicle_color",
    "vehicle_year",
    "unregistered_vehicle",
)
