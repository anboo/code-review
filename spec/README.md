# Specs: less cognitive load, visible review progress

The review page already does the hard part: it puts comments on real lines and keeps
them anchored while the agent edits. What it does not do is tell you **where you are**,
**what changed since you last looked**, and **what deserves your attention right now**.
Every spec here attacks one of those three.

## Principles

- One state file, one process. Every feature below is a computed view over existing
  comment/diff data, or a small optional field in the same JSON. No database, no build
  step, no `npm install`.
- Backward compatible. `loadState` already spreads stored state over `emptyState`, so a
  new field with a default is enough for old files.
- The agent is a first-class user. Anything a human sees should also be reachable via
  MCP (`review_status`, `get_comments`) without dumping the whole diff.
- Cheap. Progress and delta are hashes and counters, not line-by-line comparisons at
  render time. The page polls every 2.5 s; that path must stay under a few milliseconds.
- A feature that does not remove something (a file, a hunk, a click, a scroll) has to
  justify itself. Adding a panel is not a feature.

## Shared vocabulary

A file's state is derived, never stored twice:

| State | Meaning |
| --- | --- |
| `unseen` | never marked viewed, or marked viewed at a different content hash |
| `viewed` | `viewed[path]` equals the current `fileHash` |
| `discussed` | has at least one open comment |
| `settled` | viewed and no open comment |

`progress` (added to `/api/review` and `review_status` by spec 001):

```
progress = {
  files: { total, viewed, unseen, discussed, settled },
  comments: { open, blocking, resolvedThisRound },
  round: { n, openedAt, filesChanged, commentsResolved }
}
```

"Reviewed" never means "approved". It means the human has looked at that content hash.
That distinction is what keeps the number honest.

## Specs

| # | Feature | Problem it removes | Priority | Size |
| --- | --- | --- | --- | --- |
| 001 | [Review progress](001-review-progress.md) | "How much is left?" | P0 | S |
| 002 | [Round delta](002-round-delta.md) | Re-reading everything after every fix | P0 | M |
| 003 | [Focus mode](003-focus-mode.md) | Scrolling a 40-file diff | P1 | S |
| 004 | [Noise control](004-noise-control.md) | Lockfiles, generated code, renames | P1 | M |
| 005 | [Comment triage](005-comment-triage.md) | A blocker and a typo look identical | P2 | S |
| 006 | [Agent brief](006-agent-brief.md) | "What was this branch even about?" | P2 | S |

Suggested order: 001, 002, 003 (they share the progress model), then 004, 005, 006.

## Non-goals

- Multi-user review, approvals, CI integration, PR mirroring. This is a local page for
  one human and one or more agents.
- Storing file contents or full diffs in state. Hashes and comment text only.
- Scoring or gamifying the reviewer. Numbers here describe the diff, not the person.
