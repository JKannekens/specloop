# specloop

[![CI](https://github.com/JKannekens/specloop/actions/workflows/ci.yml/badge.svg)](https://github.com/JKannekens/specloop/actions/workflows/ci.yml)

A verification and orchestration layer for [GitHub Spec Kit](https://github.com/github/spec-kit).
Spec Kit gets you from idea to `spec.md`, `plan.md` and `tasks.md`. specloop makes sure the
code an agent writes actually satisfies that spec, clause by clause.

## Status

- [x] **Step 1: spec parser** (`packages/core`)
- [x] **Step 2: test agent + builder agent in a sandbox** (`packages/agents`, `packages/sandbox`)
- [x] **Step 3 (core): verifier that maps test results to clauses** (`packages/core/src/results.ts`)
- [x] **Step 4a: dashboard API** with live SSE streaming, run history, replay and a no-cost demo mode (`apps/server`, [docs](apps/server/README.md))
- [x] **Projects, phase 1**: features and runs grouped by project, with per-project settings ([design](docs/design/projects.md), [config](apps/server/README.md#projects))
- [x] **Projects, phase 2**: both agents get the project's Spec Kit constitution ([design](docs/design/projects.md#phase-2), [eval results](evals/RESULTS.md#constitution)). With it, eval builders documented 84 of 84 exports (3 without) and every test file quoted its clause (none without), with pass rates unchanged at 100% and about 17% more cost per run
- [x] **Step 4b: dashboard UI**: live runs, replay, code and diffs per build, clause details (`apps/web`, [docs](apps/web/README.md))
- [x] **Step 5: eval set and published pass rates** (`evals`, [results](evals/RESULTS.md)): 45 of 45 runs on 15 features pass every hidden reference test, at a median $0.19 and 65 s per run
- [x] **Claude Code backend, phase 1**: run the agents through Claude Code on a Claude subscription instead of API credit, without weakening their isolation. On a Pro subscription, `01-slugify` passed in one build and 41 s, using about 1% of the 5-hour window ([design](docs/design/claude-code-backend.md), [setup](apps/server/README.md#claude-code-backend))
- [x] **Claude Code backend, phase 2**: the queue pauses until the plan's limit resets, and the evals can run on Claude Code (`--backend claude-code`; [first run](evals/RESULTS.md#claude-code-backend)) ([design](docs/design/claude-code-backend.md#phase-2))
- [x] **Projects, phase 3a**: build on a project's existing code (`"code": "project"`). The builder starts from the repo at a commit, with the project's own dependencies; verify also runs the project's test suite to catch regressions, and a run produces a patch ([design](docs/design/existing-code.md), [setup](apps/server/README.md#building-on-existing-code))
- [x] **Projects, phase 3b**: apply a passed run to a new branch of the project, with its acceptance tests, without touching your checkout ([design](docs/design/existing-code.md#applying-a-run-phase-3b))
- [x] **Any language, phase A**: everything specific to TypeScript and vitest in project mode sits behind one interface, and a run picks its toolchain from the project's files ([design](docs/design/stacks.md))
- [x] **Any language, phase B1**: describe the toolchain of any other project in its settings, and **Try** proves that it works: it installs, runs the project's tests and runs samples with known results, without a model ([guide](docs/toolchains.md#writing-it-yourself))
- [x] **Any language, phase B2**: **Find the toolchain** lets Claude work it out from the project's files. You approve the image and the install command, specloop proves the result, and Claude repairs what fails ([guide](docs/toolchains.md#finding-it), [design](docs/design/stacks.md#finding-a-toolchain)). In the [first real search](docs/design/stacks.md#measuring-it), on a small Go project, Claude's first proposal passed every check, for 28,733 tokens. How often that works on real projects isn't measured yet

## Try it

```bash
pnpm install
pnpm -r build && pnpm --filter @specloop/server start   # the API, on 127.0.0.1:4317
pnpm --filter @specloop/web dev                         # the dashboard, on localhost:5173
```

Open http://localhost:5173 and choose **Run the demo**: a scripted run of
`examples/002-slugify` through the whole loop, with no API key. See [apps/web](apps/web/README.md).

## How a run works

```
spec.md ──▶ validate ──▶ test agent ──▶ red check ──▶ builder ──▶ verify ──▶ passed
               │          (tests/)        │            (src/)       │
            blocked                  broken tests                 failed clauses
                                     → test agent                 → feedback → builder
```

1. **Validate.** Open `[NEEDS CLARIFICATION]` markers, duplicate IDs or untestable stories block the run.
2. **Test agent** (Claude Opus) writes one file per acceptance clause, `tests/US1-AS2.test.ts`,
   from the spec and the plan's public interface only.
3. **Red check.** The tests run with no source code. Every test should fail because the code is
   missing. A test that passes anyway is flagged as **passes without code**: it can't be checking
   anything. A file that fails for another reason (syntax error, bad import) goes **back to the
   test agent**, not the builder.
4. **Builder** (Claude Opus) writes `src/`. It can typecheck and run its own tests through a
   fixed set of named checks, never arbitrary shell.
5. **Verify.** Source and hidden tests are copied into a fresh sandbox, vitest runs with the JSON
   reporter, and results map back to clause IDs.
6. **Feedback.** Failing clauses go back to the builder as the clause text plus the assertion
   message. Never the test source.
7. Repeat until every clause passes, or the iteration or token budget runs out.

**Project rules.** If the project has a Spec Kit constitution (`.specify/memory/constitution.md`,
or `memory/constitution.md` from older Spec Kit versions), both agents get it in their system
prompt. The test agent follows its rules for how tests are written, but still tests each clause
exactly as written. The builder follows its rules unless one conflicts with the spec or the plan.

**Isolation is enforced, not requested.** The two agents work in separate folders, and their
file tools are scoped (`tests/` vs `src/`). Path traversal, absolute paths, `node_modules` and
symlinks are all rejected. The end-to-end test checks that the builder's prompts never contain
test source.

## packages/agents

- `ClaudeLLM`: Claude Opus 5.5 (`claude-opus-5-5`) through the Anthropic SDK, with adaptive
  thinking, configurable effort, streaming and prompt caching on the system prompt.
- `runAgent`: the tool-use loop, with a token budget shared across all agents in a run.
- `runFeature`: the orchestrator above. It emits typed events (`agent-start`, `tool`, `verify`,
  `vacuous-tests`, …) that the dashboard uses for live progress and replay. Pass the project's
  constitution as `constitution` to give it to both agents.
- `Toolchain`: everything a run assumes about the project's language and test runner: seed files,
  test file names, the builder's checks, the verify command and report parser, and the
  language-specific prompt lines. `typescriptVitest` is the default and currently the only one;
  pass another as `runFeature({ toolchain })`. Its dependencies must already be in the sandbox.
- `ProjectToolchain`: the same for runs on a project's existing code: the image, how dependencies
  are installed, the test commands and their report, protected files and default checks.
  `detectToolchain` picks the one that fits a project's files. `typescriptVitestProject` is the
  built-in one, and `describedToolchain` makes one from [a description](docs/toolchains.md).
- `tryToolchain`: checks a description on a project, without a model.
- `proposeToolchain`: an agent that reads a project and writes its description, or repairs one from the
  checks that failed.
- `ScriptedLLM`: a fake model that replays scripted turns, so the whole loop is tested with real
  vitest runs and no API key.

Run it on a real feature with Opus:

```bash
pnpm --filter @specloop/sandbox image          # build the runner image once
ant auth login                                 # once; or export ANTHROPIC_API_KEY=...
pnpm --filter @specloop/agents example ../../examples/002-slugify --keep
```

Add `--local` to skip Docker (not isolated, for development only) and `--effort=medium` to spend
fewer tokens.

## packages/sandbox

- `Workspace`: a folder per attempt, with path-escape protection on every read and write, symlinks
  included.
- `DockerExecutor`: a fresh container per command with no network, 1 GB memory, 1 CPU, 256
  processes, a read-only root, all capabilities dropped and your host user ID instead of root. Dependencies are
  preinstalled in the image (`docker/`) because there's no network at run time.
- `LocalExecutor`: runs on the host with a stripped environment and a timeout. Dev and tests only.

CI runs a separate job that builds the image and runs real-container tests: vitest inside the
sandbox, no network access, a read-only filesystem and timeout kills. Locally, run them with
`SPECLOOP_DOCKER=1 pnpm --filter @specloop/sandbox exec vitest run test/docker.test.ts`.

## packages/core

Turns Spec Kit files into structured, verifiable clauses, with no LLM involved.

| Clause            | ID          | From                                          |
| ----------------- | ----------- | --------------------------------------------- |
| Acceptance        | `US1-AS2`   | Given/When/Then lines under each user story   |
| Requirement       | `FR-003`    | `- **FR-003**: System MUST …`                 |
| Success criterion | `SC-001`    | `- **SC-001**: …`                             |
| Edge case         | `EC-1`      | Bullets under *Edge Cases*                    |

Each clause has a content hash (for drift detection), a source line (for traceability) and
any `[NEEDS CLARIFICATION: …]` questions. Tasks from `tasks.md` are parsed with their `[P]`
and `[USn]` flags, file paths and `(depends on …)` links, then linked to their story's
acceptance clauses.

`validate()` decides whether a spec is ready for agents. Errors block a run:
open clarifications, duplicate IDs, stories with no acceptance scenarios, and tasks pointing
at unknown stories or tasks. Warnings flag leftover template placeholders and scenarios
that aren't in Given/When/Then form.

`findConstitution()` finds a project's constitution: `.specify/memory/constitution.md`, then
`memory/constitution.md`. It skips a path that leads out of the project (through a symlink), an
empty file, and Spec Kit's template before it's filled in.

`diffSpecs()` compares two versions of a spec and reports added, removed and changed clauses,
ignoring whitespace. Tests linked to changed clauses are stale.

```bash
pnpm install
pnpm test          # 339 tests across core, sandbox, agents, server and web (12 need Docker)
pnpm typecheck
pnpm --filter @specloop/core parse test/fixtures/url-shortener
```

```
URL Shortener
  2 stories, 11 clauses, 7 tasks
  US1 [P1] Shorten a URL  (3 acceptance)
  US2 [P2] Track clicks  (1 acceptance)
  ✗ FR-003 needs clarification: expiry period not specified - never, 30 days, configurable?

Blocked: 1 error(s).
```

Add `--json` for machine-readable output. The CLI exits with 1 when a spec is blocked, so it
can gate CI.

The test fixtures include Spec Kit's own `spec-template.md` and `tasks-template.md`
(MIT, © GitHub). When Spec Kit changes its templates, update those files and the tests will
show what broke.
