# CLAUDE.md

**Be concise.** This file loads into every session, so keep it short. Details for one part of the repo go in `pipeline/CLAUDE.md` or `web/CLAUDE.md` (read the one for the part you touch before running its commands); procedures go in `.claude/skills/`.

## Reading PROJECT.md

It's large; never read it whole. Find your task's row on the **Task board** with Grep, then read only the sections the row names. Read **Open issues** only under the group heading for your area, and the **Decisions** table only if your task touches a decision (treat it as settled; reopen only with a new reason, and say what it is). HISTORY.md holds finished work: append-only, read only if a task needs the background.

## How to work with the user

- Plan before coding; point out tradeoffs and weak spots. Explain in plain language; the user is new to some of this tooling.
- Make obvious fixes yourself. Bring the user only real choices, with a recommendation.
- Add new tasks yourself (board format, priority P1–P3, scope MVP or Nice) and tell the user what you added.
- Never leave an open question only in chat: put it in **Open issues** (what, why it matters, what settles it or when to revisit).
- Record decisions and progress in PROJECT.md. Human docs are only PROJECT.md (owner), README.md (visitors) and HISTORY.md, plus temporary `notes/<task-id>.md`; Claude's instructions are CLAUDE.md files and skills.
- Secrets go in `.env` (gitignored); `.env.example` lists the names.
- End each task with a short plain-English summary: what changed, and what the user must do themselves before work can move on (not reviewing or deciding).

## Task agents (one task from the board each; up to 5 at once)

- Work on branch `task/<task-id>` in your own worktree, never the main checkout. Set it up first: `.venv` and `node_modules` aren't shared (`data/` and `.env` are, via `config.DATA_DIR` and `web/vite.config.ts`).
- Stay inside your task's folders. Need a change elsewhere (another module, a shared file, a new dependency)? Stop and report it.
- Contracts are `pipeline/nycparking/schema.py` and `web/src/risk.ts`. Never change an existing one in an ordinary task; propose it. Adding a contract for your task's new output is fine; say so.
- Don't edit PROJECT.md or CLAUDE.md. Write `notes/<task-id>.md` instead: findings, decisions, stack changes, board update, **New tasks**, and a closing **Follow-ups** list (open issues, findings for other tasks, proposed contract changes). Leave a `TODO(follow-up):` at the relevant code too.
- Before finishing: lint, format and tests pass for what you touched; commit on your branch. Don't merge or push.
- Final report: branch, what was done, how it was verified, what's left or blocked, decisions needed, new tasks added.
- Subagents: Haiku for searching, reading, git and status checks; Sonnet for normal coding; Opus only for design or what Sonnet failed at. Reports under 150 words.

Merging a finished branch: the `merge-task` skill.

## Repo map

- `pipeline/`: Python package `nycparking`, the offline data processing.
- `web/`: Vite + TypeScript + MapLibre app.
- `data/`: downloaded and generated data, gitignored, never committed. `data/tiles/*.pmtiles` are the map files.
- `tools/`: downloaded command-line tools (gitignored), e.g. `tools/pmtiles/pmtiles.exe`.

## Environment

- Windows. GitHub CLI: `C:\Program Files\GitHub CLI\gh.exe` (not on the Git Bash PATH). Docker is installed (tippecanoe).
- Line endings are LF everywhere. `npm run format` and `ruff format .` fix stray CRLF.
