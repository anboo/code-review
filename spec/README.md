# Specs: less cognitive load, visible review progress

The review page already does the hard part: it puts comments on real lines and keeps them
anchored while the agent edits. What it does not do is tell you **where you are**, **what
changed since you last looked**, **what deserves attention now**, and **what was actually
verified**. Every spec here attacks one of those four.

Start with [PROBLEMS.md](PROBLEMS.md): the evidence on why reviewing AI code is a
different job, and which problem each spec removes. The specs are written as
implementation contracts, not essays.

## Principles

- One state file, one process. Every feature is a computed view over existing
  comment/diff data, or a small optional field in the same JSON. No database, no build
  step, no `npm install`.
- Backward compatible. `loadState` already spreads stored state over `emptyState`, so a
  new field with a default is enough for old files.
- The agent is a first-class user. Anything a human sees is also reachable via MCP
  (`review_status`, `get_comments`, `report_verification`) without dumping the whole diff.
- Cheap. Progress, delta and hotspots are hashes and counters, not line-by-line
  comparisons at render time. The page polls every 2.5 s; that path must stay fast.
- A feature that does not remove something (a file, a hunk, a click, a scroll, a claim the
  reviewer has to re-check) has to justify itself. Adding a panel is not a feature.
- No LLM in the review loop. Detectors are deterministic and explainable; the human is the
  judge. This is the one rule the evidence supports most strongly.

## Shared vocabulary

A file's state is derived, never stored twice:

| State | Meaning |
| --- | --- |
| `unseen` | never marked viewed, or marked viewed at a different content hash |
| `viewed` | `viewed[path]` equals the current `fileHash` and no open comment |
| `discussed` | viewed, with at least one open blocker/issue |
| `settled` | viewed, no open blocker/issue, no unchecked blocker hotspot (008) |

`progress` (added to `/api/review` and `review_status` by spec 001):

```
progress = {
  files: { total, viewed, unseen, discussed, settled },
  comments: { open, blockers, nits },   // open = blockers + issues
  hotspots: { blocker, warn, hint, uncheckedBlockers },   // spec 008
  round: { n, openedAt, filesChanged, commentsResolved }, // spec 002
}
```

"Reviewed" never means "approved". It means the human has looked at that content hash.
That distinction is what keeps the number honest.

## Specs

| # | Feature | Problem it removes | Priority | Size |
| --- | --- | --- | --- | --- |
| 000 | [Problems and evidence](PROBLEMS.md) | What actually hurts, with sources | — | — |
| 001 | [Review progress](001-review-progress.md) | "How much is left, what did I look at?" | P0 | S |
| 002 | [Round delta](002-round-delta.md) | Re-reading everything after every fix | P0 | M |
| 003 | [Focus mode](003-focus-mode.md) | Scrolling a 40-file diff | P1 | S |
| 004 | [Noise control](004-noise-control.md) | Lockfiles, generated code, renames, re-indents | P1 | M |
| 005 | [Comment triage](005-comment-triage.md) | A blocker and a typo look identical | P2 | S |
| 006 | [Change map](006-agent-brief.md) | "What was this branch even about?" | P2 | S |
| 007 | [Verification ledger](007-verification-ledger.md) | "Tests pass" measured against a diff that moved | P0 | S |
| 008 | [Risk hotspots](008-risk-hotspots.md) | Plausible code that is wrong where nobody looks | P0 | M |

Suggested order: 001, 002, 007, 008 (they share the progress/report model), then 003,
004, then 005, 006.

`TASK-VIEWED-REALTIME-1.md` is an existing implementation task for live updates and
content-bound viewed marks. It is compatible with 001 and 002; keep it as the low-level
task and do not duplicate it here.

## Problem map

| Problem (000) | Specs |
| --- | --- |
| P1 volume, triage, queue | 001, 003, 008 |
| P2 re-review after every iteration | 002 |
| P3 plausible-but-wrong, complexity | 008, 006 |
| P4 author understanding, endorsement | 001, 007, 006 |
| P5 rubber-stamping | 001, 008 |
| P6 noise and scope creep | 004, 006 |
| P7 test subversion | 008, 003 |
| P8 swallowed errors | 008 |
| P9 invented APIs/packages | 008 |
| P10 duplication and bloat | 008 |
| P11 overclaimed verification | 007 |
| P12 AI review output overload | 005 |
| P13 comprehension debt | 006 |

## Non-goals

- Multi-user review, approvals, CI integration, PR mirroring. This is a local page for
  one human and one or more agents.
- Storing file contents or full diffs in state. Hashes and comment text only.
- Scoring or gamifying the reviewer. Numbers here describe the diff, not the person.
- Any auto-approval. Risk data sorts attention; it never decides a merge.
