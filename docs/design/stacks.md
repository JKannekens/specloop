# Design: any language, and new projects

Status: phase A is built, the rest is a proposal. Builds on
[build on existing code](existing-code.md) (projects phase 3), which is built. Sections that phase A
built describe the code as it is; [what phase A settled](#what-phase-a-settled) lists where it
differs from the proposal.

## Why

What specloop is for: point it at a repo, new or existing, and let it build features from Spec Kit
specs, with every acceptance clause checked by tests the builder never sees.

Phase 3 made that work for an existing repo with `code: "project"`: a run starts from the
project's commit, installs its dependencies, runs its suite for regressions, and a passed run
becomes a branch. But only for one kind of repo: **TypeScript, tested with vitest, installed with
npm, pnpm or yarn.** Two things are missing:

- **Any other language or test runner.** A Python, Go or Java repo can't be used at all.
- **A new project.** Project mode needs a repo that already installs and runs its tests. A new
  repo has neither, so you'd have to set it up by hand first. Empty mode (`code: "empty"`) starts
  from nothing, but it's TypeScript only, its layout is fixed (`src/`, `tests/`), and its result
  can't be applied to a branch.

## What's TypeScript-specific today

The loop itself doesn't care about the language. Starting from a commit, the red check, verify,
regressions, feedback, the patch and the branch all work on files and test results. The rest
assumes Node and vitest (this table is from before phase A):

| Part | Where | What it assumes |
|---|---|---|
| Running tests | `ProjectLayout.runVitest`, `wrapperConfig` | vitest, with a wrapper config that adds the acceptance folder |
| Reading results | `VitestReport`, `mapResults`, `suiteResults` | vitest's JSON reporter |
| Clause IDs in test names | `ID_RE` in `core/src/results.ts` | `US1-AS2` with a hyphen, between `\b` word boundaries |
| Missing code vs broken test | `MISSING_MODULE` | Node's and Vite's "module not found" messages |
| Existing tests | `TEST_FILE` | `*.test.ts`, `*.spec.js`, `__tests__/` |
| Protected paths | `PROTECTED` | `package.json`, lockfiles, `tsconfig*.json`, vitest and vite config |
| Default checks | `ProjectLayout.defaultChecks` | `tsc` and `vitest` |
| Dependencies | `installPlan`, `nodeModulesFolders`, `depsScratch` | a JS lockfile; `node_modules` folders |
| Image | `projectImage` | `node:<major>-bookworm-slim` |
| Prompts | `typescriptVitest.prompts` | TypeScript and vitest wording |

The clause ID rule matters more than it looks. A Python test can't be named `US1-AS2`: test
functions are identifiers, so it becomes `test_US1_AS2_redirects`. `ID_RE` doesn't match that.
It requires the hyphen, and `\b` sees no word boundary between `_` and `U`.

## Summary

- **The repo decides its toolchain.** In project mode, `toolchain` defaults to `auto`. specloop
  reads the files at the run's base commit (`pyproject.toml`, `go.mod`, `package.json` and their
  lockfiles) and picks the matching toolchain. The run records which one it used.
- **Built-in toolchains for common stacks.** `typescript-vitest` (today's project mode, moved
  behind the new interface with no change in behaviour), then `python-pytest`. Go, jest and others
  follow the same shape later.
- **A custom toolchain for anything else**, defined in `projects.json`. You give an image, an
  install command, a test command that writes a JUnit XML report, and which files are tests and
  config. This is the "use anything" option. It needs no change to specloop for each new stack.
- **One common report format: JUnit XML.** pytest, Maven, Gradle, cargo-nextest, RSpec (with a
  formatter), Jest and Go (through gotestsum) can all write it. vitest keeps its JSON reporter, so
  TypeScript runs don't change.
- **Clause IDs match however a language spells them.** `US1-AS2`, `US1_AS2` and `us1_as2` all mean
  the same clause.
- **Agents still never have network access.** Dependencies are installed before any agent starts,
  as in phase 3. Only the install step changes from toolchain to toolchain.
- **New projects get a setup step.** specloop creates the starter files for the stack the plan
  names, such as a manifest, a lockfile and a test config. It commits them to a new branch with no
  model call. After you merge it, features run on it like on any existing project.
- **Empty mode stays TypeScript only.** It exists for the eval set's self-contained cases, and the
  published results describe it. A new project goes through setup and project mode instead.

## Design

### A toolchain for project mode

`ProjectLayout` takes a `ProjectToolchain`, and everything in the table above is in one:

