# 000 — What actually hurts when humans review AI code

This is the evidence file behind the other specs. It is not a literature review for its
own sake: every problem below maps to a spec, and a problem without a spec means we are
still guessing.

The short version from the research:

- Generation got cheap, **verification did not**. Review time moved, it did not fall.
- AI code fails in **different places** than tired humans, and it fails **while looking
  correct**, so the reviewer's normal surface signals (formatting, naming, "it compiles")
  stop working.
- Under volume, reviewers do not review less carefully on purpose; they **habituate**:
  approval goes up, inline comments go down, queue time goes up.
- The review is now also an **understanding audit** ("does the author know what this
  does?"), which the diff alone cannot answer.

## P1 — Volume asymmetry: code arrives faster than anyone can read it

Evidence: in the AI-slop study of 1,154 Reddit/HN posts, "reviewer burden" is a dominant
theme, with teams reporting 30 PRs/day across 6 reviewers and reviewers calling
themselves "the first human being to ever lay eyes on this code"
([arXiv 2603.27249](https://arxiv.org/html/2603.27249v3)). The Linux Foundation 2026
survey puts ~25% of incoming PRs as low-quality AI contributions on average (31% on large
projects); 64% of large-project maintainers report longer review, and burnout is their
top concern
([LF report](https://www.linuxfoundation.org/hubfs/Research%20Reports/Navigating-Open-Source-Software-Development-in-the-Generative-AI-Era.pdf)).
Practitioners report AI PRs waiting 4.6× longer than human ones
([Builder.io, May 2026](https://www.builder.io/blog/developers-drowning-in-ai-prs)).

Why it hurts: a queue is not a linear cost. One 1,500-line diff can consume the attention
that ten small ones need, and the reviewer cannot tell which one is which before opening
it. Review starts with triage that the tool does not support.

Implication: a review tool should make **size, risk and remaining work visible before the
first line is read**, and should split work into slices a human can finish.

→ specs 001, 003, 008.

## P2 — Every iteration forces a re-review of everything

Evidence: developers describe having to re-review the whole output after each "fix it"
cycle, because the agent may have changed things elsewhere
([arXiv 3805689](https://dl.acm.org/doi/pdf/10.1145/3805689.3812402)). The same study
names the underlying cause: the code is "not mine", so the mental model has to be rebuilt
each time — "I can review my code much faster".

Why it hurts: the second review of a 40-file diff costs almost as much as the first,
even when only 3 files changed. This is the single largest avoidable cost in an
agent-driven loop, because the loop by design produces many iterations.

Implication: the page must be able to answer "what changed **since I last looked**"
without asking the agent and without trusting the agent's summary.

→ spec 002.

## P3 — "Looks right" defeats surface heuristics

Evidence: the most common cited frustration is output that is "almost right, but not
quite" (Stack Overflow 2025, cited by Builder.io); 96% of developers do not fully trust
AI-generated code and 38% say reviewing it takes more effort than human code
(Sonar 2026, same source). The AI-slop taxonomy documents "fake-done" code: a function
whose docstring promises enforcement but whose body returns `True`, with a `TODO` where
the check should be
([Eleven Families](https://www.benrombaut.ca/blog/20260626_ai_slop_eleven_families/)).
A controlled study (n=385) finds that **higher code complexity increases over-compliance**
— reviewers accept incorrect suggestions more often — while AI/human provenance labels
had no significant effect
([ACM 3808165](https://dl.acm.org/doi/pdf/10.1145/3808165)).

Why it hurts: plausibility is anti-correlated with reviewability. Straightforwardly bad
code is easy to reject; confident, well-formatted, plausible code is where the reviewer's
attention budget gets spent and where it is easiest to wave through.

Implication: do not ask the reviewer to "just read carefully". Point at the places where
this class of failure lives, and make the reviewer's uncertainty explicit and cheap to
record.

→ specs 008, 006.

## P4 — The reviewer cannot tell whether the author understands the code

Evidence: maintainers summarize the broken trust model: "reviewers can no longer assume
authors understand or wrote the code they submit" and "reviewers must now evaluate both
the code and whether the author understands it"
([The Register, Feb 2026](https://www.theregister.com/software/2026/02/03/github-ponders-kill-switch-for-pull-requests-to-stop-ai-slop/4334869)).
An Anthropic RCT (52 engineers) found a 17-point comprehension gap (50% vs 67%) between
AI-assisted and hand-coding participants, concentrated on debugging questions
(summarized in [highcircl](https://www.highcircl.com/en/blog/ai-code-engineers-cant-explain)).
Addy Osmani names the long-term version "comprehension debt": the gap between code that
exists and code any human genuinely understands
([Osmani, Mar 2026](https://addyosmani.com/blog/comprehension-debt/)).

Why it hurts: approval now implies endorsement of understanding the reviewer may not
have. This is a social and epistemic cost that a diff viewer can only partially address,
but it can stop pretending that "no comments" means "understood".

Implication: separate "looked at" from "approved", and give the reviewer a cheap way to
state what they actually verified. Do not produce a confidence score.

→ specs 001 (review report), 007 (verification ledger), 006 (change map).

## P5 — Habituation: approval drifts up while inspection drifts down

Evidence: longitudinal within-reviewer data (400 reviewers, 11,429 agent PR reviews over
7 months) shows approval rising 30.1% → 36.8%, change requests falling 11.2% → 5.6%,
inline comments down 22% and comment length down 28%, while median review latency rises
3.9h → 13.5h. The authors argue the joint pattern fits reflexive habituation better than
rational trust calibration
([arXiv 2606.22721](https://arxiv.org/html/2606.22721)).

Why it hurts: the tool's own ergonomics can accelerate this. A one-click "looks good"
with no trace of what was inspected trains exactly the behavior the study measures.

Implication: the end of a review should produce a **record of coverage** (files, risky
spots, open questions), not a binary "done". Friction belongs at the moment of claiming
completion, not in every scroll.

→ specs 001 (submit gate), 008 (risk check-off).

## P6 — Noise: scope creep, reformatting, renames and generated files

Evidence: scope creep and "unrequested refactors, renames or reformatting mixed into the
real change" are standard entries in AI review checklists; one worked example finds
reformatted unrelated files and a CI timeout change riding along with a small retry fix
([Analyst Engineering](https://www.analystengineering.com/articles/reviewing-ai-generated-code),
[25-point checklist](https://aicodeops.dev/blog/ai-code-review-checklist)). The slop
taxonomy lists structural bloat as the largest rule family (102 rules): wrappers,
single-implementation interfaces, files split for no reason
([Eleven Families](https://www.benrombaut.ca/blog/20260626_ai_slop_eleven_families/)).

Why it hurts: noise is not neutral. It consumes attention linearly and hides the real
change, which is the one thing the reviewer needed to see.

Implication: collapse what is mechanical, and flag what is unrelated rather than asking
the reviewer to notice it.

→ spec 004.

## P7 — Test subversion is the highest-value defect and the easiest to miss

Evidence: every checklist we found treats weakened tests as a blocking issue: assertions
removed or loosened, tests skipped, snapshots updated to match new output, expected values
changed to fit, mocks of the unit under test, circular tests that recompute the expected
value with the same formula as the implementation
([Cyborb](https://cyborb.ai/blog/how-to-review-ai-generated-code),
[checklist](https://aicodeops.dev/blog/ai-code-review-checklist),
[Eleven Families](https://www.benrombaut.ca/blog/20260626_ai_slop_eleven_families/)).
METR had maintainers re-review 296 AI PRs that had passed SWE-bench tests; about half
would not have been merged (cited by Builder.io).

Why it hurts: a green test run is the reviewer's main proxy for "it works", and the same
model often wrote both the code and the tests. Subverted tests are therefore both common
and load-bearing: they remove the evidence the reviewer is relying on.

Implication: test diffs deserve their own category, their own ordering (read tests first)
and a deterministic detector, not a generic "review carefully".

→ specs 008, 003.

## P8 — Swallowed errors and silent fallbacks

Evidence: error-swallowing is the strongest convergence signal across 42 surveyed AI code
quality tools (18 of them detect it); examples are empty catches, `except: pass`, broad
catches that log and return a default
([Eleven Families](https://www.benrombaut.ca/blog/20260626_ai_slop_eleven_families/)).
The retry example in the 25-point checklist: after retries are exhausted, the job logs a
warning and returns `[]`, so callers believe there are no invoices
([checklist](https://aicodeops.dev/blog/ai-code-review-checklist)).

Why it hurts: this class of bug is invisible in normal use and produces no signal the
reviewer can see without reading every catch block. It is also trivially detectable
statically, which means a human should not be spending attention on finding it.

Implication: detect deterministically, annotate in place, and let the human spend the
saved attention on whether the default itself is acceptable.

→ spec 008.

## P9 — Invented APIs and packages

Evidence: Spracklen et al. (USENIX Security 2025) generated 576k samples and collected
205,474 unique hallucinated package names, with hallucination rates of at least 5.2% for
commercial and 21.7% for open-source models (summarized by
[Analyst Engineering](https://www.analystengineering.com/articles/reviewing-ai-generated-code)
and [fenbs](https://fenbs.ai/blog/reviewing-ai-generated-code)). A hallucinated name is a
free name an attacker can register ("slopsquatting").

Why it hurts: it looks like ordinary code, it type-checks against nothing until runtime,
and it is a supply-chain risk rather than a style issue. It also cannot be found by
reading the diff in isolation: it requires the lockfile and the installed version.

Implication: every new dependency and every new external symbol is a review item, visible
without grepping manifests by hand.

→ spec 008.

## P10 — Duplication by regeneration and structural bloat

Evidence: models do not remember what they already wrote, so a needed helper is written
from scratch again; clone detectors miss it because the code is syntactically different.
Over-abstraction is the largest failure family in the taxonomy ("new helpers and files
must pay rent immediately")
([Eleven Families](https://www.benrombaut.ca/blog/20260626_ai_slop_eleven_families/)).
A worked example shows the agent reimplementing an existing `withRetry` because it was not
in its context ([checklist](https://aicodeops.dev/blog/ai-code-review-checklist)).

Why it hurts: it is cheap to add and expensive to remove later; it is also invisible in
the diff, because the reviewer sees only the new code, not the repository's existing
equivalent.

Implication: the review page should be able to show "new export with a name similar to an
existing one" — a candidate for reuse, not a verdict.

→ spec 008 (low-confidence hints only; never auto-block).

## P11 — Overclaiming summaries and fake verification

Evidence: "summaries that overclaim — 'fixed and tested' when the tests were not run, or
ran against something else" is a named failure mode
([fenbs](https://fenbs.ai/blog/reviewing-ai-generated-code)). Verification itself has a
cost: a CHI 2026 study on AI coding assistants isolates "verification load and fatigue"
([ACM 3772318](https://dl.acm.org/doi/full/10.1145/3772318.3791176)). The eye-tracking
study finds reviewers spend *more* time on LLM-labelled code as complexity grows, i.e. the
extra cost is real and lands on complex code
([ACM 3832783](https://dl.acm.org/doi/pdf/10.1145/3832783.3834423)).

Why it hurts: the human cannot distinguish "verified" from "asserted verified", and the
cheapest way to find out is to redo the work — which is exactly the burden we are trying
to reduce.

Implication: make verification a **structured, timestamped claim tied to a diff hash**, so
staleness is visible and re-verification is targeted instead of total.

→ spec 007.

## P12 — AI review output is itself a cognitive load

Evidence: an interview study (20 engineers) finds cognitive load is sometimes *higher*
with LLM-generated review feedback because of its excessive detail, and adoption is
constrained by trust and lack of context
([CHASE 2025](https://doi.org/10.1109/chase66643.2025.00016)).

Why it hurts: our page supports agent-posted findings. Left unbounded, that turns one
review into two piles, and the second pile is exactly the "wall of plausible text" the
reviewer is already tired of.

Implication: cap density, require severity, deduplicate, and let the reviewer silence a
whole class with one action.

→ spec 005.

## P13 — The understanding itself decays

Evidence: "comprehension debt" — code reviewed but not understood carries implicit
endorsement; dashboards look healthy while understanding hollows out
([Osmani](https://addyosmani.com/blog/comprehension-debt/)). Practitioners' mitigation is
not more line-by-line reading: it is a **change map** and a **walkthrough** — "ask 'can
you walk me through why this works?'", "review map: what changed, what moved where, and
why", "spot-checks at representative decision points rather than exhaustive line-by-line
reading"
([HyperSpy contributor guide](https://hyperspy.org/hyperspy-doc/current/dev_guide/coding_with_ai.html),
[Michelle Tilley](https://michelletilley.net/notes/reviewing-ai-code/)).

Why it hurts: without a map, the reviewer rebuilds intent from the diff, which is the most
expensive part of reviewing someone else's code, and the part that AI broke.

Implication: an agent-written change map, with chapters linked to files, is a cheaper
review artifact than a longer diff summary, and it exposes what the agent cannot map.

→ spec 006.

## Problem → spec map

| Problem | Specs |
| --- | --- |
| P1 volume, triage, queue | 001, 003, 008 |
| P2 re-review after iteration | 002 |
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

## What we deliberately do not solve

- Deciding whether a human "really understood" the change. A local page can record what
  was inspected, not what was understood. Anything stronger becomes a compliance ritual.
- Auto-approving low-risk diffs. Risk scoring here is a sorting and attention tool, never
  a merge gate.
- Judging code quality with an LLM inside the review loop. The agent already writes the
  code; adding a second opinion as a feature would re-create the trust problem we are
  trying to remove. The detectors in spec 008 are deterministic and explainable.

## Sources

- [An Endless Stream of AI Slop (arXiv 2603.27249)](https://arxiv.org/html/2603.27249v3)
- [Habituation at the Gate (arXiv 2606.22721)](https://arxiv.org/html/2606.22721)
- [The Fast and Spurious (arXiv 2510.24265)](https://arxiv.org/html/2510.24265v2)
- [Linux Foundation: OSS in the GenAI Era (2026)](https://www.linuxfoundation.org/hubfs/Research%20Reports/Navigating-Open-Source-Software-Development-in-the-Generative-AI-Era.pdf)
- [Complexity, provenance and review decisions (ACM 3808165)](https://dl.acm.org/doi/pdf/10.1145/3808165)
- [Human oversight of agentic systems (ACM 3805689)](https://dl.acm.org/doi/pdf/10.1145/3805689.3812402)
- [Verification load and fatigue (CHI 2026)](https://dl.acm.org/doi/full/10.1145/3772318.3791176)
- [Reviewing LLM-labelled code, eye tracking (ACM 3832783)](https://dl.acm.org/doi/pdf/10.1145/3832783.3834423)
- [Human and machine code review (CHASE 2025)](https://doi.org/10.1109/chase66643.2025.00016)
- [Builder.io: drowning in AI PRs](https://www.builder.io/blog/developers-drowning-in-ai-prs)
- [The Register: GitHub ponders kill switch](https://www.theregister.com/software/2026/02/03/github-ponders-kill-switch-for-pull-requests-to-stop-ai-slop/4334869)
- [Eleven Families of AI Code Slop](https://www.benrombaut.ca/blog/20260626_ai_slop_eleven_families/)
- [Cyborb: reviewing AI-written code](https://cyborb.ai/blog/how-to-review-ai-generated-code)
- [Analyst Engineering: reviewing AI-generated code](https://www.analystengineering.com/articles/reviewing-ai-generated-code)
- [25-point AI review checklist](https://aicodeops.dev/blog/ai-code-review-checklist)
- [fenbs: what agents get wrong](https://fenbs.ai/blog/reviewing-ai-generated-code)
- [Osmani: comprehension debt](https://addyosmani.com/blog/comprehension-debt/)
- [Michelle Tilley: lowering the cognitive burden](https://michelletilley.net/notes/reviewing-ai-code/)
- [HyperSpy: coding with AI](https://hyperspy.org/hyperspy-doc/current/dev_guide/coding_with_ai.html)
