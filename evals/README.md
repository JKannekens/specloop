# specloop evals

How often does specloop turn a spec into code that really meets it? This package measures that
on 15 small features: 5 easy, 5 medium and 5 hard (see [REVIEW.md](REVIEW.md) for every case).

Each case in `cases/<id>/` has what specloop sees, `spec.md`, `plan.md` and `tasks.md`, plus a
`reference/` folder specloop never sees:

- `tests/reference.test.ts`: hidden tests for every acceptance scenario, requirement and edge
  case. Each test name starts with its clause ID.
- `solution/`: a reference implementation that passes them.
- `mutants.json`: deliberately wrong versions of the solution, each a single text replacement that
  breaks one acceptance clause.

The eval cases are one project with one constitution,
[`.specify/memory/constitution.md`](.specify/memory/constitution.md), which both agents get, as
they would in any project that has one. Two of its rules can be checked from the code alone:
every export has a JSDoc comment (rule II) and every test file opens by quoting its clause (rule
III). Neither agent followed them before it was given the constitution.

## What a run measures

The runner calls specloop's real entry point, `runFeature`, with the production settings
(`claude-opus-5-5`, effort `high`, 4 builder iterations, 3M token budget), then grades the result:

| Metric | Meaning |
|---|---|
| **Ref pass** (headline) | The builder's final `src/` passes every hidden reference test. |
| specloop pass | specloop itself reported PASSED. |
| False pass | specloop reported PASSED, but hidden reference tests fail. |
| False fail | specloop did not pass, yet the code passes every reference test. |
| Ref accept. | Every reference test for an acceptance clause passes. specloop's own tests target only these, so a false pass with this at 100% means the gap is in requirements or edge cases. |
| Ref tests | Share of reference tests that pass. |
| Tests valid | Share of the test agent's tests that pass on the reference solution. A test that fails there expects the wrong behaviour. |
| Mutants caught | Share of mutants that at least one valid test-agent test fails. |
| Docs (II) | Share of the builder's exports (in `src/`, not its own test files) with a JSDoc comment, as constitution rule II asks. |
| Quotes (III) | Share of the test agent's test files whose opening comment names the clause ID and its Given, When and Then, as rule III asks. |

Each run also records tokens (with cache reads and writes), cost, time, builder iterations and
tool calls.

## Running it

Everything below runs from the repo root and needs Docker with the runner image
(`pnpm --filter @specloop/sandbox image`).

Check the cases themselves (free, no model calls): every reference solution passes its tests,
no reference test passes without code, every mutant is caught.

```bash
pnpm --filter @specloop/evals check-cases --docker
```

Check the harness (free): scripted models run through the real `runFeature` and grader, and an
oracle, a do-nothing builder and tests that pass without code must each score exactly as expected.

```bash
pnpm --filter @specloop/evals selftest
```

Run the eval (paid: real Opus calls). Results land in `.claude/hillclimb/specloop/baseline/`,
one row per run in `results.jsonl`, with a transcript per run in `traces/` and the generated code,
tests, events and grading details in `out/`. A rerun resumes where it stopped.

```bash
evals/node_modules/.bin/tsx evals/run-eval.mjs --flow .claude/hillclimb/specloop --variant baseline --model claude-opus-5-5 --reps 3
```

`SPECLOOP_EVAL_CASES=slugify,csv` limits the run to matching case IDs.

`--backend claude-code` runs the agents in Claude Code on the Claude subscription it is signed in
with, instead of API credit (see the server's [Claude Code backend](../apps/server/README.md#claude-code-backend)
for setup). It uses plan usage, so keep it small: a few cases, in a variant of its own, never
`baseline`, because Claude Code's loop isn't specloop's own and its numbers aren't comparable
without saying so. Cases run one at a time, and the pass stops at the first case that meets the
plan's limit; run the same command after the reset to resume. One easy case used about one
percentage point of a Pro plan's 5-hour window.

```bash
SPECLOOP_EVAL_CASES=slugify evals/node_modules/.bin/tsx evals/run-eval.mjs --flow .claude/hillclimb/specloop --variant v2 --backend claude-code
```

`SPECLOOP_EVAL_CONSTITUTION=off` withholds the constitution from the agents, to measure without it. The runner refuses to run
after its own code changes until someone reviews it and passes `--approve-harness` once.

After changing a case's reference tests or solution, re-grade saved runs from their stored code
(no model calls), then summarize:

```bash
evals/node_modules/.bin/tsx evals/src/regrade.ts .claude/hillclimb/specloop/baseline "why"
```

Summarize a run:

```bash
evals/node_modules/.bin/tsx evals/src/summarize.ts .claude/hillclimb/specloop/baseline
```

## Caveats

- The cases, reference tests and solutions were written by Claude (Opus 5.5), the same model
  family specloop runs on, and reviewed by a human. Shared blind spots are possible.
- 15 cases is small. Intervals count each case as one trial, so even 15 of 15 passing only
  bounds the pass rate at 80–100%.
- Results: [RESULTS.md](RESULTS.md).
