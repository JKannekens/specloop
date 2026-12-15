# Design: build on existing code (projects phase 3)

Status: 3a and 3b are built: a run can start from a project's code, produces a patch, and a passed
run can be applied to a new branch. The later phases aren't. This is phase 3 of [projects](projects.md#phases). Where the
build differs from the proposal, this document now describes the build.

## Why

Every run starts from an empty `src/`. The test agent and the builder see the spec, the plan, the
tasks and the constitution, and nothing else of the project. The run ends with a folder of new code
under `.specloop/runs/<id>/files/`, which you copy into the project by hand. That works for a
self-contained module, such as a parser or a validator, and the eval set shows it works well
(45 of 45 runs). It doesn't work for most real features:

- **A feature in a real repo builds on code that's already there.** It adds an option to an
  existing function, calls existing helpers, or touches three modules. The builder can't read any
  of them, so it can only build something standalone next to them.
- **Nothing checks that the rest of the project still works.** Verify runs the new feature's
  hidden tests only. A builder that breaks an existing test would still pass.
- **The sandbox has no project dependencies.** It holds `typescript`, `vitest` and `@types/node`,
  and nothing else. A feature that uses the project's own libraries (zod, express, a database
  client) can't even typecheck.
- **The result isn't a change to the project.** You get files, not a diff against your code and
  not a branch you can merge.

## Summary

- **A run starts from a commit of the project.** The workspace is the project's tracked files at
  `HEAD` when the run is created, with its own dependencies installed. The run records that commit.
- **The builder can read the whole project and change most of it.** It can't touch the feature's
  acceptance tests, the project's existing tests, its dependency manifests or its test config.
- **The test agent can read the project too.** It still writes the acceptance tests before any of
  the feature's code exists, and it still writes them only from the spec, the plan and the
  plan's interfaces.
- **The builder never sees the acceptance tests.** That's specloop's core guarantee, and it doesn't
  change.
- **Verify also runs the project's own test suite.** A run passes only if every clause passes, no
  test that passed at the base commit fails, and the project still typechecks.
- **The result is a diff against the base commit.** You can download it as a patch (phase 3a), or
  let specloop put it on a new branch in your repo, with the feature's acceptance tests added to
  the project (phase 3b).
- **It's opt-in per project:** `"code": "project"`. A project without it works exactly as today,
  with byte-identical prompts, so the published eval results still describe it.
- **It's TypeScript with vitest first**, with npm, pnpm or yarn. Other test runners and languages
  are new toolchains, later.

## What assumes an empty repo today

| Part | Where | What it assumes |
|---|---|---|
| Seed files | `Toolchain.seed` | A bare `package.json` and `tsconfig.json` are the whole project |
| Scopes | `fileTools` in `agents.ts` | The builder works in `src/`, the test agent in `tests/` |
| Red check | `brokenTests`, `Toolchain.missingSource` | A test fails because `src/` doesn't exist yet |
| Verify | `verify()` in `run-feature.ts` | `src/` plus `tests/` in a fresh sandbox is everything that matters |
| Dependencies | `packages/sandbox/docker` | One fixed set in the image, the same for every project |
| Snapshots | `snapshot()` | Saving all of `src/` after each build is cheap |
| Output | `RunResult.buildDir`, the run store | The result is a folder, not a change |

## Design

### The base: a commit, not the working tree

When a run is created, the server reads the project's `HEAD` (`git rev-parse HEAD`) and records it
as `baseCommit` on the run. The run's workspaces are made from `git archive <baseCommit>`: tracked
files only, at that commit.

- **Why a commit.** The run is reproducible, its diff has a clear base, you can keep working in the
  repo while it runs, and phase 3b can branch from exactly that commit.
- **Uncommitted changes aren't part of the run.** The dashboard says so when the working tree has
  changes, before you start a run.
- **Files left out.** These globs are never put in the snapshot, so no agent and no command sees
  them:
  - the project's `exclude` setting
  - a built-in list: `.env*`, `*.pem`, `*.key`, `id_rsa*`, `.npmrc`
- **A project with `code: "project"` must be a git repository.** The server checks this at
  startup, like the other project checks.

### What each agent sees and can change

