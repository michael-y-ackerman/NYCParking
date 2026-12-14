# pipeline/

Python package `nycparking`: offline data processing. Each module's docstring says what it does and how to run it; read that rather than guessing. Data contracts are in `schema.py`, paths and dataset IDs in `config.py`.

Run from `pipeline/` (Git Bash paths):
```
python -m venv .venv && .venv/Scripts/python -m pip install -e ".[dev]"
.venv/Scripts/ruff check . && .venv/Scripts/ruff format .
.venv/Scripts/pytest                        # or tests/test_x.py::name
.venv/Scripts/python -m nycparking.<module> # see the module's docstring
```

Build order: `fetch` → `clean` → `blockfaces` → `match` → `rules` → `curb` → `model` → `blockstats` → `tiles`. `sample_risk` regenerates the fake web sample (rerun after `blockfaces`). `holidays` writes `web/public/holidays.json` (rerun when `holidays.py` changes; a test fails if it's stale). `curb`, `blockstats` and `tiles` need Docker Desktop running (tippecanoe).

Gotchas:
- Read Parquet under `data/raw/fy=*` with `hive_partitioning=false`, or DuckDB adds an `fy` column from the folder name.
- DuckDB is 2.x: relations have no `fetchone()`. Use `fetchall()` or `.limit(1).fetchall()`.
- Write files with LF: `write_bytes` or `open(..., newline="\n")`, not plain `write_text`.
- Ticket downloads are slow (~4.5 min per UWS year without an app token). Reuse `data/raw/`; don't re-download.
