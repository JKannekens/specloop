# Design: any language, and new projects

Status: proposal. Builds on [build on existing code](existing-code.md) (projects phase 3), which
is built. Nothing here is built yet.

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
assumes Node and vitest:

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

`ProjectLayout` builds its toolchain from `typescriptVitest` today and overrides parts of it. It
takes a `ProjectToolchain` instead, and everything in the table above moves into one:

```ts
/** A language and test runner, for runs on a project's code. */
export interface ProjectToolchain {
  readonly name: string;
  /** For `auto`: whether the project's files at the base commit look like this toolchain's. */
  detect(files: readonly string[]): boolean;
  /** The image every command runs in, e.g. node:22-bookworm-slim or python:3.12-slim-bookworm. */
  image(base: BaseFiles): Promise<string>;
  /** Installs dependencies, with network access, before any agent starts. Undefined: nothing to install. */
  install(files: readonly string[]): InstallPlan | undefined;
  /** What the install leaves in the workspace: cached, then mounted read-only (node_modules, .venv). */
  envFolders: readonly string[];
  /** Folders inside envFolders that commands write to while they run (.vite, .vite-temp). */
  scratch: readonly string[];
  /** Extra environment for every command, e.g. PYTHONDONTWRITEBYTECODE=1. */
  env: Readonly<Record<string, string>>;
  tests: {
    /** The project's own test files and test infrastructure: the suite, and protected. */
    isTestFile(path: string): boolean;
    /** Where a clause's acceptance test goes, under the feature's acceptance folder. */
    acceptanceFile(featureDir: string, featureId: string, clauseId: string): string;
    /** Commands for verify: one that runs both, or the suite and the acceptance folder separately. */
    verify(acceptanceDir: string, only: "acceptance" | "all"): TestCommand[];
    /** A load error that only says a module the feature adds doesn't exist yet. */
    missingSource: RegExp;
  };
  /** Paths the builder can't change, besides the acceptance folder and specloop's own. */
  protect: readonly string[];
  /** The builder's named checks when the project sets none. */
  defaultChecks(base: BaseFiles): Record<string, string>;
  prompts: ToolchainPrompts;
  /** Starter files for a new project (setup). Custom toolchains have none. */
  starter?: Starter;
}

interface TestCommand {
  run: string;
  /** Where the command writes its report, relative to the workspace. May be a glob (Maven writes one file per class). */
  report: string;
  format: "vitest-json" | "junit-xml";
}
```

- `ProjectLayout` keeps everything that doesn't depend on the language: the scopes, the baseline,
  regressions, the red check, verify, feedback and the patch.
- `typescript-vitest` becomes the first `ProjectToolchain`. It keeps its wrapper config, its JSON
  report and its prompts, so its runs are identical to today. The self-test checks that.
- The `Toolchain` interface for empty mode stays as it is.

### Test results in one shape

`mapResults` and `suiteResults` read a `VitestReport` today. They read a runner-neutral report
instead, and each format has a parser:

```ts
export interface TestReport {
  /** Files that failed to load: a syntax error, a failed import, a compile error. */
  loadErrors: { file: string; message: string }[];
  tests: { file: string; name: string; status: "passed" | "failed" | "skipped"; message?: string }[];
}
```

- `fromVitestJson` gives today's results exactly.
- `fromJUnitXml` reads `<testcase>` elements. The `classname` and `name` make up the test's name.
  `<failure>` and `<error>` mean failed, and `<skipped>` means skipped. A file that fails to load
  shows up differently per runner. pytest, for example, reports it as a test case whose `<error>`
  names the file. Each toolchain says how to recognise one, so it counts as a load error, like
  vitest's empty file results today. Several report files are merged.

