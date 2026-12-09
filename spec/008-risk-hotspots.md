# 008 — Risk hotspots: a deterministic attention router

Solves P3 (plausible-but-wrong), P5 (rubber-stamping), P7 (test subversion), P8
(swallowed errors), P9 (invented dependencies), P10 (duplication), and the triage half of
P1. Related: 001 (progress), 003 (focus order), 004 (noise), 006 (change map).

## Problem

AI-written diffs fail in places a human reviewer's instincts do not look: an empty catch,
a test made green by weakening an assertion, a new package nobody has heard of, a helper
that already exists. These are cheap to detect with rules and expensive to find by
reading. Meanwhile the reviewer's finite attention is spent uniformly across the diff.

The page should point at the handful of lines where this class of defect lives, and let
the reviewer record "looked at it, it's fine" in one key. It must not pretend to review
for them.

## Proposal

A deterministic scan of the diff (and of changed whole files) produces **hotspots**:
`{ path, side, line, endLine, kind, level, text }`. Hotspots appear in the gutter, in the
sidebar ("Risks: 2 blockers, 5 warnings"), and in the focus-mode order. The reviewer can
check (`x`) or dismiss (`d`) each one. Unchecked blockers are listed when submitting a
round.

Three levels, deliberately few:

- `blocker`: test weakened/deleted, swallowed error with a silent default, secret-like
  literal, new dependency. Things that remove evidence or change trust.
- `warn`: broad catch, suppression comment, security-surface edit, CI/infra change, large
  added file, duplicated/new symbol with the same name as an existing one.
- `hint`: debug leftovers, new `TODO/FIXME`, unused new helper, missing test for a changed
  exported function.

Levels are about **what the reviewer should decide**, not about correctness. A hotspot is
a question, never a verdict, and never a merge gate.

## Rules (v1)

Regexes run on added lines (`t === '+'`) of a hunk; file-level rules run once per file.
All patterns are case-sensitive unless noted. Patterns are illustrative, keep them
readable, no parser dependencies.

| Kind | Level | Detect | Reviewer decides |
| --- | --- | --- | --- |
| `swallowed-error` | blocker | catch/except whose body is empty, or the first added line inside it is `return [] / null / '' / false / 0` | Is the caller supposed to see this failure? |
| `broad-catch` | warn | `catch (e)`, `except Exception`, `recover()` with no re-raise | Is the breadth intentional here? |
| `test-weakened` | blocker | in a test file: added `.skip(`, `.only(`, `xit(`, `xdescribe(`, `test.todo`, `pytest.mark.skip`, `pytest.skip`, `@Ignore`, `t.Skip`, `fdescribe(` | Requirement changed, or just made green? |
| `test-deleted` | blocker | whole file deleted and path matches a test glob | Was this test load-bearing? |
| `assertions-lost` | blocker | test file where removed assertion lines (`assert`, `expect`, `should`, `require.`) outnumber added ones | Which assertion disappeared and why? |
| `new-dependency` | blocker | manifest/lock path (`package.json`, `package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`, `requirements*.txt`, `pyproject.toml`, `poetry.lock`, `uv.lock`, `go.mod`, `go.sum`, `Cargo.toml`, `Cargo.lock`, `Gemfile`, `Gemfile.lock`, `composer.json`) with added dependency-ish lines | Does this name exist, at this version, and is it needed? |
| `secret-literal` | blocker | added `sk-`, `AKIA[0-9A-Z]{16}`, `-----BEGIN .*PRIVATE KEY`, `password\s*[:=]\s*['"]`, `Bearer [A-Za-z0-9._-]{20,}` | Real secret, fixture, or placeholder? |
| `security-surface` | warn | added `verify\s*=\s*False`, `rejectUnauthorized:\s*false`, `Access-Control-Allow-Origin.*\*`, `auth`/`permission`/`role`/`token` in an added line of a non-test file, `innerHTML\s*=` | Is the check still on the right side of the boundary? |
| `suppression` | warn | added `@ts-ignore`, `@ts-expect-error`, `eslint-disable`, `# noqa`, `# type: ignore`, `nolint` | Why is the checker wrong here? |
| `ci-config` | warn | any change under `.github/workflows/`, `.gitlab-ci.yml`, `Jenkinsfile`, `Dockerfile*`, `Makefile`, root `*.yml`/`*.toml` | Did a pipeline get slower or looser to make tests pass? |
| `debug-leftover` | hint | added `console.log`, `debugger`, `print(`, `fmt.Print`, `binding.pry`, `dd(` | Remove or intentional? |
| `todo-added` | hint | added `TODO`, `FIXME`, `XXX`, `HACK` | Does the comment describe work, or hide fake-done? |
| `large-add` | warn | whole file added with `additions > 300` | Should this be split or generated? |
| `duplicate-symbol` | warn | newly added top-level `function`/`const`/`class`/`def` name that `git grep -l -w` finds in another tracked file | Is this a reimplementation of an existing helper? |
| `unused-new-symbol` | hint | newly added top-level name that `git grep -w` finds only in the defining file | Dead code, or exported API? |

