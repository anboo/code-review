# 006 — Change map: the agent's chapters, not its summary

Solves P3 (plausible-but-wrong), P4 (understanding), P6 (scope creep), P13
(comprehension debt). Related: [008](008-risk-hotspots.md), [001](001-review-progress.md).

## Problem

Reviewing someone else's code starts with rebuilding intent from the diff. AI made that
the expensive part: the code is fluent, so there is nothing to trip over, and the agent's
chat summary is a claim the reviewer cannot check. Practitioners converge on a different
artifact: a **change map** — what changed, what moved where, and why — with spot-checks at
representative decision points instead of exhaustive reading (HyperSpy guide, Michelle
Tilley).

The page currently has no place for that artifact. The brief would otherwise live in chat,
where it scrolls away and disappears on restart.

## Proposal

`open_review` accepts an optional `intent` and an ordered `map` of chapters. The page
renders them above the diff, links each chapter to its files, and computes which changed
files the map does **not** mention.

```json
{
  "repo": "...",
  "intent": "Retry invoice sync; a failed sync must surface, not return [].",
  "map": [
    {
      "title": "Retry path",
      "summary": "Adds retries around payments.listInvoices and makes the final failure throw instead of returning [].",
      "files": ["src/sync.mjs"],
      "look_at": "the final catch; what the caller sees after 3 failures"
    },
    {
      "title": "Caller update",
      "summary": "The dashboard handles the thrown error and shows a banner.",
      "files": ["src/dashboard.mjs"]
    }
  ]
}
```

This is a reading plan, not a summary: 3–8 chapters, one to three sentences each, ordered
by the order a reviewer should read, each naming the files it covers and (optionally) the
one thing worth checking there.

## UI

A collapsible panel above the first file:

```
retry invoice sync, round 2                    [collapse]
1  Retry path            src/sync.mjs          1 risk · 2 comments
   Retries around listInvoices; final failure throws. Look at: the final catch.
2  Caller update         src/dashboard.mjs     viewed
   Dashboard handles the error and shows a banner.
unmapped: .github/workflows/ci.yml
```

- Chapter title, one-line summary, file links, counts (viewed, risks, comments).
- Clicking a chapter filters the file list (not the diff) to its files; a second click
  clears the filter.
- The panel is presentational: it never hides a file without a trace. `unmapped` is always
  shown as a count and a list.
- Visually separated and labelled `agent's map, round N`, so it reads as a claim, not as
  page chrome. No confidence badges, no "verified" styling.
- Keys: `c` collapses/expands, `1–9` open a chapter.

## Unmapped files

Deterministic: a file is mapped if its path equals, or starts with `chapterFile + '/'`, for
some chapter file (so `src/lib` covers `src/lib/a.mjs`), or if any chapter path equals its
parent directory. Everything else is `unmapped`.

Unmapped is not "wrong". It is a question with a default answer of "maybe scope creep":

- 1–2 unmapped files: shown under the map, no badge on the file.
- 3+ unmapped files, or any unmapped CI/config/test file (008's `ci-config` /
  test glob): the map footer says `4 files not in the map` and 001's progress lists them
  as `not in the map`. The reviewer can mark the map as incomplete with one click
  (`this one belongs to chapter 2`) or leave it; both are recorded only in the round notes.
- A file added after the map was written is unmapped, which is the point: the map is
  pinned to the round it was written in.

## State

```js
brief = {
  intent, map, at, round, diffHash,
}
```

Stored in the state file so it survives restart and is visible to a second tab. `submit`
keeps it and bumps nothing; a new `open_review` with `intent`/`map` replaces it. `reset`
clears it. If `diffHash` no longer matches, the panel shows `map from round N, diff has
changed since` and unmapped is recomputed — never silently treated as current.

Size limits: intent 600 chars, 8 chapters, 8 files per chapter, 200 chars per `look_at`.
Strip markdown headers and links from titles; the panel is text, not a renderer.

## MCP

- `open_review` gains `intent` and `map` in its schema, description: "Optional. A change
  map for the reviewer: 3–8 chapters in reading order, each naming the files it covers and
  the one thing to check there. Write what you changed and why, not a diff summary. List
  what you did not change if scope is ambiguous."
- `review_status` returns `brief: { intent: true, chapters: 3, unmapped: 2, round: 2 }`.
- `get_comments` header includes the intent line (one line, plain text) so an agent
  restarting mid-review knows the stated goal.

If no map is provided, the panel does not render and nothing is invented. A map is
optional; a bad auto-generated map is worse than none.

## Edge cases

- A map chapter references a file not in the diff (e.g. "unchanged, listed for context"):
  shown with `unchanged` instead of a link. This is often the most useful chapter.
- All files mapped: no `unmapped` row.
- Whole-file mode: the same model; chapters usually map directories.
- Map older than the current diff: `from round N` badge; unmapped recomputed; chapter
  counts reflect the current files.
- Two agents writing maps: last write wins, with `at` and `round` making it visible.
- A chapter with zero files: render it as a note, counts hidden. Do not drop it: it may
  describe the design decision.

## Acceptance criteria

- No map ⇒ no panel, no layout shift, no empty placeholder.
- Each chapter links to its files and the counts match the payload.
- Directory prefixes map their children; a sibling with a shared prefix does not
  (`src/lib` does not cover `src/library.mjs`).
- An unmapped CI file is called out even when it is the only unmapped file.
- Restart preserves the map; a code change after the map marks it stale but keeps it
  readable.
- `1–9` open a chapter and filter; `Esc` clears the filter, not the map.
- The panel is not shown as verified/trusted anywhere in the markup or copy.

## Out of scope

- Generating the map from the diff. It must be written by the agent that made the change.
- Per-chapter approval, per-chapter diffs, or hiding unmapped files.
- Markdown rendering, images, or links inside chapter text.
- Replacing line comments: the map says where to look, comments say what is wrong.
