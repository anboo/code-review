# 007 — Verification ledger: "what was actually run, and against which diff"

Solves P11 (overclaimed verification) and part of P4 (does anyone understand this).
Related: 001 (progress), 002 (round delta).

## Problem

The page currently shows the diff and nothing about evidence. An agent can say "tests
pass" in chat; the human cannot tell whether that was before the last edit, on the same
branch, or against a different working tree. The cheapest way to find out is to redo the
work, which is exactly the verification load we are trying to cut.

The page cannot run commands itself (it is a browser page; running arbitrary commands from
a web page would be a security hole). So the goal is narrower and still useful: make the
claim **structured, timestamped and tied to a diff hash**, and show when it has gone stale.

## Proposal

A small bar under the header, plus a panel:

```
Verified 12:04 · diff 3a1f9c · 3 commands · 2 areas not verified     [stale: code changed]
```

Clicking expands:

```
Ran
  node test/audit.test.mjs                        exit 0
  node test/install.test.mjs                      exit 0
  git diff --check                                exit 0
Not verified
  the 401 path from the payments API (no key in this env)
  UI in a real browser
```

When any file hash differs from the snapshot taken at report time, the bar turns into
`verification is stale` without the agent doing anything. That single computed bit is the
part that cannot be faked by a summary.

## State

```js
verification = {
  at: '2026-12-09T12:04:11.000Z',
  round: 2,
  diffHash: '3a1f9c2d4b1e',
  files: { 'src/a.mjs': 'a1b2c3d4e5f6', ... },   // only changed files, hashes from the payload
  commands: [{ cmd: 'node test/audit.test.mjs', exit: 0, note: '4 cases' }],
  notVerified: ['the 401 path ...', 'UI in a real browser'],
  author: 'agent',
}
```

- `stale` is never stored. It is `some(file hash differs) || diffHash !== current` computed
  in `reviewPayload`, the same way `viewed` is compared today.
- Defaults in `emptyState` keep old state files loading: `verification: null`.
- A `reset` clears it; `submit` (round++) keeps it but the round number preserves which
  claim belonged to which round.

## MCP

New tool `report_verification`:

```json
{
  "repo": "...",
  "commands": [
    { "cmd": "node test/audit.test.mjs", "exit": 0, "note": "4 cases" }
  ],
  "not_verified": ["the 401 path from the payments API", "UI in a real browser"]
}
```

Rules the description must state:

- Report only commands actually run in this working tree, in this round.
- `exit` is the real exit code; `note` is a short human summary, not pasted output.
- List what you did **not** verify. An empty list is allowed but not encouraged.
- Reporting does not mean "done": the human still reviews.

`review_status` gains:

```js
verification: { at, stale, round, commands: 3, notVerified: ['...'] }
```

so an agent polling for progress learns that its own evidence went stale after its last
edit.

`get_comments` adds one line to the header: `Verification: stale (reported in round 2,
2 commands, 2 areas not verified)`. Not the whole body: the reviewer reads it on the page.

## HTTP

`POST /api/verification` with the same body. The server fills `at`, `round`, `diffHash`
and `files` from `reviewPayload` at that moment; nothing the client sends is trusted for
those fields.

Limits: 20 commands, `cmd` 200 chars, `note` 300 chars, 20 `notVerified` entries of 300
chars. Strip ANSI escapes and newlines from all three.

## UI

- Header bar state machine: `none` (nothing reported) → `fresh` → `stale`.
- `none` is shown honestly: `no verification reported`, muted, not an error.
- Stale is a warning color, not a blocker: it is information, not a gate.
- Panel is collapsed by default; `v` toggles it. Keyboard reachable.
- A "copy ask" button puts a prompt on the clipboard:
  `Re-run the checks you listed and call report_verification with the results and what you did not verify.`
  The page never launches processes.
- Whole-file mode (`mode: 'files'`) uses the same `files` snapshot.

## Edge cases

- A command on a file that no longer exists: normal staleness via `files`.
- Agent reports, then makes a whitespace-only edit: hash changes, so it is stale. Correct:
  the run was against different bytes.
- Agent reports twice in one round: last write wins, `at` updates.
- Two agents on one repo: the ledger is per repository like the rest of the state; the
  `round` field shows which claim is newest.
- The reviewer edits a file: stale as well; the page cannot distinguish authors, and
  should not pretend to.

## Acceptance criteria

- With no verification, `/api/review` returns `verification: null` and the bar says so.
- After `report_verification`, `commands` and `notVerified` appear on the page within one
  poll (2.5 s) without reload.
- Any edit to any changed file makes `verification.stale === true` on the next poll.
- `review_status` reports the same `stale` flag the page shows.
- Reporting with zero commands renders `0 commands` rather than hiding the panel.
- Old state files without the field load and render `no verification reported`.
- A tiny check in `test/` covers: report → fresh → edit file → stale → re-report → fresh.

## Out of scope

- Executing commands or capturing their output. Declared summaries only.
- Parsing test output or counting tests.
- Trusting the ledger as proof. It is a claim with a timestamp and a hash, which is more
  than a chat message and less than a run by the reviewer.
- Provenance of human edits inside the working tree.