```ts
/**
 * A language and test runner, for runs on a project's existing code. ProjectLayout does everything
 * that is the same in every language: what each agent may read and write, the project's suite at
 * the base commit, the red check, verify, regressions and feedback.
 */
export interface ProjectToolchain {
  /** Short identifier, e.g. "typescript-vitest". */
  readonly name: string;
  /** Whether a project with these files looks like this toolchain's, for `toolchain: "auto"`. */
  detect(files: ReadonlySet<string>): boolean;
  /** What detect looks for, for the message when no toolchain matches. */
  readonly looksFor: string;

  /** The Docker image the install and every command run in. */
  image(base: BaseFiles, versions: RuntimeVersions): Promise<string>;
  /** How dependencies are installed, with network access, before any agent starts. */
  readonly deps: DepsRecipe;
  /** Extra environment variables for every command. */
  readonly env: Readonly<Record<string, string>>;

  /** Whether a path is a test file by the runner's naming. The builder can't change existing ones. */
  isTestFile(path: string): boolean;
  /** Where a clause's acceptance test goes, under project.featureDir. The name must contain the clause ID. */
  acceptanceFile(project: ProjectFacts, clauseId: string): string;
  /** Commands that run the feature's acceptance tests, alone or with the project's whole suite. */
  testCommands(project: ProjectFacts, only: "acceptance" | "all"): TestCommand[];
  /** Matches a load error that only says a module the feature adds doesn't exist yet. */
  readonly missingSource: RegExp;

  /** What the builder can never change, besides the project's tests and specloop's own files. */
  readonly protect: readonly ProtectedGroup[];
  /** The builder's checks when the project sets none. One named "typecheck" must also pass in verify. */
  defaultChecks(project: ProjectFacts): Record<string, string>;
  /** The language-specific parts of the agents' prompts. The rest is the same for every project. */
  readonly prompts: Pick<ToolchainPrompts, "testNames" | "testFramework" | "language" | "needlessChecks">;
}

/** The project's files at the base commit. */
export interface BaseFiles {
  dir: string;
  /** Relative to dir. */
  files: readonly string[];
}

/** The project's settings for the language version in the sandbox. "auto": from the project's files. */
export interface RuntimeVersions {
  node: number | "auto";
}

/** Where things are in the project. Paths are relative to its root, without slashes at the ends. */
export interface ProjectFacts {
  /** Every file at the base commit. */
  files: ReadonlySet<string>;
  /** Where every feature's acceptance tests go. */
  acceptanceDir: string;
  /** Where this feature's go: <acceptanceDir>/<featureId>. */
  featureDir: string;
  featureId: string;
}

export interface TestCommand {
  run: string;
  /** The report the command writes, relative to the project's root. */
  report: string;
  parse(report: string): TestReport;
  /** Files specloop writes before it runs the command, by path in the project. */
  files?: Readonly<Record<string, string>>;
}

export interface ProtectedGroup {
  globs: readonly string[];
  /** Completes "You can't change …" when the builder tries. */
  refusal: string;
  /** Names the files in the builder's system prompt. */
  summary: string;
}
```

- `ProjectLayout` keeps everything that doesn't depend on the language: the scopes, the baseline,
  regressions, the red check, verify, feedback and the patch.
- `typescript-vitest` is the first `ProjectToolchain`. It keeps its wrapper config, its JSON
  report and its prompts, so its runs are the same as before.
- The install is a `DepsRecipe` in the sandbox package, next to the code that runs it: the command
  for a set of files, which files decide what gets installed, the folder the install leaves
  (`node_modules`, `.venv`) and the folders inside it that tools write to.
- Phase B lets `report` be a glob (Maven writes one file per class), and phase C adds an optional
  `starter`.
- The `Toolchain` interface for empty mode stays as it is.

### Test results in one shape

`mapResults` and `suiteResults` read a runner-neutral report, and each format has a parser:

```ts
export interface TestReport {
  /** Files that failed to load: a syntax error, a failed import, a compile error. */
  loadErrors: { file: string; message: string }[];
  tests: ReportedTest[];
}

export interface ReportedTest {
  /** As the runner names it: an absolute path, a relative one, or "" when it doesn't say. */
  file: string;
  name: string;
  /** "passed", "failed", or the runner's own word for a test that didn't run. */
  status: string;
  /** Why it failed: one message per failure. */
  messages: string[];
}
```