| | Test agent | Builder |
|---|---|---|
| Reads | The project at the base commit, the spec, the plan, contracts and data model | The project with its own changes so far, the spec, the plan, contracts, data model and tasks |
| Writes | The feature's acceptance folder only | Anywhere except protected paths |
| Never sees | Anything the builder writes (it runs first, as today) | The feature's acceptance tests |
| Runs | Nothing (specloop runs the red check) | Named checks: `typecheck`, `test`, `lint` |

- **The feature's acceptance tests** go in `<acceptanceDir>/<feature-id>/<clause>.test.ts`, for
  example `tests/acceptance/003-export-csv/US1-AS2.test.ts`. They live only in the test agent's
  workspace until verify copies them in.
- **The test agent reading the project is safe.** At that point the project holds no code for this
  feature, because the builder hasn't started. Reading the project tells the test agent how to
  import existing types, which helpers and fixtures to reuse, and how the project writes tests. Its
  prompt rule widens from "import only through the plan's public interface" to "the plan's public
  interface and the project's existing exports".
- **Protected paths.** The builder can't write or delete:
  - the whole acceptance folder, which also holds earlier features' acceptance tests
  - the project's existing test files: files that match the test runner's include patterns at
    the base commit
  - dependency manifests and lockfiles: `package.json` files, `package-lock.json`,
    `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `yarn.lock`
  - test runner and compiler config: `vitest.config.*`, `vitest.workspace.*`, `tsconfig*.json`
  - Spec Kit's and specloop's own folders: `.specify/`, the specs folder, `.specloop/`
  - CI config: `.github/`
  - the project's `protect` setting

  Without these protections, a builder could make a run pass by editing a test, loosening
  `tsconfig.json` or removing a test from vitest's include patterns.
- **New test files are allowed.** The builder can add its own unit tests, as it does in `src/`
  today. They become part of the diff. A builder test that fails is reported, but doesn't fail
  the run, because it isn't a clause test and wasn't in the suite at the base commit.
- **Existing tests that must change.** If the feature changes behaviour on purpose, an existing
  test may now be wrong, and the builder can't fix it. In 3a, the run fails with that test listed
  as a regression, and you update the test yourself (see [open question 1](#open-questions)).

### Tools for a real repo

A repo has hundreds of files, so the tools change in project mode only. In `code: "empty"` mode the
tools stay as they are, so the prompts and the eval results don't move.

- `list_files` takes a `dir` and returns at most 500 paths, with a note to narrow the folder when
  there are more.
- `read_file` takes optional `from` and `to` line numbers for long files. It refuses binary files.
- `search` is new. It finds a fixed string or a regular expression in the files the agent may
  read, and returns `path:line: text` for at most 100 matches. specloop runs it on the host over
  the workspace, not through a shell.
- `delete_file` is new, for the builder only, with the same scope as `write_file`.

All of them go through `fileTools`, so the Claude Code backend gets them over MCP with no change to
its isolation.

**Orientation.** Each agent's first prompt also gets:
- a map of the repo: folders two levels deep, with file counts
- the project's named checks
- the plan's **Project Structure** section, which in Spec Kit lists the paths the feature touches

### Dependencies

Agent commands still run with no network. Dependencies are installed before any agent starts:

1. **Install once per lockfile.** The project at the base commit goes into an install container
   that has network access. The container runs the install command for the lockfile it finds:
   - `package-lock.json`: `npm ci`
   - `pnpm-lock.yaml`: `corepack pnpm install --frozen-lockfile`
   - `yarn.lock`: `corepack yarn install --immutable` with a `.yarnrc.yml` (Yarn 2 and later),
     else `--frozen-lockfile`

   A `package.json` without a lockfile blocks the run: an install without one isn't repeatable.

   Install scripts run, because many packages need them (esbuild, for example). Only the
   project's own files are in that container, with no agent involved and no secrets.
2. **Cache it.** The installed tree is kept under `.specloop/deps/<hash>/` in the server's folder
   (`SPECLOOP_DEPS_DIR` changes it), where the hash covers the manifests, the lockfile and the
   image. The next run with the same lockfile skips the install.
3. **Give each workspace a read-only copy.** Each workspace gets the cached `node_modules`
   folders as a hardlinked copy, mounted read-only in the container. Agent code can't change
   dependencies, and a monorepo's links between its own packages keep working. Vite and Vitest
   write to `node_modules/.vite-temp` and `node_modules/.vite` while they run, so those two
   folders are each workspace's own, empty and writable. They aren't hardlinked, so a write there
   can't reach the cache.

**The image.** Native packages are built for glibc far more often than for Alpine's musl, so
project mode uses a Debian-based image (`node:<major>-bookworm-slim`). The major version comes
from the project's `node` setting, else `.nvmrc`, else 22. (`engines.node` is a range, not a
version, so it isn't used.)

**No new dependencies in 3a.** The builder can't edit `package.json`. If the feature needs a new
package, you add it to the project first and commit, then run. A validator warning for a plan whose
**Primary Dependencies** names a package that isn't installed is left for later.

### The project's toolchain

Since written, these parts moved behind one interface, `ProjectToolchain`, so other languages can be
added ([design](stacks.md)). What a TypeScript run does is the same.

`typescript-vitest` gets a project mode. The loop is unchanged; what each part uses changes:

- **Seed files:** none. The project has its own config.
- **Named checks:** from the project's `checks` setting. Otherwise `typecheck` is
  `npx tsc --noEmit -p .` when there's a `tsconfig.json`, and `test` is
  `npx vitest run --reporter=dot --passWithNoTests`, both run in the package the acceptance tests
  are in. The proposal used the `package.json` scripts through the project's package manager, but
  pnpm and Yarn come through corepack, which downloads them, and the sandbox has no network. The
  builder still calls checks by name, never with arbitrary shell.
- **Acceptance tests run with the project's own vitest config**, so path aliases, setup files
  and environments such as `jsdom` apply. specloop writes `vitest.specloop.config.mjs` in the
  verify sandbox. It imports the project's config and adds the feature's acceptance folder to
  `include`, so the tests run even when the project's include patterns don't cover that folder.
  (Vitest has no command-line flag for that.) The builder can't write a file by that name.
- **Results per test.** The whole suite runs with vitest's JSON reporter, so specloop can compare
  results test by test with the base commit.

In a monorepo, the acceptance folder sits in the package the feature belongs to. In 3a that is the
project's `acceptanceDir` setting (see [open question 3](#open-questions)).

### Verify: the clauses and the project's suite

0. **Baseline, once per run, before the test agent.** Typecheck and the whole suite run at the
   base commit, and specloop records each test's result.
   - **Tests that fail at the base commit don't count later.** These are often tests that need a
     database or the network, neither of which the sandbox has. They are listed in a `baseline`
     event, so you can see what isn't being checked.
   - **Typecheck errors at the base commit:** if the project doesn't typecheck at the base commit,
     typecheck isn't a pass condition. The run says so.
   - **A slow suite:** if the suite takes longer than `suiteTimeoutSec`, the run ends as `blocked`
     before any model call.
1. **Acceptance tests.** The test agent writes them, as today, with the project to read.
2. **Red check at the base commit.** Each acceptance test runs against the project without the
   feature.
   - **Fails:** expected.
   - **Doesn't load** because a module it imports doesn't exist: expected, because the feature
     may add it. As in empty mode, any "module not found" counts, so a test that imports an
     existing module by a wrong path also gets here; it then fails every verify, and the builder
     is told the module is missing.
   - **Any other load error:** the test is broken and goes back to the test agent, as today.
   - **Passes:** reported as **already holds**. Today such a test is reported as passing without
     code. In an existing repo, a test that passes before the feature exists may test nothing, or it
     may check behaviour that already exists and must keep working ("existing exports still
     work"). specloop can't tell which, so it shows the test and doesn't block the run.
3. **Build, then verify.** Verify uses a fresh copy of the project with the builder's changes,
   plus the acceptance tests, and runs:
   - the acceptance tests, which are mapped to clauses as today
   - the whole suite: a **regression** is a test that passed at the base commit and fails now
   - typecheck

   The run **passes** when every clause passes, there are no regressions, and typecheck passes
   (if it passed at the base commit).
4. **Feedback** to the builder has three parts:
   - **Failing clauses:** the clause text and the assertion message, never the test source, as
     today.
   - **Regressions:** each test's file, name and failure message. The builder can read those tests
     anyway, because they're the project's.
   - **Typecheck errors.**

`RunResult` gains `regressions`, `changes` and `acceptanceTests`; the baseline counts are in the
`baseline` event. A run that ends with regressions has status `failed`, and each `verify` event
lists them.

### What a run produces

- **Snapshots of changed files only.** After each build, specloop saves the files added, changed or
  deleted since the base commit, not the whole project.
- **A diff against the base commit.** specloop computes it on the host from the files the builder
  wrote or deleted through its tools, compared with the base commit's files. Files that commands
  create (a build output, a cache) aren't in it, and nothing in the workspace decides what the diff
  is: there is no `.git` folder in it.
- **The acceptance tests**, saved as today.
- **In the dashboard:** a run's code view shows the files each build changed, and the diff from one
  build to the next. The run page names the base commit, and a **The project's tests** panel lists
  the tests that fail at the base commit and the ones the latest build broke. A passed run has
  **Download patch** and **Patch with acceptance tests**.
- **`GET /runs/:id/patch`** returns the final build as a patch that `git apply` accepts at the
  base commit. With `?tests=1`, the patch also adds the acceptance tests under
  `<acceptanceDir>/<feature-id>/`.

### Applying a run (phase 3b)

`POST /runs/:id/apply`, or **Apply to a branch** on a passed run in the dashboard, commits the
run's patch with the acceptance tests (`/runs/:id/patch?tests=1`) as a new branch,
`specloop/<feature-id>-<run8>`, whose parent is the base commit. It works on git's objects only:

1. `git read-tree <baseCommit>` into a temporary index (`GIT_INDEX_FILE`).
2. `git apply --cached` the patch to that index, with `--directory=<folder>` when the project is a
   folder inside the repository.
3. `git write-tree`, then `git commit-tree -p <baseCommit>` with the message
   `specloop: <feature-id> (run <run8>)`, a line on the result, and a `Generated-by: specloop run <id>`
   trailer.
4. `git update-ref refs/heads/<branch> <commit> ""`: the empty old value creates the branch only
   if it doesn't exist yet.

The proposal used a temporary `git worktree` and `git commit`. Plumbing does the same without
checking out the project, and the repository's hooks (a pre-commit hook that lints, for example)
don't run on specloop's commit. The run records the branch and commit in `applied`.

- **Your checkout isn't touched:** not your working tree, your index, your current branch or your
  uncommitted work. You merge the branch, or open a PR from it.
- **Who the commit is from:** your repository's own git identity (`user.name`, `user.email`), as
  you decided to apply. Without one, apply refuses and says so.
- **When it refuses (409):** the run didn't pass or didn't build on the project's code, it's
  already applied, the branch already exists, or the base commit is gone.
- **No path from the request:** the API still never accepts a path. Apply writes only to a
  registered project's repository, and only to a new branch.
- **The acceptance tests stay.** Once applied, they're part of the project's suite, so later
  features are checked against them as regressions. Later builders can read them; only the current
  feature's acceptance tests are hidden.

### Spec Kit's other plan files

`/speckit.plan` writes more than `plan.md`. In a Spec Kit repo the public interface is usually in
`contracts/`, not in the plan itself.

- **Read too:** `FeatureRepo` also reads `contracts/` (text files, at most 100 KB in all) and
  `data-model.md`. Both agents get them after the plan, under **Contracts** and **Data model**.
  `research.md` and `quickstart.md` aren't given to them. This applies in both modes, and changes
  nothing for features without those files, such as the eval cases.
- **New validator warnings, in project mode:**
  - The plan still has template text (`ACTION REQUIRED`, `[REMOVE IF UNUSED]`, `NEEDS CLARIFICATION`).
  - There's no public interface: no **Public interface** section in the plan, and no `contracts/`.
    The test agent would have to guess import paths, and the builder would have to guess the same
    ones.

### Privacy and safety

- **The project's code goes to the model.** Everything an agent reads is sent to it: through the
  API on the `api` backend, or through Claude Code on `claude-code`. In project mode that includes
  any file of the project at the base commit, except the excluded ones. Opting in with `code:
  "project"` is the decision to allow that.
- **The sandbox doesn't change while agents work.** It has no network, capped memory, CPU and
  processes, a read-only root and no capabilities. Only the install step has network access, and
  it runs before any agent and involves none.
- **The project's own tests are code too.** They run in the same sandbox, with the same limits.
- **specloop writes to your repository only when you apply a run** (phase 3b), and then only to a
  new branch.

## Settings

New project settings. All of them apply only with `code: "project"`.

| Setting | Sets | Default |
|---|---|---|
| `code` | `empty`: start from nothing, as today. `project`: start from the project at `HEAD` | `empty` |
| `acceptanceDir` | Where each feature's acceptance tests go, relative to `root` | `tests/acceptance` |
| `checks` | Named commands for the builder: `{ "typecheck": "…", "test": "…" }` | `typecheck` (`tsc`, with a `tsconfig.json`) and `test` (`vitest`) |
| `exclude` | Globs left out of the snapshot, besides the built-in list | none |
| `protect` | Globs the builder can't change, besides the built-in list | none |
| `node` | Node major version for the sandbox, or `auto` | `auto`: `.nvmrc`, else 22 |
| `suiteTimeoutSec` | How long one run of the whole suite may take | 600 |

The package manager comes from the lockfile, not from a setting. The token budget default (3M)
stays, but reading a repo costs more input tokens than starting empty, so the eval cases below set
the expectation.

## Phases

1. **3a: build on the project's code** (built). Covers:
   - the snapshot at a commit, the dependency install and cache, and the Debian image
   - the project toolchain, the new tools, and the protected paths
   - the baseline, regressions, and changed-file snapshots
   - the patch, `GET /runs/:id/patch`, and the run page's base commit and project tests panel
   - `contracts/` and `data-model.md` in the prompts, and the validator warnings

   The output is a patch you apply yourself.
2. **3b: apply to a branch** (built). `POST /runs/:id/apply` and the button, with the acceptance
   tests added to the project.
3. **Later:**
   - existing tests that change on purpose (open question 1)
   - adding dependencies
   - running only the tests related to the change on large suites
   - other toolchains: a `typescript-jest` toolchain is small; Python with pytest is its own piece
     of work. Designed, with new projects, in [any language, and new projects](stacks.md)

## Measuring it

Phase 2 changed the prompts and was measured before and after. Phase 3 changes much more, so it
needs its own cases. Each of the 15 current cases starts empty.

- **Nothing lost: free first, then small.**
  - **Free:** the self-test runs the 15 cases through project mode, with the scripted models,
    against a seed repo that holds today's seed files and a vitest config. This needs no model
    calls.
  - **Small:** a few real runs then check that pass rates match `v1`.
- **New cases, starting with five.** Each is a small repo of 2–5 modules with its own vitest suite
  (300–800 lines) at a commit, plus a feature folder with a hidden reference: acceptance tests and
  a reference diff.
  1. **Extend:** add an option to an existing function. The old behaviour must hold.
  2. **Across modules:** a feature that needs an existing helper from another module.
  3. **Regression trap:** the obvious implementation breaks an existing test.
  4. **Moving code:** the feature needs code moved without breaking its importers.
  5. **Tests that can't run:** the suite has a test that needs the network, so it fails at the base
     commit and must be ignored correctly.
- **Grades:**
  - hidden reference tests pass, as today
  - no regressions in the project's suite
  - protected files unchanged
  - mutants caught, as today
  - the diff's size against the reference diff, as a measure of scope
- **Cost:** report tokens and list price per run, and plan usage on `claude-code`. Expect more input
  tokens than in empty mode. Run a few cases at a time: the user approves each paid run.

## Open questions

1. **Existing tests that change on purpose.** A feature that changes behaviour makes some
   existing tests wrong, and the builder can't touch them. Recommended for later: the plan lists
   them under **Tests to update**, which makes those files writable for the builder and marks them
   in the diff. In 3a, you update them before the run.
2. **Which commit.** Recommended: `HEAD` of whatever is checked out when the run is created. The
   alternative is always the default branch.
3. **Monorepos.** Recommended: one `acceptanceDir` per project in 3a. Later, it could come per
   feature from the plan's **Project Structure**.
4. **Private registries.** `.npmrc` stays out of the snapshot because it can hold tokens, so a
   project that installs from a private registry can't install in 3a. This needs a way to pass
   registry credentials to the install container only.
5. **Who the commit is from (3b).** Decided and built: your repository's own git identity, because
   you decide to apply. The commit message and a `Generated-by: specloop run <id>` trailer say
   specloop wrote it.
6. **Large suites.** Running the whole suite after every build is the simplest and the safest.
   For suites that take minutes, `vitest related <changed files>` can run only the tests that
   import the changed files after each build, with the whole suite once before the run passes.
   It needs no git in the workspace.