**Clause IDs.** Matching ignores case, and accepts `-`, `_` or nothing between the parts:
`US1-AS2`, `US1_AS2`, `us1_as2` and `US1AS2` are all `US1-AS2`. Boundaries are "not a letter or
digit", not `\b`, so `test_US1_AS2_redirects` matches. The prompts still tell the test agent to
start each test name with the clause ID, written in the form the language allows.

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

1. Every built-in toolchain whose `detect` matches.
2. **One match:** use it.
3. **Several matches**, such as a Python service with a `package.json` for its tooling: the
   feature's plan decides. Spec Kit's plan has a Technical Context section with the language and
   the testing framework ("Language/Version: Python 3.12", "Testing: pytest"). If the plan doesn't
   settle it, the run is blocked and asks you to set `toolchain`.
4. **No match:** if the project has no files besides its specs, it's a new project, and the run is
   blocked with a pointer to setup. Otherwise the run is blocked and asks you to set `toolchain`
   or define a custom one.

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
   dashboard. The dashboard offers it when a run would be blocked because no toolchain matches.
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

- `packages/core/src/results.ts`:
  - `TestReport`, `fromVitestJson`, `fromJUnitXml`
  - `mapResults` takes a `TestReport`
  - clause ID matching per [Test results in one shape](#test-results-in-one-shape)

  `fromJUnitXml` needs an XML parser, a small dependency.
- `packages/agents/src/project.ts`: `ProjectLayout` takes a `ProjectToolchain`. The vitest parts
  move to `packages/agents/src/toolchains/typescript-vitest.ts`: `wrapperConfig`, `runVitest`,
  `TEST_FILE`, `MISSING_MODULE`, the TypeScript entries of `PROTECTED` and `defaultChecks`.
- `packages/agents/src/toolchains/`: new modules:
  - `python-pytest.ts`
  - `custom.ts`, which builds a toolchain from the settings object
  - `detect.ts`, for `auto` and the check against the plan's Technical Context
- `packages/sandbox/src/deps.ts`:
  - `installPlan` and `nodeModulesFolders` move into the toolchains
  - `Deps.paths` becomes the toolchain's `envFolders`
  - `depsScratch` uses the toolchain's `scratch`
  - the cache key adds the toolchain's name
- `packages/sandbox/src/executors.ts`: `DockerOptions.env`, for each toolchain's environment.
- `apps/server/src/projects.ts`: `toolchain` accepts `auto`, the built-in names, and a custom
  object, checked with zod at startup. Plus the `python` setting.
- `apps/server/src/runner.ts`:
  - detect the toolchain per run, and record it in `RunMeta.toolchain`
  - the image comes from the toolchain
  - `setup(project, feature)`
- `apps/server/src/app.ts`:
  - `POST /projects/:project/setup`
  - `GET /projects/:project` reports the detected toolchain, or why none matched
- `apps/web`: the toolchain on the project and run pages, and the **Set up the project** button.
- `packages/sandbox/docker/`: unchanged. Project mode already uses public images.

## Phases

1. **A: one interface, no change in behaviour.**
   - `ProjectToolchain`, `TestReport`, the JUnit parser and the wider clause ID matching
   - `typescript-vitest` moved behind the interface
   - `toolchain: "auto"`, which finds TypeScript only at this point

   The self-test shows TypeScript project runs are unchanged.
2. **B: Python, and custom toolchains.** `python-pytest` with uv, Poetry and requirements files,
   plus the custom toolchain object.
3. **C: setup for new projects.** Starters for both built-ins, the endpoint and the button.
4. **D: dependencies from the plan.** The **New dependencies** list, installed before the agents
   start.
5. **Later:** `typescript-jest` (small: jest's JSON report has the same shape as vitest's), then Go,
   then other built-ins as people need them. Each comes with eval cases.

## Measuring it

Free first, then small, with your approval for any paid run:

- **Free, phase A:** the self-test runs TypeScript project mode with scripted models before and
  after the move, and the events must match. Parser tests use JUnit files saved from real pytest,
  Maven and Jest runs.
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
