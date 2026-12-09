# 001 — Review progress: where am I, what is left, what did I actually look at

Solves P1 (volume and triage), part of P5 (rubber-stamping), part of P4 (endorsement).
Problems: see [000](PROBLEMS.md). Related: [002](002-round-delta.md),
[008](008-risk-hotspots.md).

## Problem

The page shows `round 3` and a file count. It does not answer the three questions a
reviewer asks on opening a 40-file diff: how much is left, which file is worth opening
first, and what did I already look at. The sidebar has viewed counts, but "viewed" is a
local boolean with no denominator, no resume point, and no record at the end.

The research reason this matters: under volume, people do not decide to review less —
they habituate. Approval drifts up and comments drift down while queue time grows
([000](PROBLEMS.md), P5). A progress model that ends in "done" with no trace of
coverage makes the habit cheaper.

## Proposal

Three pieces, all computed from data that already exists:

1. **A progress line** in the header: `7/12 files · 3 open comments · 2 risks unchecked`.
   Clicking opens a per-file list with state, size and links.
2. **A review queue.** `f` (existing) and new `[`/`]` move through files in risk order
   (spec 008); marking a file viewed advances to the next one instead of leaving the
   reader at the bottom of a long file.
3. **A submit gate with a review report.** Pressing "review done" shows what was covered,
   what was not, and what was explicitly skipped; the resulting report is stored in the
   round and is readable by the agent.

## File state

Derived per payload, never stored twice:

| State | Condition |
| --- | --- |
| `unseen` | no `viewed[path]`, or `viewed[path] !== fileHash` |
| `viewed` | hash matches and no open comments |
| `discussed` | hash matches and at least one open comment |
| `settled` | hash matches, no open comments, no unchecked blocker hotspots |

Files excluded from the denominator (spec 004): binary files and the "machine files"
group (lockfiles, generated, minified, vendored). They stay visible; they just do not
inflate the number a human is judged by. Dependency changes inside them surface as
hotspots (008), so exclusion cannot hide the thing that matters.

## State and API

No new stored counters. Add to state:

```js
lastFile: 'src/review.mjs',   // resume point, updated by the page
startedAt: '2026-12-09T...',  // first open, for "review age" only
reports: [],                  // last 10 round reports, newest last
```

`reviewPayload` adds:

```js
progress: {
  files: { total, viewed, unseen, discussed, settled },
  comments: { open, blockers, nits },   // open = blockers + issues; nits do not move it (005)
  hotspots: { blocker, warn, hint, uncheckedBlockers },   // 008; zero without it
  round: { n, openedAt, filesChanged, commentsResolved }, // 002; zeros without it
}
```

and `lastFile` in the payload. `review_status` returns `progress` unchanged.

`POST /api/submit` gains a body:

```json
{ "notes": "I checked the retry path; the new cache key worries me.",
  "acknowledged": ["test-weakened|src/x.test.mjs|k9m2"] }
```

It increments the round, writes the delta snapshot (002), and stores:

```js
reports[n] = {
  at, viewed: 7, total: 12,
  comments: { open: 3, resolvedThisRound: 4 },
  acknowledged: [ ... ],
  verification: { stale, commands, notVerified },   // 007
  notes,
}
```

The report is the record that replaces "I clicked done". `notes` is optional, 500 chars,
one or two lines in the reviewer's words — the only place the page asks for understanding
rather than inspection (P4). Never required.

## UI

- Header: `7/12 files` with a thin bar (viewed + settled, not percentages with decimals),
  then comment and risk chips that scroll to the relevant section.
- Bar is not a score. No green checkmarks, no "100% approved". At full coverage it says
  `all files looked at` — nothing more.
- Sidebar: each file row shows state dot, `+/-` counts, open comment count, risk count.
  Rows with unchecked blockers sort above the rest inside their group.
- `[` / `]`: previous/next file in queue order, scroll to its head and set `?file=` via
  `history.replaceState` so a reload lands there.
- `m`: mark viewed and advance. `v` keeps its current meaning (toggle viewed at the file
  at the top).
- Resume: on load, if `lastFile` is still in the payload, scroll to it and show a small
  `resumed` note for 2 s. No modal, no "welcome back" screen.
- While a comment textarea is open, no re-render or scroll (existing `S.editing` gate).

## Submit gate

On "review done":

```
Round 3 · 7 of 12 files looked at · 3 open comments
2 risks not looked at (listed)
Verification: stale (reported in round 2)

[Note (optional): one line]
[go back]  [submit]
```

- Open comments do not block submission: the agent needs them.
- Unchecked blocker hotspots do not block either, but must be acknowledged in the dialog;
  the acknowledgement is stored per hotspot key in the report (008 defines the key).
- Submitting with zero files viewed is allowed but the dialog says so in one line.
- The page sends `notes` and `acknowledged` to `/api/submit`.

## Edge cases

- New files appear after the user reached 12/12: total grows, progress drops, and the
  header shows `+2 new` for one poll. No toast.
- A file changes after being viewed: it becomes `unseen` again (already the behavior of the
  existing viewed-hash check; the server now also filters, see
  `TASK-VIEWED-REALTIME-1.md`).
- Base or paths change: all viewed marks are already dropped server-side; progress resets
  with the payload, no special case.
- Whole-file mode: same model; total is the file list.
- Two tabs: each has its own queue position; `lastFile` is a single shared value, last
  writer wins — acceptable for one human.
- `reset`: clears viewed, comments, reports and snapshots; `startedAt` resets.

## Acceptance criteria

- Progress numbers equal a manual count on a fixture with viewed, discussed, unseen and
  excluded files.
- `100%` never appears while an unchecked blocker exists in any viewed file.
- `m` on the last file in the queue does not wrap to the first silently; it stays and the
  header shows `end of queue`.
- Reload lands on `lastFile`; a removed `lastFile` lands at the top without an error.
- Submitting stores a report readable from `review_status` and preserves `notes` verbatim.
- Machine files do not move `total`; adding a dependency still produces a blocker (008).
- Old state files without `lastFile`, `startedAt` and `reports` load and render.

## Out of scope

- Time tracking, review velocity, per-reviewer analytics.
- Per-hunk viewed marks (see TASK-VIEWED-REALTIME-1.md for the rename/hash rules).
- Approvals, enforcement, or a merge decision. The report is evidence, not permission.