- `fromVitestJson` gives the same results as before.
- `fromJUnitXml` reads `<testcase>` elements. The `classname` and `name` make up the test's name.
  `<failure>` and `<error>` mean failed, and `<skipped>` means skipped. Several report files are
  merged.
- **Files that fail to load** show up differently per runner. pytest, for example, reports one as a
  test case whose `<error>` names the file. Each toolchain says how to recognise one
  (`JUnitOptions.loadError`), so it counts as a load error, like vitest's empty file results.
- **A failure's message is its `message` attribute.** The element's text is used only when there is
  no attribute, because some runners quote the test's source there, and the builder must not see the
  acceptance tests.

**Clause IDs.** Matching ignores case, and accepts `-`, `_` or nothing between the parts:
`US1-AS2`, `US1_AS2`, `us1_as2` and `US1AS2` are all `US1-AS2`. An ID can't touch another letter or
digit, with one exception for names like `US1_AS2Test` and `testUS1AS2`. So `test_US1_AS2_redirects`
matches, which `\b` would miss. The short forms (`FR`, `NFR`, `SC`, `EC`) need the separator:
`EC-2` and `EC_2` are clauses, but `EC2` is more likely the AWS service. The prompts still tell the
test agent to start each test name with the clause ID, written in the form the language allows.

### Python with pytest

The second built-in, and the one that checks the interface works for more than TypeScript.

- **Detect:** a `pyproject.toml`, or a `requirements*.txt`, at the project's root.
- **Image:** `python:<version>-slim-bookworm`. The version comes from the project's `python`
  setting, else `.python-version`, else 3.12.
- **Install**, from the lockfile, into `.venv` in the workspace:
  - `uv.lock`: `uv sync --frozen`
  - `poetry.lock`: `poetry install`, with the virtualenv in the project
  - `requirements.txt` (and `requirements-dev.txt` if there is one): a venv, then `pip install -r`

  uv and Poetry are installed in the install container only. Agent commands run
  `.venv/bin/python`. A `pyproject.toml` with dependencies but no lockfile blocks the run, as a
  `package.json` without a lockfile does today. When the lock tool installs the project itself in
  editable mode, as uv does by default, `import yourpackage` works as it does on your machine. The
  install container mounts the project at `/work`, as the agents' containers do, so the venv's
  paths are valid in both.
- **Environment:** `PYTHONDONTWRITEBYTECODE=1`, because `.venv` is read-only.
- **Existing tests:** pytest's default names, `test_*.py` and `*_test.py`, plus every
  `conftest.py`.
- **Acceptance tests:** `<acceptanceDir>/<feature-id>/test_<feature>_<clause>.py`, for example
  `tests/acceptance/003-export-csv/test_003_export_csv_US1_AS2.py`. The feature ID is in the file
  name because pytest's default import mode can't load two test files with the same name from
  different folders. Every feature has a `US1-AS1`.
- **Verify:** two pytest runs, each with `--junitxml` and `-p no:cacheprovider`. The first runs
  with no paths, so the suite runs exactly as the project configures it (`testpaths`, markers,
  plugins). The second runs the feature's acceptance folder. Running everything at once would mean
  reading `testpaths` from four possible config files to add the folder to it. Exit code 5 (no
  tests collected) counts as an empty suite, not an error, because a new project has no tests yet.
- **Missing code:** `ModuleNotFoundError: No module named` and `ImportError: cannot import name`.
  As with TypeScript, a test that imports an existing module by a wrong name also gets here.
- **Default checks:** `test` is `pytest -q`. `typecheck` is mypy or pyright, `lint` is ruff, each
  only when the tool is installed in `.venv` and configured by the project.
- **Protected:** `pyproject.toml`, `uv.lock`, `poetry.lock`, `requirements*.txt`, `setup.py`,
  `setup.cfg`, `pytest.ini`, `tox.ini`, `mypy.ini`, `.python-version`, and any `conftest.py`,
  `sitecustomize.py` or `.pth` file, new or existing. A `conftest.py` can change how every test
  near it runs, so the builder can't add one either. Code the builder writes still runs inside the
  test process, so it could still tamper with pytest from there, as it could with vitest today.
  These rules stop the plain ways of making a run pass. They don't stop every way.

### A custom toolchain

For a stack specloop has no built-in for, the project defines one in `projects.json`. For
example, a PHP project, whose test runner (PHPUnit) writes JUnit XML itself:

