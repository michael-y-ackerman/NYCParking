# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

The project's vision, decisions, stack and roadmap live in PROJECT.md, imported here:

@PROJECT.md

## How to work with the user

- Plan before coding, then build in small steps the user can see and review.
- Point out tradeoffs and weak spots.
- Explain things in plain language. The user is new to some of this tooling.
- Treat the Decisions table in PROJECT.md as settled. Reopen a decision only with a new reason, and say what it is.
- When something is decided or done, update PROJECT.md (decisions, stack, roadmap checkboxes) rather than creating new doc files. Docs are limited to three: PROJECT.md (owner), CLAUDE.md (Claude), README.md (visitors).
- Secrets go in `.env` (gitignored). `.env.example` lists the variable names.
- After finishing each task, give a short plain-English summary: what you did, what you changed, and anything I need to check or decide.

## Layout

- `pipeline/`: Python package `nycparking`, the offline data processing. Its virtual environment is at `pipeline/.venv`.
- `web/`: Vite + TypeScript + MapLibre app, deployed to Cloudflare Pages.
- `data/`: downloaded and generated data (gitignored, never committed). `data/tiles/*.pmtiles` are map files; the Vite dev server serves them at `/tiles/*` (plugin in `web/vite.config.ts`). In production, `VITE_BASEMAP_URL` will point at R2.
- `tools/`: downloaded command-line tools (gitignored), e.g. `tools/pmtiles/pmtiles.exe` from the go-pmtiles GitHub releases.

## Commands

Python (run from `pipeline/`, Git Bash paths shown):
```
python -m venv .venv
.venv/Scripts/python -m pip install -e ".[dev]"
.venv/Scripts/ruff check .
.venv/Scripts/ruff format .
.venv/Scripts/pytest                      # all tests
.venv/Scripts/pytest tests/test_x.py::name # one test
```

Web (run from `web/`):
```
npm install
npm run dev      # local dev server
npm run build    # type-check + production build to web/dist
npm run lint
npm run format
npm test         # Vitest
```

NYC basemap (run from the repo root). Rebuild it when you want fresher OpenStreetMap data. Daily builds are listed at https://build-metadata.protomaps.dev/builds.json; use a build whose version matches the `@protomaps/basemaps` major (v4 tiles):
```
tools/pmtiles/pmtiles.exe extract https://build.protomaps.com/YYYYMMDD.pmtiles data/tiles/nyc-basemap.pmtiles --bbox=-74.2591,40.4774,-73.7004,40.9176
```

## Environment notes

- Windows. The GitHub CLI is at `C:\Program Files\GitHub CLI\gh.exe` and isn't on the Git Bash PATH.
- Docker is installed, for tippecanoe.
- TypeScript is pinned to `~6.0` because typescript-eslint doesn't support TypeScript 7 yet. Unpin once it does.
- MapLibre's worker must be set explicitly with `setWorkerUrl(... ?url import)` in `web/src/main.ts`. Vite's bundling breaks MapLibre's default worker lookup, which leaves a blank gray map.
- DuckDB is 2.x: relations no longer have `fetchone()`. Use `fetchall()` or `.limit(1).fetchall()`.
