# 003 — Focus mode: one file, a queue, and a way out

Solves P1 (volume), part of P3 (complexity), P7 (tests first), P5 (coverage without
reading everything). Related: [001](001-review-progress.md), [008](008-risk-hotspots.md).

## Problem

The diff view is a 40-file scroll. The reviewer's actual task is sequential: finish one
file, decide, move on. A continuous scroll makes the queue invisible, encourages skimming
the easy files and silently skipping the risky ones, and loses the position after every
re-render (which happens on each agent edit).

Focus mode is the smallest layout change that makes review a queue instead of a feed. It
adds no analysis; it orders the same files that already exist.

## Proposal

A toggle in the header (`focus`, key `z`) replaces the multi-file scroll with:

- one file rendered at a time, full width;
- a queue strip of file dots at the top (state, risk count, current);
- footer with `prev / next`, `mark viewed & next`, `n of m`;
- the same file header, comments, hotspots and forms as the normal view.

```
● ● ● ○ ○ ○   src/review.mjs   4 of 12 · 2 risks · 3 comments
```

## Queue order

Deterministic, cheap, and explainable — no model calls:

1. Files with unchecked `blocker` hotspots (008), fewest first.
2. Changed test files (P7: tests are read before the code they guard).
3. Files with open comments from the previous round (the conversation is still live).
4. Files with `security-surface` / `ci-config` warnings.
5. Remaining unseen files, smallest diff first (finish something quickly).
6. Already viewed files, last, so `next` never jumps backwards without asking.

Files collapsed by the noise rules (004) are one queue item ("machine files"), not N.

The order is shown, not argued: the queue strip lets the user click any file. It is a
default, not a gate.

## Interaction

New keys, chosen to avoid the existing `n/p` (jump change), `f` (next unviewed), `v`
(toggle viewed) and `/` (filter):

| Key | Action |
| --- | --- |
| `z` | toggle focus mode |
| `[` / `]` | previous / next file in queue |
| `m` | mark viewed and go to next |
| `j` / `k` | next / previous hunk in the current file |
| `h` | next hotspot in the current file (008) |
| `x` / `d` | check / dismiss the current hotspot |
| `?` | show the key list |
| `Esc` | leave focus mode |

`[` / `]` and `m` are the queue controls from spec 001; focus mode only adds the keys
above. Do not invent a second set.

- Inputs and textareas keep priority; no shortcut fires while typing (existing guard).
- `m` on the last file stops and says `end of queue` in the footer; no wrap, no modal.
- The current file is written to `lastFile` (001) on every file change, so reload resumes
  in focus mode at the same place.
- `?file=` deep links open focus mode if the query has `focus=1`; otherwise they just
  scroll, as today.

## Rendering

- Reuse `fileHTML` and the existing thread/form markup. Focus mode changes which files are
  rendered and the chrome around them, not the diff rendering.
- Full-file mode (`mode: 'files'`) works the same; the queue is the reviewed path list.
- On a live update (SSE/poll), re-render only if the current file changed; if its hash
  changed, show the existing "changed, marked unviewed" notice instead of re-rendering
  under a scroll position.
- One file at a time keeps the DOM small, which also fixes the current cost of rendering
  40 files on every poll.

## Mobile / narrow windows

Focus mode is the only sane layout under ~900 px. Auto-enable it below that width unless
the user explicitly turned it off; the toggle still works. The queue strip wraps into a
scrollable row; no horizontal page scroll.

## Edge cases

- File removed while focused: advance to the nearest file in the queue and show one line
  `the file was deleted`.
- Base/paths change: rebuild the queue from the new payload; current file stays if present.
- Empty diff: focus mode shows the same empty state as the normal view.
- 200 files: the queue strip is a scrollable row, not 200 dots; show `1–12 of 200` with a
  compact list on click.
- Comment box open: `[`/`]`/`m` do nothing (typing must not navigate away).

## Acceptance criteria

- Focus mode renders exactly one file plus the queue strip; the DOM does not contain the
  other file bodies.
- Queue order on a fixture with a blocker in one file, a changed test, an open comment and
  the rest matches the six rules.
- `m` advances and persists `lastFile`; reload opens the same file in focus mode.
- `Esc` restores the previous scroll position of the normal view.
- No shortcut fires while a textarea or input has focus.
- Narrow window auto-enables focus mode; the preference sticks after toggling off.
- Live update of the current file shows the notice instead of re-rendering.

## Out of scope

- Side-by-side diff, per-hunk focus, or a "review order" the agent can override.
- Hiding files from the queue: the point is an explicit order, not a filter.
- Touch gestures.