```json
{
  "id": "invoices",
  "root": "/home/me/repos/invoices",
  "settings": {
    "code": "project",
    "toolchain": {
      "image": "composer:2",
      "install": "composer install --no-interaction --no-progress",
      "envFolders": ["vendor"],
      "testFiles": ["tests/**/*Test.php"],
      "acceptanceFile": "tests/Acceptance/{feature}/{clause}Test.php",
      "suite": { "run": "vendor/bin/phpunit --log-junit .specloop/suite.xml", "report": ".specloop/suite.xml" },
      "acceptance": { "run": "vendor/bin/phpunit --log-junit .specloop/acceptance.xml tests/Acceptance/{feature}", "report": ".specloop/acceptance.xml" },
      "protect": ["composer.json", "composer.lock", "phpunit.xml", "phpunit.xml.dist"],
      "checks": { "test": "vendor/bin/phpunit" },
      "prompts": { "language": "PHP 8 with PSR-4 autoloading.", "testFramework": "PHPUnit (PHPUnit\\Framework\\TestCase)." }
    }
  }
}
```

- **Placeholders:** `{feature}` and `{clause}` are the feature and clause IDs in a form that's a
  valid identifier in most languages, because namespaces and packages often follow folders. Other
  characters become `_`, and an ID that starts with a digit gets an `f` in front: `003-export-csv`
  is `f003_export_csv`, and `US1-AS2` is `US1_AS2`.
- **Required fields:** `image`, `suite`, `acceptance`, `testFiles` and `acceptanceFile`. `env` and
  `missingSource` are optional. Without `missingSource`, every load error in the red check counts
  as missing code. The run says so, because a broken test file then only shows up as a clause
  that never passes. PHP doesn't need it: a missing class is an error when the test runs, so it
  already counts as a failing test.
- **`envFolders` are mounted read-only**, so the stack's tools must not write to them while tests
  run. A tool that does needs the writable part listed as `scratch`, as Vite's folders are today.
- **Who it's for.** You write these commands, they run in the same sandbox with the same limits,
  and the install runs with network access, like any install. The API still never accepts
  settings or paths: a custom toolchain lives in the projects file, which only you edit.
- **No starter.** A custom toolchain can't set up a new project. You create the repo yourself,
  then run features on it.

### Detecting the toolchain

`toolchain: "auto"` is the default in project mode. On each run, specloop checks the files at the
base commit:

1. Every built-in toolchain whose `detect` matches. `typescript-vitest` looks for a `package.json`
   at the project's root.
2. **One match:** use it.
3. **Several matches**, such as a Python service with a `package.json` for its tooling: the
   feature's plan decides. Spec Kit's plan has a Technical Context section with the language and
   the testing framework ("Language/Version: Python 3.12", "Testing: pytest"). If the plan doesn't
   settle it, the run is refused and asks you to set `toolchain`.
4. **No match:** if the project has no files besides its specs, it's a new project, and the run is
   refused with a pointer to setup. Otherwise the run is refused and asks you to set `toolchain`
   or define a custom one.

A refused run is never created: `POST /runs` answers `400` with the reason, as it does for other
problems with the request. Phase A does steps 1, 2 and the plain refusals. Reading the plan comes
with phase B, when there is a second toolchain to choose, and the pointer to setup with phase C.

The plan is also checked when there's one match. A plan that says Python for a repo detected as
TypeScript gets a validator warning. The repo's files win, because they're what will actually run.
The run records the toolchain it used (`RunMeta.toolchain`), and the dashboard shows it.

A repo with two stacks, such as a TypeScript frontend and a Python backend, is registered as two
projects, one per folder. Phase 3b already applies a run to a project that's a folder inside a
repository.

### New projects: setup

A new project is a git repository with Spec Kit's files and nothing that builds or tests yet.
Setup turns it into a project that feature runs work on:

1. **You ask for it:** `POST /projects/:project/setup`, or **Set up the project** in the
   dashboard. The dashboard offers it when a run would be refused because no toolchain matches.
2. **The stack:** the project's `toolchain` setting if it names a built-in, else the plan's
   Technical Context of the feature you start from. If neither names a stack specloop has a
   starter for, setup says so and stops.
3. **Starter files**, from the toolchain's `starter`:
   - `typescript-vitest`: `package.json` (ES modules, with `vitest`, `typescript` and `@types/node`
     as dev dependencies), `tsconfig.json`, `vitest.config.ts`, `.gitignore`
   - `python-pytest`: `pyproject.toml` (with `pytest` in a dev dependency group), `.python-version`,
     an empty package under `src/`, `.gitignore`
