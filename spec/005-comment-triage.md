# 005 — Comment triage: severity, density, and a way to silence a class

Solves P12 (AI review output is itself a cognitive load), part of P1 and P4. Related:
[008](008-risk-hotspots.md).

## Problem

The page supports agent-posted findings (`add_comments`) and expects subagents to use it.
Left unbounded, that turns one review into two piles: the code and a wall of prose. An
interview study of 20 engineers found cognitive load is sometimes *higher* with
LLM-generated review feedback because of its excessive detail, and that adoption is
limited by trust and missing context. A blocker and a typo currently look identical.

Severity is also what makes progress honest: "3 open comments" means nothing if two are
nits and one says the auth check was removed.

## Proposal

Add a small, fixed field to every comment: `severity`. Filter, sort and count by it. Cap
density so a subagent cannot flood the page. Do not add threading, labels, or reaction
pickers.

```js
severity: 'blocker' | 'issue' | 'nit' | 'question'
```

- `blocker` — should not merge until resolved (wrong behavior, weakened test, security,
  data loss).
- `issue` — a real problem, fixable in this round. Default for old and human comments.
- `nit` — style, naming, wording. Sorted last, hideable.
- `question` — the reviewer does not understand something; needs an answer, not
  necessarily a code change.

## Data

- `comment.severity`, default `'issue'` on load for records without it (old state files).
- `comment.resolvedRound` (also used by 002) for "resolved in rN".
- Human comments get severity from the form: a small segmented control with `issue` as the
  default; one extra click at most, no required selection.
- Agent comments: `add_comments` accepts `severity` per finding; default `'issue'` if
  omitted. The tool description says to use `nit` for preferences and `question` when it
  genuinely does not know.

## Agent density limits

Applied in `/api/comment` when `author === 'agent'`:

- At most 1 finding per `path:line` per call; duplicates in the same call are dropped with
  a count in the response (`dropped: 3`).
- Identical normalized body (lowercase, whitespace collapsed) already open on the same
  path within ±2 lines is dropped as a duplicate.
- Hard cap: 50 findings per call, 150 open agent comments per repository. Above that,
  `add_comments` returns 400 with `too many findings; fix the reported issues first`. Cap
  violations are a signal in themselves, not a bug to work around.
- A subagent must not post the same finding under a different path prefix (e.g. absolute
  vs relative): paths are normalized as today.

Human comments are never capped or deduplicated.

## UI

- Thread header chip: colored by severity (`blocker` red, `issue` amber, `nit` grey,
  `question` blue), with the author (`agent`/`you`).
- Filter row gains severity toggles plus `hide nits` / `hide questions`, persisted for the
  session; the sidebar comment count shows `3 (1 blocker)`.
- Sorting within a file: blockers, issues, questions, nits; within a severity, by line.
- `get_comments` (agent side) sorts the same way and prints counts in the header:
  `Open comments: 6 (1 blocker, 4 issue, 1 nit) in 3 file(s).`
- No bulk "resolve all nits": the page cannot know that the agent's nit is acceptable.
  Instead `next blocker` (and `B`) jumps between blockers.
- A resolved thread keeps its severity chip and gains `resolved in rN`; hidden by default
  as today.

## Edge cases

- A human comment with no severity (created before this change) is `issue`.
- Changing a comment's severity is allowed only for its author; the server ignores a
  severity update from a different author. Author is inferred as today (`agent` when
  body.author === 'agent'`, otherwise `user`); this is a local page, not an auth system.
- A blocker resolved by the agent without a code change still shows `resolved`; the
  reviewer can reopen it.
- Nits hidden by the filter still count in `progress.comments.open`? No: progress counts
  only `blocker` and `issue`. Nits are listed but do not move the number, otherwise the
  number teaches people to stop writing nits.
- Severity on a hotspot is separate (008); a hotspot is a prompt, not a comment.

## Acceptance criteria

- Old comments without `severity` render as `issue`; no state migration needed.
- Filter hides nits/questions without affecting counts of blockers/issues.
- `add_comments` with a duplicate in the same call reports `dropped` and posts one.
- The 151st open agent comment is rejected with a clear 400 while human comments still
  post.
- `get_comments` header and ordering match the page for the same fixture.
- `B` cycles blockers only, in line order, and wraps once.

## Out of scope

- Threads/replies, reactions, assignments, mention notifications.
- Custom labels or per-repository severity vocabularies.
- Any automatic severity assignment by an LLM. Agent-provided severity is a claim; the
  reviewer sees who made it.
