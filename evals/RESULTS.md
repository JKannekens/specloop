# specloop eval results

Run on 2026-12-13 against specloop at `a38f17c` plus this branch, with production settings:
`claude-opus-5-5`, effort `high`, up to 4 builder iterations, 3M-token budget per run.
How the eval works and how to rerun it: [README.md](README.md).

These runs are from before the agents got the project's constitution. For the runs with it
(2026-12-14), see [Constitution](#constitution).

## Headline

**All 45 runs (15 cases × 3 reps) produced code that passes every hidden reference test**, and
specloop's own verdict agreed every time: no false passes, no false fails. Counting each case as
one trial, the 95% interval for the pass rate is 80–100%.

The test agent did as well: 100% of its tests were consistent with the spec, and its
tests caught all 75 mutants (deliberately wrong versions of each reference solution).

## What this does and does not show

- **This set is saturated.** It shows specloop reliably builds single-module features of this size
  (up to 15 acceptance clauses and roughly 150 lines of code). It cannot tell a good change to specloop
  from a better one, and it says nothing yet about larger, multi-file or ambiguous features. Harder
  cases are the next step.
- **The feedback loop was barely exercised.** 44 of 45 runs passed on the first builder iteration;
  the builder typechecks and runs its own tests before finishing. One rate limiter run needed a
  second iteration (see below).
- **Same model family on both sides.** The cases, reference tests and solutions were written by
  Claude (Opus 5.5) and reviewed by a human. Shared blind spots between the references and the
  system under test are possible.

## Results

Model: claude-opus-5-5. 15 cases × 3 reps = 45 scored runs.

| | All (15) | Easy (5) | Medium (5) | Hard (5) |
|---|---|---|---|---|
| Hidden reference tests all pass | **100%** (80%–100%) | **100%** (57%–100%) | **100%** (57%–100%) | **100%** (57%–100%) |
| specloop reports PASSED | 100% | 100% | 100% | 100% |
| False pass (of all runs) | 0% | 0% | 0% | 0% |
| Acceptance reference tests pass | 100% | 100% | 100% | 100% |
| Reference tests passed | 100% | 100% | 100% | 100% |
| Test agent's tests valid | 100% | 100% | 100% | 100% |
| Mutants caught | 100% | 100% | 100% | 100% |
| Cost per run (median) | $0.19 | $0.12 | $0.19 | $0.24 |
| Time per run (median) | 65 s | 46 s | 65 s | 80 s |
| Tokens per run (median, in + out) | 25k | 18k | 25k | 34k |
| Builder iterations (mean) | 1.0 | 1.0 | 1.1 | 1.0 |

Ranges in brackets are 95% Wilson intervals, counting each case as one trial. Of 45 runs specloop reported PASSED, 0 failed hidden reference tests (false passes). Of 0 runs it did not pass, 0 had code that passes every reference test (false fails). Total spend $9.33.

| Case | Tier | Ref pass | specloop | False pass | Ref tests | Tests valid | Mutants | Cost | Time |
|---|---|---|---|---|---|---|---|---|---|
| 01-slugify | easy | 3/3 | 3/3 | 0/3 | 100% | 100% | 100% | $0.06 | 28 s |
| 02-roman-numerals | easy | 3/3 | 3/3 | 0/3 | 100% | 100% | 100% | $0.13 | 46 s |
| 03-durations | easy | 3/3 | 3/3 | 0/3 | 100% | 100% | 100% | $0.13 | 53 s |
| 04-isbn | easy | 3/3 | 3/3 | 0/3 | 100% | 100% | 100% | $0.14 | 53 s |
| 05-word-wrap | easy | 3/3 | 3/3 | 0/3 | 100% | 100% | 100% | $0.09 | 37 s |
| 06-csv | medium | 3/3 | 3/3 | 0/3 | 100% | 100% | 100% | $0.19 | 65 s |
| 07-lru-cache | medium | 3/3 | 3/3 | 0/3 | 100% | 100% | 100% | $0.25 | 83 s |
| 08-split-money | medium | 3/3 | 3/3 | 0/3 | 100% | 100% | 100% | $0.16 | 54 s |
| 09-rate-limiter | medium | 3/3 | 3/3 | 0/3 | 100% | 100% | 100% | $0.26 | 86 s |
| 10-free-slots | medium | 3/3 | 3/3 | 0/3 | 100% | 100% | 100% | $0.17 | 60 s |
| 11-expressions | hard | 3/3 | 3/3 | 0/3 | 100% | 100% | 100% | $0.22 | 76 s |
| 12-cron | hard | 3/3 | 3/3 | 0/3 | 100% | 100% | 100% | $0.23 | 80 s |
| 13-json-patch | hard | 3/3 | 3/3 | 0/3 | 100% | 100% | 100% | $0.50 | 2.4 min |
| 14-build-order | hard | 3/3 | 3/3 | 0/3 | 100% | 100% | 100% | $0.22 | 74 s |
| 15-semver | hard | 3/3 | 3/3 | 0/3 | 100% | 100% | 100% | $0.30 | 1.7 min |

## Cost and time

- **$9.33 for all 45 runs**: $0.06–$0.58 per run, median $0.19. 27 s to 2.5 min per run, median 65 s.
  The whole set takes about 16 minutes at 4 runs in parallel.
- **Output tokens are two thirds of the cost** (308k output tokens, $6.16). The test agent and the
  builder write about the same amount.
- **Conversation history is not prompt-cached.** Only the system prompt carries a cache breakpoint,
  so each agent turn re-sends the conversation as uncached input: 762k uncached input tokens against
  193k cache reads. With 3–9 model calls per run this costs little today (at most about $2 of the
  $9.33), but it grows with longer runs.

## Found along the way

- **The test agent caught a gap in a reference solution.** The rate limiter spec says a capacity or
  cost that "is not a positive number" throws a RangeError. One test agent tested that `"3"` is
  rejected; the reference solution accepted it, because `"3" > 0` is true in JavaScript. The
  builder's first version accepted it too and failed those two clauses (8 of 10 passed); the
  feedback loop fixed it in iteration 2. The reference solution was corrected and all 45 runs re-graded from their saved code
  (`src/regrade.ts`); only that run's test-validity score changed, from 92% to 100%.
- **Four reference tests were too weak, caught before any paid run.** They expected an error, and
  calling a function that does not exist also throws one, so they passed against an empty module.
  The case checker now runs every case's tests against an empty module to catch this.
- **Concurrent runs can lose an expired `ant auth login` session.** When the saved login token had
  expired, three runs started at once and each tried to refresh it. The first refresh replaced the
  refresh token, so the other two failed with `invalid_grant` before any model call. Since fixed:
  every `ClaudeLLM` with the same credential setup now shares one SDK client, which coalesces the
  refresh.

## Constitution

Measured on 2026-12-14 for [projects phase 2](../docs/design/projects.md#phase-2), which gives
both agents the project's constitution. The eval project now has one,
[`.specify/memory/constitution.md`](.specify/memory/constitution.md). Two of its rules can be
checked from the code: every export has a JSDoc comment (rule II, for the builder), and every
test file opens by quoting its clause (rule III, for the test agent).

- **Before** is the 2026-12-13 run above, without the constitution. Its system prompts are byte
  for byte what specloop still sends to a project without one. Its saved code was re-graded for
  the two rules, with no model calls.
- **After** is 45 new runs with the constitution, with the same model and settings. The last three,
  all `15-semver`, stopped partway when the API account ran out of credit. The table covers the 14
  cases that both runs finished, 42 runs on each side.

| 14 cases, 42 runs each | Before | After |
|---|---|---|
| Hidden reference tests all pass | 100% | 100% |
| specloop reports PASSED | 100% | 100% |
| False passes | 0 | 0 |
| Test agent's tests valid | 100% | 100% |
| Mutants caught | 100% | 100% |
| Exports with a JSDoc comment (rule II) | 3 of 84 | **84 of 84** |
| Test files that quote their clause (rule III) | 0 of 363 | **363 of 363** |
| Cost per run (mean / median) | $0.20 / $0.18 | $0.23 / $0.24 |
| Cost of all 42 runs | $8.29 | $9.72 |
| Time per run (median) | 64 s | 78 s |
| Tokens per run (median, in + out) | 25k | 34k |
| Output tokens (all 42 runs) | 274k | 329k |
| Builder iterations (mean) | 1.02 | 1.00 |

- **Both agents follow the constitution once they have it.** Every export got a JSDoc comment
  and every test file quoted its clause, in all 42 runs. Without the constitution, 3 of 84 exports
  had one and no test file did. Rules I and IV (no dependencies, deterministic tests) held before
  and after.
- **Nothing else moved.** Pass rates, test validity and mutants caught stayed at 100%. The test
  agent added no tests or assertions for the rules themselves. No builder reported a rule that
  conflicted with the spec or plan; 23 of the 42 finish summaries say so explicitly.
- **It costs about 17% more per run**, $0.20 to $0.23 on average. Output tokens are up 20%: the
  comments themselves, and the builders also quote clauses in the tests they write for their own
  checks. Input is up 12%: the constitution adds about 400 tokens to every system prompt, and
  the longer files come back in the conversation. The median run takes 14 s longer.
- **This set still can't show** whether a constitution helps or hurts correctness: every run
  passed before and after. The rules measured here are about form, picked because they can be
  checked from the code.

The after run spent $10.58 in all, including $0.87 on the three `15-semver` runs that ran out of
credit. Rerunning the same command resumes just those three. From now on the eval set runs with
the constitution; `SPECLOOP_EVAL_CONSTITUTION=off` withholds it.

## Claude Code backend

Measured on 2026-12-14 for [phase 2 of the Claude Code backend](../docs/design/claude-code-backend.md#phase-2):
one run of `01-slugify` with `--backend claude-code` (variant `v2`). Both agents ran in Claude Code
2.1.332 on a Claude Pro subscription, with the same model, effort (`high`) and constitution as `v1`.
It is a check that the path works end to end, not a measurement: one easy case, one run.

| | `v1`: API (3 runs) | `v2`: Claude Code (1 run) |
|---|---|---|
| Hidden reference tests all pass | 3/3 | 1/1 |
| specloop reports PASSED | 3/3 | 1/1 |
| Tests valid, mutants caught, rules II and III | 100% | 100% |
| Builder iterations | 1 | 1 |
| Model responses | 4–6 | 7 |
| Tool calls | 10–11 | 10 |
| Time | 33–37 s | 46 s |
| Tokens (in + cache + out) | 13–21k | 30k |
| Output tokens | 2.6–3.0k | 3.6k |
| Cost at API list prices | $0.09–$0.10 | $0.15 |

- **It works.** The code passed every hidden reference test, and every check on the agents' work
  scored as on the API.
- **It used more tokens.** Almost all of the input was cached: 17.6k tokens read from the cache
  and 9.2k written to it, against 14 uncached. Claude Code writes 1-hour cache entries, which list
  at 2× the input price rather than 1.25×, so this run would have cost about $0.15 on the API.
  The summary script prices them as 5-minute writes and shows $0.12; Claude Code's own figure is
  $0.149. On the subscription none of it is billed: it comes out of the plan's 5-hour window.
- **The plan's limit was never near.** Claude Code reported `allowed` on every response.

## Raw data

Per-run rows, transcripts, generated code, test-agent tests and grading details are in
`.claude/hillclimb/specloop/baseline/`, for the runs with the constitution in `v1/`, and for the
Claude Code run in `v2/`
(`results.jsonl`, `traces/`, `out/`). Only `results.jsonl` and `errors.jsonl` are committed.
`report.html` is a per-case table linking each transcript, built with the claude-api skill's
report builder.
