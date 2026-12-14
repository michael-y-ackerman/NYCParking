# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Project details live in PROJECT.md. Don't read it all: read only your task's row on the Task board, plus any section your task names. Read the Decisions table only if your task touches a decision.

## How to work with the user

- Plan before coding, point out tradeoffs and weak spots.
- Explain things in plain language. The user is new to some of this tooling.
- Treat the Decisions table in PROJECT.md as settled. Reopen a decision only with a new reason, and say what it is.
- When something is decided or done, update PROJECT.md (decisions, stack, roadmap checkboxes) rather than creating new doc files. Docs are limited to four: PROJECT.md (owner), CLAUDE.md (Claude), README.md (visitors), and HISTORY.md (finished work moved out of PROJECT.md: Done tasks, resolved Open issues, completed checklists; append-only, don't read it unless a task needs the background). The one exception is temporary `notes/<task-id>.md` files from parallel agents (see below), which are deleted once merged into PROJECT.md.
- Secrets go in `.env` (gitignored). `.env.example` lists the variable names.
- After finishing each task, give a short plain-English summary: what you did, what you changed, and anything I need to check or decide.
- **Make obvious fixes yourself; don't ask.** Bring the user only real choices, with a recommendation.
- **Add new tasks yourself; don't propose them.** When you find work worth a task, add it to the task board (task agents: under **New tasks** in your notes file) in the board's format, with a priority (P1–P3) and a scope (MVP or Nice). Then tell the user what you added.
- **Never leave an open question only in chat.** The user may close the session or skim the summary. Anything deferred, undecided, or needing a later check or action goes in **Open issues** in PROJECT.md (task agents: put them under **Follow-ups** in your `notes/<task-id>.md`). Write what it is, why it matters, and what would settle it or when to revisit it.
- When summarizing work done, be concise. Also make it clear what the user directly NEEDS to do. This doesn't include "reviewing", or "making decisions", but if anything is mandatory to be reviewed or done by the user in order to progress forward. 

## Working as one of several parallel agents

Several agents may work on this repo at the same time. Each takes one task from the **Task board** in PROJECT.md.

- **Work in your own git worktree on your own branch** (`task/<task-id>`, e.g. `task/D1`), never directly in the main checkout. Agent isolation and `claude --worktree` branch from the local `main` (see `.claude/settings.json`).
- **Set up the worktree first.** `.venv` and `node_modules` aren't shared: run the Python and/or web setup commands below for the parts you touch. `data/` and `.env` are shared automatically. `config.DATA_DIR` and `web/vite.config.ts` resolve them from the main checkout.
- **Stay inside your task's folders.** If you need a change elsewhere (another track's module, a shared file, a new dependency), stop and report it rather than making it.
- **Contracts are the boundaries between tracks:** `pipeline/nycparking/schema.py` (clean tickets, risk output, block-faces) and `web/src/risk.ts`. Build against them. Never change an existing contract inside an ordinary task; propose the change in your report. Adding a new contract for your task's own new output is fine: put it in `schema.py` and say so in your report.
- **Don't edit PROJECT.md or CLAUDE.md** in a task branch, since every agent would conflict there. Instead, write `notes/<task-id>.md` (e.g. `notes/D1.md`) and commit it on your branch. List anything PROJECT.md should gain: findings, decisions made or needed, stack changes, and the task board/roadmap update. Keep it short; whoever merges folds it into PROJECT.md and deletes it.
- **Before finishing:** lint, format and tests pass for everything you touched. Commit on your branch with a clear message. Don't merge into `main` or push; the user merges.
- **Follow-ups go in the notes file, not just the report.** End `notes/<task-id>.md` with a **Follow-ups** list: each open issue, finding for another task, or proposed contract change. Also leave a `TODO(follow-up):` comment at the relevant code, if there is one. This way nothing is lost if the chat is closed.
- **Final report:** the branch name, what was done, how it was verified, anything left over or blocked, and anything the user needs to decide. List the new tasks you added to your notes file.
- Data downloads are slow (about 4.5 minutes per UWS year without an app token). Reuse what's in `data/raw/` and don't re-download.
- Subagent models: Haiku for searching, reading, git and status checks; Sonnet for normal coding; Opus only for design or something Sonnet failed at.
- Subagent reports: under 150 words.
- Run at most 5 task agents at once.

## Merging a task branch (main session, when the user says e.g. "merge task/d1")

Worktrees started with `claude --worktree <name>` live under `.claude/worktrees/`. Check `git worktree list` and `git branch` for the exact branch name.

