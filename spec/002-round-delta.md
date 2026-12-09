# 002 — Round delta: re-review only what changed since you last looked

Solves P2 (re-reviewing everything after every iteration). Related:
[001](001-review-progress.md), [007](007-verification-ledger.md).

## Problem

An agent loop is edit → review → fix → edit. Every round, the page rebuilds the same diff,
including the 37 files the reviewer already read. The reviewer either re-reads them or
starts trusting the agent's "only touched the retry logic" message. Both are bad: one is
the cost we are trying to remove, the other is the trust problem we are trying to solve.

The page knows every file hash at every round. It can answer "what changed since round N"
deterministically, without asking the agent and without reading any summaries.

## Proposal

Snapshot the diff on every `submit`; compare the current payload with the snapshot of the
round the reviewer is catching up from.

```
Round 3 · since round 2: 3 files changed, 1 new, 4 comments resolved, 0 new comments
[show only changes since round 2]  [show all]
```

The toggle filters the file list (not the diff contents): files whose hash is unchanged
since the snapshot collapse to a one-line row, and the content is not rendered. The
reviewer's viewed marks on untouched files stay valid, because the content is identical.

## Snapshot

On `submit`, after incrementing the round:

```js
snapshots.push({
  n, at,
  files: { 'src/a.mjs': 'a1b2c3d4e5f6', ... },   // path -> fileHash, changed files only
  comments: { 'c1': 'resolved', 'c2': 'open' },
  diffHash,
})
```

- Keep the last 10 snapshots; drop older ones.
- The snapshot is written under the same lock as the round increment, so a snapshot never
  describes a different diff than the round it belongs to.
- `reset` and any `base`/`paths` change clear snapshots: hashes from another diff are
  meaningless.
- A missing or corrupt snapshot degrades to "no delta available", never to an error.

## Derived data

For each file, computed on payload build:

- `changedSince`: the highest snapshot round whose hash differs from the current hash, or
  `null` when unchanged since the oldest kept snapshot.
- `newSince`: `true` when the file is absent from a snapshot but present now.
- `removedSince`: present in the snapshot, absent now.

Payload:

```js
snapshots: [
  { n, at, diffHash, files: 12, resolved: 4 }
],
delta: {
  fromRound: 2,                 // the round the reviewer is comparing to
  filesChanged: 3, filesNew: 1, filesRemoved: 0,
  commentsResolved: 4, commentsNew: 0
}
```

`fromRound` defaults to the previous submitted round (`round - 1`). The header control can
select any kept round.

Comment records gain `resolvedRound` (set by `resolve_comments` / comment update), so
"resolved in round 3" is a fact, not a guess. Old comments without it display no badge.

## UI

- Header toggle after the first submitted round: `since r2` / `all`, default `since r2`.
  A first review (round 1, nothing submitted) never shows the toggle.
- Explained banner on the first payload with a delta:
  `Round 3: 3 files changed, 1 new, 4 comments resolved.`
  Dismissible, one line, no modal.
- Unchanged files render as a single row: `src/a.mjs · unchanged since round 2` with an
  "open anyway" button. Not hidden without a trace — that would make the delta feel like
  the file disappeared.
- Comment threads show `resolved in r3`; the sidebar filter gains `resolved this round`.
- A file that is new or changed since the snapshot sorts first in the queue (001).
- If the verification ledger (007) is stale, the delta banner adds `verification stale`
  — the two facts belong together: "something changed" and "the evidence is old".

## MCP

`review_status`:

```js
round: 3,
previous: { filesChanged: 3, filesNew: 1, commentsResolved: 4, commentsNew: 0 },
sinceRound: 2
```

`get_comments` gains a header line:

```
Round 3. Since round 2: 3 files changed, 4 comments resolved, 0 new.
```

No per-file list in markdown; the agent can call `review_status` for that.

An agent that wants a specific round's delta passes `since_round` to `review_status`
(optional, clamped to kept snapshots).

## Edge cases

- A file changed and reverted to the snapshot hash: considered unchanged. Correct by
  definition: the reviewer already read these bytes.
- Untracked files: hashes are over the same text the diff shows, so they compare like any
  other file.
- Renames: old path removed, new path new. Two rows in the delta; the reviewer sees the
  movement, which is the honest answer.
- Only comments changed, no code: delta shows `0 files changed, 4 comments resolved`.
- Two agents submitting concurrently: the lock serializes rounds; each snapshot is
  internally consistent even if two rounds land close together.
- Reviewer edits code mid-round: hash changes, so it shows as changed. The page cannot
  attribute edits and must not guess.

## Acceptance criteria

- Submit round 1, edit two files, submit round 2: the toggle appears, both files are
  changed, the untouched ones are collapsed rows.
- A resolved comment shows `resolved in r2`; resolving in r1 and never touching it again
  shows no badge in later rounds.
- `delta.commentsNew` counts only comments created after the snapshot round.
- Changing `base` or `paths` clears `snapshots` and the toggle disappears.
- Old state files without `snapshots` load and show no delta control.
- A `since_round` beyond the kept snapshots clamps to the oldest and says so in
  `review_status`.
- A self-check covers: snapshot → edit → delta → revert → unchanged.

## Out of scope

- Line-level or hunk-level delta ("diff of the diff"). v1 answers which files changed; that
  is the expensive part. Stretch: store per-hunk hashes and render only changed hunks —
  add it only if file-level proves insufficient.
- Commit-level attribution inside the working tree.
- Replaying the reviewer's scroll position while the diff changes under them.
