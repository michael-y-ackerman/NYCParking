---
name: merge-task
description: Merge a finished task branch (task/<id>) into main and fold its notes into PROJECT.md. Use when the user says "merge task/d1", "merge W37" or similar, in the main session.
---

# Merge a task branch

Worktrees started with `claude --worktree <name>` live under `.claude/worktrees/`. Check `git worktree list` and `git branch` for the exact branch name.

1. Review `git log main..<branch>` and `git diff main...<branch>`. Check that it stayed in its task's folders, didn't change a contract silently, and didn't commit data or secrets.
2. Merge with `git merge --no-ff <branch>`, then run lint, format check and tests for both `pipeline/` and `web/`. On conflicts, resolve them and explain the resolution to the user.
3. Update PROJECT.md:
   - Move the task's row, marked **Done**, from the task board to the end of the Done tasks table in HISTORY.md.
   - Move tasks whose dependencies are now met to **Ready**.
   - Fold in `notes/<task-id>.md` and anything else from the agent's report.
   - Add its new tasks to the board without asking (renumber if the ID is taken).
   - Copy every **Follow-ups** item into **Open issues**, under the matching group heading, unless already resolved or already listed (merge duplicates instead of adding them).
   - Move Open issues the branch resolves to HISTORY.md.
   - `git rm` the notes file and commit.
4. Clean up: `git worktree remove <path>` and `git branch -d <branch>`.
5. Give the user a short summary and suggest the next tasks: Ready tasks, MVP before Nice, P1 first.