A **test file** for the rules and for the queue order in 003 is a path matching
`*.test.*`, `*.spec.*`, `test/`, `tests/`, `__tests__/`, `src/test/`, `*_test.go`,
`test_*.py`, `conftest.py`. Compute it once per payload; do not use the repository's own
`spec/` directory.

Two things make this usable rather than noisy:

- **Deduplicate** by `(kind, path, line)`. One chip per issue per line.
- **Cap** at 200 hotspots per diff; beyond that show `first 200 of N`.

`duplicate-symbol` and `unused-new-symbol` use `git grep` through the existing `tryGit`
helper, max 20 new names per payload, results cached by `diffHash`. They are hints, never
blockers: the page cannot know intent.

## State

No new collection of detected hotspots is stored — they are rebuilt from the diff. Only
the human's decisions persist:

```js
hotspots = {
  "test-weakened|src/x.test.mjs|k9m2": { state: "checked" },   // key: kind|path|hash(lineText)
  "swallowed-error|src/api.mjs|a1b2": { state: "dismissed", note: "default is intentional" },
}
```

- Key includes a hash of the anchored line text, like comment anchors, so decisions survive
  unrelated line drift and disappear when the code changes.
- Unknown keys are dropped on load: a fixed hotspot does not linger.
- `reset` clears it; `submit` keeps it (the same evidence is still checked).

## Progress integration

Add to the `progress` object from spec 001:

```js
hotspots = { blocker: 4, warn: 9, hint: 3, checked: 5, dismissed: 2, uncheckedBlockers: 2 }
```

A file is `settled` only when viewed **and** it has no unchecked blockers, so 100% never
means "read every line", it means "looked at the ones that matter". Warnings and hints do
not affect the number; they remain visible.

## Submit gate

`submit` (end of round) shows a confirm dialog listing unchecked blockers:

```
2 risks not looked at
  src/api.mjs:88  swallowed-error  — returns null on failure
  src/x.test.mjs  test-weakened    — a skip was added
[go back]  [submit anyway]
```

`submit anyway` records them in the round report (spec 001) as `acknowledged`, so the
agent sees explicitly what the human chose to accept. No hard block: this is the user's
local page, and a blocked submit would just teach people to dismiss blindly.

## MCP

`review_status` gains a compact list, unchecked blockers first:

```js
hotspots: {
  blocker: 4, warn: 9, hint: 3,
  unchecked: [{ kind, path, line, text }, ...]   // capped at 20
}
```

Tool description: "These are deterministic review prompts about your own diff. Fix them
or explain them; do not ask the reviewer to dismiss them." The agent should use this
before asking the human to look again, which is the same loop as `get_comments`.

`get_comments` includes only a one-line count (`Risks: 2 unchecked blockers`), to avoid
turning comment markdown into another wall of text (P12).

## UI

- Gutter chip at the anchored line; click opens a one-line popover with the rule text and
  two buttons: `checked` / `dismiss`.
- Sidebar section "Risks", grouped by file, click to jump; counts by level.
- Focus mode (003) orders files: tests and `blocker` files first, then warnings, then the
  rest; within a file, jump-to-next-hotspot on `h`.
- After fixing the code the chip disappears on the next poll. No "resolve" bookkeeping.
- Whole-file mode has no added-line set, so v1 runs only **file-level** rules there:
  `large-add`, `new-dependency`, `secret-literal` (grep the file content), `ci-config`.
  Line rules are diff-mode only; scanning 3,000 legacy lines for `catch` would flood the
  panel with things the reviewer is not being asked to re-review.

## Edge cases

- A generated file (from 004) with hotspots: collapsed, counted in the group summary, not
  in the sidebar.
- A binary file: skipped.
- A renamed file: rule `test-deleted` must not fire when `status === 'renamed'`.
- A lockfile: `new-dependency` fires once per file, not once per changed line.
- Regex false positive on a comment line: allowed; `dismiss` is one key. The detector must
  never claim certainty in its text.
- Minified or vendored files: skip by path pattern (`vendor/`, `dist/`, `*.min.js`).

## Acceptance criteria

- A fixture diff with an empty catch, a `it.skip`, a new `package.json` entry and a
  removed assertion produces four blockers on the right lines.
- Dismissing a hotspot survives a poll, a server restart and an unrelated edit above it;
  editing the hotspot line itself brings it back.
- The sidebar count equals the number of distinct chips; duplicates are merged.
- `progress.hotspots.uncheckedBlockers` matches the sidebar; a file with one unchecked
  blocker is not counted as settled.
- `review_status` lists blockers before warnings and caps at 20.
- Submitting with unchecked blockers returns the confirm list; `submit anyway` succeeds
  and records `acknowledged` in the round report.
- Rules run in under ~20 ms on a 1,000-line diff and do not re-run when `diffHash` is
  unchanged.
- A self-check in `test/` covers the fixture above plus the "fixed line removes the chip"
  case.

## Out of scope

- Auto-fixing, auto-resolving, or blocking merges.
- LLM judgment of code quality. The whole point is that the detector is explainable and
  the reviewer is the judge.
- Per-language parsing, type checking, or dependency resolution against registries. v1
  flags a new dependency; the human verifies it.
- Cross-repository or historical analysis.