4. **The lockfile:** the starter's lock command (`npm install`, `uv lock`) runs in an install
   container with network access, as installs do today. No agent is involved, and the packages
   are the starter's fixed list, not something a model chose.
5. **A commit on a new branch**, `specloop/setup`, through the same git plumbing as applying a
   run. Its parent is `HEAD`. If the repository has no commits yet, it's the first commit. Your
   working tree isn't touched.

After you merge the branch, the project has a base commit that installs and runs its (empty)
suite, and every feature runs in project mode. Setup makes no model calls, so it costs nothing
but the install.

**Why not let an agent set the project up?** Setup is the one step that needs network access, to
create the lockfile. If a model chose what to install there, a model's choice would run with
network access, which is the thing the sandbox exists to prevent. The starters are small and
fixed, so a template does the job.

### Dependencies a feature needs

A new project's features will need packages, such as a web framework or a validation library.
Phase 3 leaves "adding dependencies" for later: the builder can't edit manifests, so today you add
the package yourself, commit, then run. With setup, that's the first thing a new project runs
into, so it gets a phase here:

- The plan lists new packages in a **New dependencies** list, one per line, with a version range.
  For example: `- zod ^3.23`, `- fastapi >=0.115`.
- Before any agent starts, the install container adds them with the toolchain's add command
  (`npm install zod@^3.23`, `uv add 'fastapi>=0.115'`), with network access.
- The changed manifest and lockfile become part of the run's diff, so you see and review them
  with the code. The builder still can't change either.

