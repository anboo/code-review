# Spec runner

How an unattended agent turns a file in `spec/` into a merged change. The cron only
starts the agent; everything below is the contract it follows.

## Scope

- Task files are `spec/TASK-*.md` and numbered specs `spec/[0-9]*-*.md`.
  `spec/README.md` and this file are not tasks.
- Processed tasks move to `spec/done/`.
- Runtime state is `spec/.state/<basename>.json` (gitignored).

## Steps

1. `ls spec/*.md`, keep only task files. For each, read `spec/.state/<basename>.json`.
   Skip when the status is `done`, or `running` and `started` is less than 2 hours old,
   or `failed` and `finished` is less than 2 hours old.
2. Take the first remaining file and write `{"status":"running","started":"<ISO>"}` to its state file.
3. Create a worktree: `git worktree add /var/www/code-viewer-worktrees/<slug> -b spec/<slug> main`.
4. Read the spec end to end. Implement exactly what it says, including the tests it asks for.
   No scope creep, no refactors nobody asked for. Run `npm test` until green.
5. Ask the `reviewer` subagent to review the branch diff. Fix findings that are real bugs or
   regressions; ignore style and preference.
6. `git checkout main` and `git merge --no-ff spec/<slug>`. Resolve conflicts yourself, keeping
   both intents. Run `npm test` on main afterwards.
7. `git worktree remove /var/www/code-viewer-worktrees/<slug>`, move the task to `spec/done/`,
   write `{"status":"done","finished":"<ISO>"}` and commit as `spec: <task name>`.
8. On an unrecoverable failure: state `{"status":"failed","reason":"...","finished":"<ISO>"}`,
   leave the worktree in place for inspection, and stop. Do not retry before 2 hours pass.

If nothing is pending, reply exactly `NOTHING` and stop. Do not summarise the repo, do not read
files you were not asked to change.

## Rules

- Never push. Never touch `spec/` files other than the one being processed.
- Never edit `vendor/`; it is downloaded third-party code.
- `npm test` must pass on `main` after the merge. A red main is worse than an unmerged branch.
- One task per run. The cron will come back for the next one.