1. Review `git log main..<branch>` and `git diff main...<branch>`. Check that it stayed in its task's folders, didn't change a contract silently, and didn't commit data or secrets.
2. Merge into `main` with `git merge --no-ff <branch>`, then run lint, format check and tests for both `pipeline/` and `web/`. On conflicts, resolve them and explain the resolution to the user.
3. Update PROJECT.md: move the task's row, marked **Done**, from the task board to the end of the Done tasks table in HISTORY.md, move tasks whose dependencies are now met to **Ready**, and fold in the branch's `notes/<task-id>.md` (and anything else from the agent's report). Add its new tasks to the board without asking (renumber if the ID is already taken) and copy every item under its **Follow-ups** into **Open issues** (or onto the task board), unless it was already resolved. Move any Open issues the branch resolves to HISTORY.md. Then `git rm` the notes file and commit.
4. Clean up: `git worktree remove <path>` and `git branch -d <branch>`.
5. Give the user a short summary and suggest the next tasks to start: Ready tasks, MVP before Nice, P1 first.

## Layout

- `pipeline/`: Python package `nycparking`, the offline data processing. Its virtual environment is at `pipeline/.venv`.
  - `config.py`: paths, dataset IDs per fiscal year, pilot precincts. `schema.py`: data contracts.
  - `blockfaces.py`: downloads LION and precinct boundaries, builds block-faces to `data/processed/blockfaces/`.
  - `fetch.py`: download tickets to `data/raw/fy=YYYY/tickets.parquet` (raw text columns, vehicle columns dropped). `clean.py`: raw → `data/processed/tickets/fy=YYYY/tickets.parquet` in the clean-ticket contract format. `profile.py`: summary stats. `sample_risk.py`: generates the fake risk sample. `tiles.py`: risk GeoJSON → `data/tiles/risk.pmtiles` via tippecanoe in Docker. `holidays.py`: DOT's alternate-side suspension calendar (hardcoded, per year) → `web/public/holidays.json` (`web/src/holidays.ts` reads it). `match.py` also writes `block_only.parquet` (contract 5: side-less tickets and their candidate curbs). `rules.py`: DOT parking signs and meters → `data/processed/rules/` (contract 6: rules per curb, hourly calendar, rule confidence); raw files in `data/raw/dot_signs/` and `dot_meters/`. `curb.py`: rules, hydrants and bus stops per curb → `data/tiles/curb.pmtiles` (contract 8). `blockstats.py` + `fines.py`: per-curb ticket history and DOF fines → `data/tiles/blockstats.pmtiles` (contract 7). `model.py`: risk model, clean tickets + matches → `data/processed/risk/risk.geojson` in the risk contract format.
- `web/`: Vite + TypeScript + MapLibre app, deployed to Cloudflare Pages. `src/risk.ts` holds the risk contract types and the stay-risk calculation. `public/sample/risk-sample.geojson` is FAKE risk data in the contract's format, on the real UWS block-faces (rerun `sample_risk` after rebuilding block-faces), for building the UI before the real model exists. `public/basemap/` holds the basemap's fonts and icons (committed; `web/scripts/basemap-assets.mjs` downloads them).
- `data/`: downloaded and generated data (gitignored, never committed). Read Parquet under `data/raw/fy=*` with `hive_partitioning=false`, or DuckDB adds an `fy` column from the folder name. `data/tiles/*.pmtiles` are map files; the Vite dev server serves them at `/tiles/*` (plugin in `web/vite.config.ts`). In production, `VITE_BASEMAP_URL` will point at R2.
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
.venv/Scripts/python -m nycparking.fetch 2026 2016   # download UWS tickets for those fiscal years
.venv/Scripts/python -m nycparking.clean 2026 2016   # clean those years (no args: every downloaded year)
.venv/Scripts/python -m nycparking.profile           # summarize what's downloaded
.venv/Scripts/python -m nycparking.sample_risk       # regenerate the fake risk sample
.venv/Scripts/python -m nycparking.blockfaces        # build UWS block-faces from LION (~10 s)
.venv/Scripts/python -m nycparking.match             # match cleaned tickets to block-faces (~2 s)
.venv/Scripts/python -m nycparking.rules             # parking rules from DOT signs/meters (~2 s; --refresh downloads again)
.venv/Scripts/python -m nycparking.curb              # rules, hydrants, bus stops per curb → data/tiles/curb.pmtiles (Docker; after rules)
.venv/Scripts/python -m nycparking.model             # risk model → data/processed/risk/risk.geojson (<1 s)
.venv/Scripts/python -m nycparking.blockstats        # ticket history per curb → data/tiles/blockstats.pmtiles (Docker running; rerun after model)
.venv/Scripts/python -m nycparking.tiles             # risk → data/tiles/risk.pmtiles (Docker Desktop running; --sample for the fake data)
```

Web (run from `web/`). The user starts and stops the dev server themselves; don't leave one running in the background.
```
npm install
npm run dev      # local dev server
npm run build    # type-check + production build to web/dist
npm run lint
npm run format
npm test         # Vitest (unit tests in src/)
npm run e2e      # Playwright smoke test, headless Chrome, desktop + phone (several minutes on this PC; starts its own server on port 5199)
npm run e2e:screenshots  # save app screenshots to web/e2e/screenshots/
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
- Line endings are LF everywhere (`.gitattributes`, `.editorconfig`). Windows tools default to CRLF, so write files with LF: in Python use `write_bytes` or `open(..., newline="\n")`, not plain `write_text`. `npm run format` and `ruff format .` fix stray CRLF.
- DuckDB is 2.x: relations no longer have `fetchone()`. Use `fetchall()` or `.limit(1).fetchall()`.