The packages come from the plan, which you wrote or reviewed, not from a model during the run. A
plan that names packages nobody added is a validator warning ("Primary Dependencies names zod,
which isn't installed") until this phase is built.

### What doesn't change

- **Isolation.** The builder never sees the acceptance tests, and no agent command has network
  access. Only installs and setup do, and no agent is involved in either.
- **The loop.** Red check, verify, regressions, feedback, patch and apply work the same for every
  toolchain.
- **Both backends.** The `api` and `claude-code` backends get the same tools and the toolchain's
  prompts. The tools are the same `fileTools`, so nothing in the Claude Code backend changes.
- **Empty mode and the eval results.** Empty mode stays TypeScript, and TypeScript runs in project
  mode produce the same prompts and results as before.

### Go, later

Go is the hard case for the interface, so it's sketched here to check the interface fits, not to
build yet:

- **Compile errors fail a whole package.** One broken acceptance test would turn every clause in
  the feature into an error. So each clause gets its own package:
  `tests/acceptance/<feature>/us1_as2/acceptance_test.go`.
- **Missing code** is `undefined: pkg.Name` (a name qualified by a package), and
  `no required module provides package`. An unqualified `undefined: x` is a broken test.
- **Offline:** the module cache is installed into the workspace and mounted read-only, with
  `GOFLAGS=-mod=readonly` and `GOPROXY=off`. The build cache goes in `/tmp`, which needs a larger
  tmpfs than today's 256 MB.
- **Results:** `go test -json`. It's a stream of events, not JUnit XML, so it gets its own parser
  in core rather than needing gotestsum in the image.

## Settings

Changes to project settings in project mode. Empty mode keeps `toolchain: "typescript-vitest"`.

| Setting | Sets | Default |
|---|---|---|
| `toolchain` | `auto`, a built-in name (`typescript-vitest`, `python-pytest`), or a custom toolchain object | `auto` in project mode |
| `python` | Python version for the sandbox, or `auto` (`.python-version`, else 3.12) | `auto` |
| `node` | Unchanged: Node major version, or `auto` | `auto` |

`checks`, `exclude`, `protect`, `acceptanceDir` and `suiteTimeoutSec` keep their meaning for every
toolchain. A project's `protect` adds to its toolchain's list.

## Code changes

Phase A, built:

- `packages/core/src/results.ts`: `TestReport`, `fromVitestJson`, clause ID matching.
  `packages/core/src/junit.ts`: `fromJUnitXml`, with `saxes` as the XML parser.
- `packages/agents/src/toolchains/`: `project-toolchain.ts` (the interface), `typescript-vitest.ts`
  and `detect.ts`. `project.ts` keeps what is the same in every language.
- `packages/sandbox/src/deps.ts`: `DepsRecipe`, with `nodeDeps` as the first one.
  `executors.ts`: `env`, for each toolchain's environment.
- `apps/server`: `toolchain: "auto"`, and `RunMeta.toolchain`. `apps/web` shows both.

Still to do:

- `packages/agents/src/toolchains/`:
  - `python-pytest.ts`
  - `custom.ts`, which builds a toolchain from the settings object
  - the check against the plan's Technical Context, in `detect.ts`
- `packages/sandbox/src/deps.ts`: the cache key adds the install command
- `apps/server/src/projects.ts`: `toolchain` also accepts a custom object, checked with zod at
  startup. Plus the `python` setting.
- `apps/server/src/runner.ts`: `setup(project, feature)`
- `apps/server/src/app.ts`:
  - `POST /projects/:project/setup`
  - `GET /projects/:project` reports the detected toolchain, or why none matched
- `apps/web`: the **Set up the project** button.
- `packages/sandbox/docker/`: unchanged. Project mode already uses public images.

## Phases

1. **A: one interface, no change in behaviour.** Built.
   - `ProjectToolchain`, `TestReport`, the JUnit parser and the wider clause ID matching
   - `typescript-vitest` moved behind the interface
   - `toolchain: "auto"`, which finds TypeScript only at this point

   [What phase A settled](#what-phase-a-settled) covers how it was checked.
2. **B: Python, and custom toolchains.** `python-pytest` with uv, Poetry and requirements files,
   plus the custom toolchain object.
3. **C: setup for new projects.** Starters for both built-ins, the endpoint and the button.
4. **D: dependencies from the plan.** The **New dependencies** list, installed before the agents
   start.
5. **Later:** `typescript-jest` (small: jest's JSON report has the same shape as vitest's), then Go,
   then other built-ins as people need them. Each comes with eval cases.

### What phase A settled

- **The self-test doesn't cover project mode.** It runs the eval cases, which start from an empty
  `src/`. So the check was a recording instead: a scripted project run at a repo's root and in a
  monorepo package, on `main` and after the move. The prompts, tool definitions, commands, events,
  saved files, results, dependency cache key and Docker arguments were byte-identical.
- **Differences outside that recording.** When the builder is refused a protected file, the message
  names the group the file is in. In a list of failing tests, files that failed to load come first.
  More spellings of a clause ID match.
- **The JUnit parser was tested on real reports from Jest and vitest**, plus a few small written
  ones. It hasn't read a real pytest or Maven report yet. Phase B adds those.

For phase B:

- pytest's failure text quotes the test's source, so only the `message` attribute may reach the
  builder. That attribute can also name the asserted call (`where 5 = clamp(5, 0, 3)`). Check on a
  real report how much of the test it shows, and cut it if needed.
- Jest's JUnit report leaves out files that fail to load. A Jest toolchain should read its JSON
  report.
- The dependency cache key must include the install command, because a custom toolchain can change it.
- The test agent's project prompt says "with relative imports from the test file's folder", which is
  JavaScript-specific and belongs in the toolchain's prompts.

## Measuring it

Free first, then small, with your approval for any paid run:

- **Free, phase A (done):** a recorded project run before and after the move, see
  [what phase A settled](#what-phase-a-settled).
- **Free, phase B:** a Python seed repo with a scripted run through the whole loop, in the local
  sandbox and in Docker: the red check, a regression, a passed run and a patch. `check-cases` runs
  on the new Python cases: each reference solution passes, each reference test fails without code,
  and each mutant is caught.
- **New cases:** three of today's cases (`01-slugify`, `02-roman-numerals`, `06-csv`) ported to
  Python, each starting from the `python-pytest` starter. Later, a Python version of phase 3's
  five existing-repo cases.
- **Small paid runs:** the three Python cases, one rep each.
  - On the `api` backend: roughly $0.60, at the TypeScript eval's median of $0.19 per run. Python
    may cost more.
  - On the `claude-code` backend: on your subscription, no API credit.

## Open questions

1. **Which Python installers in phase B?** Recommended: uv, Poetry and pinned requirements
   files. Pipenv and conda can be custom toolchains.
2. **Where should Python acceptance tests go?** Recommended: `tests/acceptance/`, the same default
   as TypeScript, so `acceptanceDir` means one thing everywhere.
3. **Private package indexes.** Same as phase 3's open question for `.npmrc`. `pip.conf` and uv's
   index credentials need a way into the install container only.
4. **Should setup also write a constitution?** Spec Kit's `/speckit.constitution` already does
   this, and you should write it yourself. Recommended: no.
5. **Should the plan pick the toolchain for an existing repo?** Recommended: no. The repo's files
   decide, and the plan only breaks a tie. A plan can be wrong about the repo. The repo can't be.
