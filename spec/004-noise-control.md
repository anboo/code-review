# 004 — Noise control: collapse what is mechanical, flag what is unrelated

Solves P6 (scope creep and mechanical noise), part of P1 (volume). Related:
[001](001-review-progress.md), [008](008-risk-hotspots.md), [006](006-agent-brief.md).

## Problem

A 1,200-line diff that is 900 lines of lockfile, 80 lines of re-indentation and 40 lines of
renames leaves 180 lines of real change — but the reviewer pays for all 1,200 and cannot
see which is which. The page already parses enough to know: status, path, hunks and
hashes. It just shows everything flat.

The research point (P6) is that noise is not a style complaint: it hides the actual change
and consumes attention linearly. Collapsing it is the cheapest attention win available.

## Proposal

Classify files and hunks server-side; collapse by default; make every fold reversible and
counted.

### File classes

| Class | Detection | Default |
| --- | --- | --- |
| `machine` | lockfiles (`package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`, `poetry.lock`, `uv.lock`, `Cargo.lock`, `Gemfile.lock`, `composer.lock`, `go.sum`), `dist/`, `build/`, `vendor/`, `node_modules/`, `*.min.js`, `*.min.css`, `*.map`, snapshot files (`__snapshots__/`, `*.snap`) | collapsed into one group |
| `generated` | path in `.gitattributes` with `linguist-generated` or `linguist-vendored`; `@generated` / `DO NOT EDIT` in the first 5 lines of an added file | collapsed with the group, chip `generated` |
| `binary` | existing `binary` flag | one row, no render |
| `rename` | `status === 'renamed'` and no content hunks | one row `old → new`, counts as viewed on click |
| `whitespace` | every changed line pair differs only in whitespace (see below) | hunks collapsed inline, file collapses under `hide whitespace-only` |

`machine` and `generated` are excluded from the progress denominator (001) but never
hidden silently: the group row says `Machine files: 14 files, +2,304 −1,988 (not
reviewed)`, and a dependency change inside them is surfaced as a blocker by 008. So
collapsing cannot swallow the one lockfile line that matters. `binary` rows are excluded
from the denominator too; they carry no reviewable content.

### Whitespace-only hunks

For each hunk with at least one `+` and one `-` line:

1. Normalize each line: trim trailing whitespace, collapse runs of spaces and tabs, drop
   `\r`.
2. Compare the multiset of normalized removed lines with the multiset of normalized added
   lines.

Equal ⇒ `wsOnly: true`. A reordered block of identical lines is also whitespace-only; that
is acceptable for a *hint* and the fold is reversible. Mixed hunks stay visible: "5
whitespace-only lines hidden" only when the whole hunk qualifies.

This is deliberately not `git diff -w`: recomputing the diff server-side would change line
numbers and break comment anchors. Classification only annotates the existing hunks.

## Payload

Files gain:

```js
class: 'source' | 'machine' | 'generated' | 'binary' | 'rename',
wsOnly: true,             // whole file is whitespace-only
generatedBy: 'linguist'   // or 'header'; absent otherwise
```

Hunks gain `wsOnly: true`.

No state change: classification is computed, not stored. Only the two UI toggles persist,
in `localStorage` (`hideMachine`, `hideWhitespace`), not in the shared state file — they
are one browser's preference, not review data.

## UI

- Sidebar group at the bottom: `Machine files (14)` with total `+/-`; expanding lists the
  rows. One "mark group viewed" button; it writes the hash for each contained file so the
  marks stay content-bound.
- A `hide whitespace-only` chip next to the file list when at least one file is affected,
  with the count (`3 files, 41 lines`).
- Inside a file: a collapsed hunk strip `5 lines changed, whitespace only` with `show`.
  Expanded hunks render normally, so comments still work on them.
- An `unrelated` badge is **not** decided here; 006 marks files absent from the change map.
  This spec only supplies the mechanical classes.
- The group is keyboard reachable and screen-reader labelled (`Machine files, collapsed,
  14 files`).

## MCP

`review_status` gains:

```js
files: { source: 12, machine: 14, generated: 2, binary: 1, whitespaceOnly: 3 }
```

`open_review` returns one extra line in its summary: `14 machine files collapsed,
3 whitespace-only files`. No new tool.

`get_comments` is unaffected: comments can still exist inside a machine file; if they do,
the collapsed group shows `1 comment` and stays open until the comment is resolved. Hiding
a file with an open comment would be a bug.

## Edge cases

- A lockfile added by hand for a real reason: still `machine`, still collapsed, still
  counted by 008 as a dependency change.
- A `.min.js` that is the actual source (rare): the toggle shows it; the class never
  blocks comment creation.
- `linguist-generated` attributes per pattern (`*.json linguist-generated`): read
  `.gitattributes` once per payload, cap at 200 patterns.
- An added file whose first 5 lines contain `DO NOT EDIT`: `generatedBy: 'header'`; a
  false positive is one click away.
- Rename with edits: class `rename` only when `additions + deletions === 0`; otherwise a
  normal file with an `old → new` chip.
- File renamed into a machine path: machine wins.
- Whole-file mode: same classes; there is no "changed lines" filter, so `large-add` (008)
  and the file class are the only signals.
- Base change: classification is recomputed; nothing stored goes stale.

## Acceptance criteria

- A fixture with a lockfile, a `dist/bundle.js`, a re-indented file and a rename shows one
  machine group row, one `generated` chip, one whitespace fold and one `old → new` row.
- Machine files do not change `progress.files.total`; the group still shows `+/-`.
- A dependency added to `package.json` produces a blocker (008) even though the lockfile is
  collapsed.
- A comment on a line inside a machine file keeps the group open and visible.
- The whitespace detector does not fire on a hunk where one line's content changed.
- Toggles persist across reload and do not write to the shared state file.
- `.gitattributes` with `*.snap linguist-generated` marks matching files without touching
  others.

## Out of scope

- Rewriting the diff (`-w`) or renumbering lines.
- Sorting files by "importance" beyond the classes above.
- Detecting formatting-only changes across different formatters (Prettier vs gofmt).
  Whitespace normalization is intentionally naive.
