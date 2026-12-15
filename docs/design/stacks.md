# Design: any language, and new projects

Status: phases A, B1 and B2 are built, the rest is a proposal. Builds on
[build on existing code](existing-code.md) (projects phase 3), which is built. Sections that those
phases built describe the code as it is. What they settled is under [phases](#phases). To use it, see
[the guide](../toolchains.md).

Changed after phase A: the first version had a hand-written toolchain per language, starting with
Python, and a settings object you'd fill in for anything else. Now Claude works the toolchain out
from the repo, and specloop proves it before using it.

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

- **You don't define a project's language.** For a project specloop has no built-in for, Claude
  reads the repo and works out the toolchain: the image, how to install, how to run the tests, and
  which files the builder can't touch. You don't write it, and specloop needs no change per language.
- **specloop proves it before using it.** It installs the project, runs the existing suite, and runs
  four small sample tests whose results it knows in advance. A toolchain that can't tell a passing
  test from a failing one is never used.
- **You approve one thing: the install.** It's the only step with network access, so the image and
  the install command run only after you've seen them. Everything else runs without a network.
- **Once per project.** The toolchain is saved and reused, with no model call on later runs.
- **TypeScript with vitest stays built in.** It needs no search and no approval, and its runs don't
  change.
- **One common report format: JUnit XML.** pytest, Maven, Gradle, cargo-nextest, RSpec (with a
  formatter) and Go (through gotestsum) can all write it. vitest and Jest use their JSON reports.
- **Clause IDs match however a language spells them.** `US1-AS2`, `US1_AS2` and `us1_as2` all mean
  the same clause.
- **Agents still never have network access.**
- **New projects work the same way.** Claude also proposes the starter files for the stack your plan
  names. After your approval they're tried the same way, then committed to a new branch.
- **Empty mode stays TypeScript only.** It exists for the eval set's self-contained cases, and the
  published results describe it.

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
  /** Whose tests it runs: the project's own, the feature's acceptance tests, or both at once. */
  covers: "suite" | "acceptance" | "all";
  run: string;
  /** The report the command writes, relative to the project's root. May be a glob. */
  report: string;
  /** `output` is what the command printed, for what a report leaves out. */
  parse(report: string, output: string): TestReport;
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
  for a set of files, which files decide what gets installed, the folders the install leaves
  (`node_modules`, `.venv`) and the folders inside them that tools write to.
- The `Toolchain` interface for empty mode stays as it is.

### Test results in one shape

`mapResults` and `suiteResults` read a runner-neutral report, and each format has a parser:

```ts
export interface TestReport {
  /** Files that failed to load: a syntax error, a failed import, a compile error. */
  loadErrors: { file: string; message: string; /** All of it, for the test agent only. */ output?: string }[];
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
  none, or when it just says "Failed", as Go's reports do. Some runners quote the test's source in the
  text, and the builder must not see the acceptance tests.

**Clause IDs.** Matching ignores case, and accepts `-`, `_` or nothing between the parts:
`US1-AS2`, `US1_AS2`, `us1_as2` and `US1AS2` are all `US1-AS2`. An ID can't touch another letter or
digit, with one exception for names like `US1_AS2Test` and `testUS1AS2`. So `test_US1_AS2_redirects`
matches, which `\b` would miss. The short forms (`FR`, `NFR`, `SC`, `EC`) need the separator:
`EC-2` and `EC_2` are clauses, but `EC2` is more likely the AWS service. The prompts still tell the
test agent to start each test name with the clause ID, written in the form the language allows.

### Which toolchain a run uses

With `toolchain: "auto"`, the default in project mode:

1. **The project's saved toolchain**, if it has one.
2. **`typescript-vitest`**, if the project uses vitest: a `package.json`, at the root or in the
   acceptance tests' package, that lists it.
3. **Otherwise the run is refused**, and the project page offers **Find the toolchain**. Finding costs
   model usage, so a run never starts it by itself.

A refused run is never created: `POST /runs` answers `400` with the reason, as it does for other
problems with the request. The run records the toolchain it used (`RunMeta.toolchain`), and the
dashboard shows it.

A repo with two stacks, such as a TypeScript frontend and a Python backend, is registered as two
projects, one per folder. Phase 3b already applies a run to a project that's a folder inside a
repository.

### What a toolchain says

A found toolchain is data, not code. This is one for a Python project with uv and pytest. CI tries
[it](../../packages/agents/test/fixtures/stacks/python-uv/toolchain.json) and six others:

```json
{
  "name": "python-pytest",
  "image": "python:3.12-slim-bookworm",
  "install": {
    "command": "pip install --quiet --user uv==0.5.11 && python -m uv sync --frozen",
    "inputs": ["pyproject.toml", "uv.lock"],
    "folders": [".venv"]
  },
  "env": { "PYTHONDONTWRITEBYTECODE": "1" },
  "suite": {
    "run": ".venv/bin/python -m pytest -p no:cacheprovider -o junit_family=xunit1 --junitxml=.specloop/suite.xml",
    "report": ".specloop/suite.xml"
  },
  "acceptance": {
    "run": ".venv/bin/python -m pytest -p no:cacheprovider -o junit_family=xunit1 --junitxml=.specloop/acceptance.xml {dir}",
    "report": ".specloop/acceptance.xml"
  },
  "format": "junit-xml",
  "acceptanceFile": "test_{feature}_{clause}.py",
  "testFiles": ["**/test_*.py", "**/*_test.py", "**/conftest.py"],
  "protect": ["pytest.ini", "tox.ini", "setup.cfg", "**/conftest.py"],
  "loadError": "collection failure",
  "missingCode": "ModuleNotFoundError: No module named|ImportError: cannot import name",
  "checks": { "test": ".venv/bin/python -m pytest -q -p no:cacheprovider" },
  "prompts": {
    "language": "Python 3.12 with type hints. The package is in src/shop.",
    "testFramework": "pytest, with plain assert."
  },
  "samples": { "passes": "…", "fails": "…", "missingCode": "…", "broken": "…" }
}
```

- **Placeholders.** `{dir}` is the feature's acceptance folder, and `acceptanceFile` is a path in it.
  `{feature}` and `{clause}` are the IDs as valid identifiers, because file names often become
  module or class names. Other characters become `_`, and an ID that starts with a digit gets an `f`
  in front: `003-export-csv` is `f003_export_csv`, and `US1-AS2` is `US1_AS2`.
- **Two test commands.** The suite runs exactly as the project configures it. The acceptance tests
  run separately, so nothing has to edit the project's test config to add their folder.
- **`format`** is `junit-xml` or `jest-json` (vitest's JSON report has the same shape). `report` may
  be a glob, for runners that write one file per class.
- **`inputs`** are the files that decide what gets installed. They're part of the dependency cache
  key, with the install command and the image. The agent must say which of them pins the versions: a
  lockfile, or a manifest with exact versions (`pinnedBy`). If nothing does, it can't propose an install, as a
  `package.json` without a lockfile blocks a run today. specloop can't check that for every
  language, so the approval screen names the file.
- **`folders`** are what the install leaves. They're cached and mounted read-only. `scratch` (not
  needed here) lists folders inside them that tools must write to.
- **Always protected**, whatever the proposal says: `inputs`, `testFiles` that exist at the commit,
  and a fixed list of well-known manifest and test config names, such as `pom.xml`, `go.mod` and
  `conftest.py`.

`packages/agents` turns this object into a `ProjectToolchain` (`describedToolchain`), so the run loop
sees no difference between a found toolchain and the built-in one. [The guide](../toolchains.md#fields)
lists every field.

### Finding a toolchain

You start it with **Find the toolchain** on the project page, or `POST
/projects/:project/toolchain/find`.

**1. Read.** An agent gets the project's files at `HEAD`, with the same exclusions as a run, and can
only list, read and search them. It looks where a new developer would: the README, the CI
config, the manifests and the existing tests. It has no shell and no network. It ends by calling
`propose_toolchain`, or `cannot_propose` with the reason, such as "no test runner in this project".
It runs on the project's `backend` and `model`, for at most 500,000 tokens over the whole search, or
the project's `tokenBudget` if that's lower. A proposal with a mistake that shows without running it,
such as a file the project doesn't have, goes straight back to the agent.

**2. Approve.** You see the image, the install command, and the files it's based on, such as the CI
step that installs the project the same way. Below that are the test commands and the protected
files. Nothing from the proposal has run yet. You approve the image and the install command exactly
as shown. If either one changes later, specloop asks again. Waiting for you doesn't hold up runs, and
it survives a restart of the server.

**3. Try.** specloop checks the proposal, with no model involved:

| Check | Passes when |
|---|---|
| Install | it succeeds in the install container and leaves the folders it names |
| Suite | it writes a report, and at least one test passes, or the project has no tests |
| Test files | every file the suite's report names matches `testFiles` |
| Sample that passes (it imports the project's code) | it comes back as passed, under its clause ID |
| Sample that fails | it comes back as failed, and what the builder would be told doesn't quote the test |
| Sample that uses a module that doesn't exist | it fails, and a load error matches `missingCode` |
| Sample with a syntax error | it comes back as an error that does **not** match `missingCode` |

The samples are short tests Claude writes in the project's framework, as part of the proposal. They
use a made-up feature and real clause IDs, and run through the real acceptance command. They catch
the mistakes that would make a run's result worthless: a command that hides failures, a report
that's never written, a naming form that loses the clause ID. The failing sample has a marker in a
comment on the line that fails. If the marker shows up in the builder's feedback, the check fails.

**4. Fix.** When a check fails, the same agent gets the output and proposes again, up to three
times. A change to the test commands, patterns or samples is tried right away, because those run
without a network. A change to the image or the install command goes back to step 2, unless you
approved the same pair for this project before. When the third repair fails too, you get the last
output and can finish the toolchain by hand.

**5. Save.** The toolchain is saved in `.specloop/toolchains/<project>.json`, next to the projects
file and outside your project. It records the commit, the image's digest, the results and what you
approved. Runs use that digest, so a tag that moves doesn't change a project's sandbox.

**When it stops fitting.** Every run already installs the project and runs its suite before any
agent starts, and stops when that doesn't work. With a found toolchain, the run page then says so and
links to the project, where you can find it again. A saved toolchain never changes by itself, and it
stays in use until a new one passes every check.

**Writing it yourself.** The same object works as `toolchain` in `projects.json`. It goes before a
saved one and needs no model. `samples` is optional there. With samples, **Try** runs the same checks.

### Why the install needs your approval

Until now, nothing a model chose ran with network access. Claude working out the install changes
that, because an install has to download packages. The risk is a bad command, through a mistake or
because a file in the repo talked the agent into it. What limits it:

- **You see the exact command and image first**, and any change comes back to you. An image that
  isn't one of Docker's official ones is marked.
- **The install container holds only the project's files at the commit**, without `.env*`, keys and
  `.npmrc`, and none of your environment variables or credentials.
- **It's one step, before any run.** The agents that write tests and code still have no network, and
  can't change the toolchain. Neither can the builder's patch: the file isn't in your project.
- **Docker only.** In the local sandbox, installs run directly on your machine. specloop won't run a
  command a model wrote there, so finding a toolchain needs `SPECLOOP_SANDBOX=docker`. A toolchain
  you wrote yourself works in both.

What the checks can't prove is that the protected list is complete. If Claude misses a test config
file that isn't on the fixed list, the builder could loosen it. The list is on the approval screen
for that reason, and the project's `protect` setting adds to it.

### What the builder is told

The builder must never see the acceptance tests, but other runners quote them more than vitest does.
pytest prints the failing lines, and compilers print the line that doesn't compile. Two rules,
for every toolchain:

- **Acceptance test lines are removed.** Before a message goes to the builder, specloop drops every
  line that contains a line from an acceptance test file (trimmed, 8 characters or more). specloop
  has those files, so this doesn't depend on the runner.
- **The test agent sees the full output** of a test that doesn't load, because it wrote that test and
  has to repair it.

Part of a line can still get through, such as pytest's `where 5 = clamp(5, 0, 3)`. That tells the
builder which call failed. It doesn't show the rest of the test, and it's close to what vitest's
`expected 5 to be 3` gives away today.

### New projects

A new project is a git repository with Spec Kit's files and nothing that builds or tests yet. It
gets a toolchain the same way, with starter files added:

1. **You pick a feature to start from.** Its plan names the stack. Spec Kit's plan has a Technical
   Context section for that ("Language/Version: Python 3.12", "Testing: pytest"). If it doesn't name
   one, specloop says so and stops.
2. **Claude proposes** a toolchain, the starter files (a manifest, a test config, an empty package,
   `.gitignore`) and the command that creates the lockfile.
3. **You approve** the image, the packages in the manifest, and the lock and install commands.
4. **specloop tries it** as above. The suite is empty, so the samples do the proving.
5. **A commit on a new branch**, `specloop/setup`, through the same git plumbing as applying a run.
   It holds the starter files and the lockfile, not the samples. If the repository has no commits
   yet, it's the first one. Your working tree isn't touched.

After you merge the branch, every feature runs in project mode.

An earlier version of this design used fixed templates here, so that no model choice ran with
network access. That meant one template per language, which is the limit this design removes. The
approval step does the same job.

### Dependencies a feature needs

A new project's features will need packages, such as a web framework or a validation library. The
builder can't edit manifests, so today you add the package yourself, commit, then run:

- The plan lists new packages in a **New dependencies** list, one per line, with a version range.
  For example: `- zod ^3.23`, `- fastapi >=0.115`.
- Before any agent starts, the install container adds them with the toolchain's `add` command
  (`npm install {packages}`, `python -m uv add {packages}`). You approved that command with the rest
  of the toolchain. Package names are checked against a strict pattern and quoted, so a plan can't
  add shell commands.
- The changed manifest and lockfile become part of the run's diff, so you review them with the code.
  The builder still can't change either.

The packages come from the plan, which you wrote or reviewed, not from a model during the run.

### What doesn't change

- **Isolation.** The builder never sees the acceptance tests, and no agent has network access.
- **The loop.** Red check, verify, regressions, feedback, patch and apply work the same for every
  toolchain.
- **Both backends.** The `api` and `claude-code` backends get the same tools and the toolchain's
  prompts. The finding agent uses the same read tools, so it works on both.
- **Empty mode and the eval results.** Empty mode stays TypeScript, and TypeScript runs in project
  mode give the same prompts and results as before.

### What it won't handle

- **Tests that need a service**, such as a database or a browser. The sandbox has no network, so
  those tests fail at the base commit and aren't checked later, as today. If no test passes, the
  try fails and says why.
- **System packages.** Commands don't run as root, so `apt-get` doesn't work. The image must already
  have what the project needs.
- **Private package indexes.** The install gets no credentials
  ([open question 3](#open-questions)).
- **Other operating systems.** Projects that only build on Windows or macOS, such as iOS apps, can't
  run in a Linux container.
- **Compiled languages, partly.** One acceptance test that doesn't compile can take the others in its
  package down with it, so every clause shows as an error. Where the language allows it,
  `acceptanceFile` gives each clause its own package: `{clause}/acceptance_test.go` for Go.

## Settings

Changes to project settings in project mode. Empty mode keeps `toolchain: "typescript-vitest"`.

| Setting | Sets | Default |
|---|---|---|
| `toolchain` | `auto`, `typescript-vitest`, or a toolchain object you wrote | `auto` in project mode |
| `node` | Unchanged, for `typescript-vitest` only: Node major version, or `auto` | `auto` |

`checks`, `exclude`, `protect`, `acceptanceDir` and `suiteTimeoutSec` keep their meaning for every
toolchain. A project's `checks` replace its toolchain's, and its `protect` adds to the toolchain's
list.

## Code changes

Phase A, built:

- `packages/core/src/results.ts`: `TestReport`, `fromVitestJson`, clause ID matching.
  `packages/core/src/junit.ts`: `fromJUnitXml`, with `saxes` as the XML parser.
- `packages/agents/src/toolchains/`: `project-toolchain.ts` (the interface), `typescript-vitest.ts`
  and `detect.ts`. `project.ts` keeps what is the same in every language.
- `packages/sandbox/src/deps.ts`: `DepsRecipe`, with `nodeDeps` as the first one.
  `executors.ts`: `env`, for each toolchain's environment.
- `apps/server`: `toolchain: "auto"`, and `RunMeta.toolchain`. `apps/web` shows both.

Phase B1, built:

- `packages/agents/src/toolchains/`: `described.ts` (the object, checked with zod, as a
  `ProjectToolchain`) and `try.ts` (the checks and the samples). `detect.ts` looks for vitest in
  `package.json`.
- `packages/agents/src/project.ts`: results by command instead of by file name.
  `hidden-lines.ts`: test lines removed from what the builder gets.
- `packages/core`: a load error's full text, for the test agent.
- `packages/sandbox/src/deps.ts`: the install command in the cache key, and more than one folder.
- `apps/server`: `toolchain` as an object, `GET /projects/:project/toolchain` and `POST` to `/try`
  under it, in the same queue as runs. `apps/web`: the toolchain on the project page, with **Try**.

Phase B2, built:

- `packages/agents/src/toolchains/find.ts`: the agent, its prompt, `propose_toolchain` and
  `cannot_propose`.
- `packages/sandbox/src/images.ts`: an image's digest, and whether it's an official one.
  `workspace.ts`: no path goes through a symlink.
- `apps/server/src/toolchains.ts`: which toolchain a project uses, the saved ones, and the steps of a
  search. `POST` to `/find`, `/approve` and `/stop` under `/projects/:project/toolchain`. Approving
  names the proposal you saw, so a newer one can't be approved by accident.
- `apps/web/src/pages/toolchain.tsx`: **Find the toolchain**, the approval and the progress.

## Phases

1. **A: one interface, no change in behaviour.** Built.
   - `ProjectToolchain`, `TestReport`, the JUnit parser and the wider clause ID matching
   - `typescript-vitest` moved behind the interface
   - `toolchain: "auto"`, which finds TypeScript only at this point

   [What phase A settled](#what-phase-a-settled) covers how it was checked.
2. **B1: toolchains as data, and the checks that prove them.** Built. The object, **Try**, the samples,
   and removing test lines from feedback. No model is involved, so all of it was tested for free. At
   this point you can use any language by writing the object yourself.
   [What phase B1 settled](#what-phase-b1-settled) has the details.
3. **B2: Claude finds the toolchain.** Built. The agent, the approval, the fixing rounds, the saved file
   and the dashboard. From here you point specloop at a repo and define nothing. Claude has
   found one toolchain for real, so how often it does isn't known yet (see
   [measuring it](#measuring-it)). [What phase B2 settled](#what-phase-b2-settled) has the details.
4. **C: new projects.** The starter files and the `specloop/setup` branch.
5. **D: dependencies from the plan.** The **New dependencies** list, installed before the agents
   start.

### What phase A settled

- **The self-test doesn't cover project mode.** It runs the eval cases, which start from an empty
  `src/`. So the check was a recording instead: a scripted project run at a repo's root and in a
  monorepo package, on `main` and after the move. The prompts, tool definitions, commands, events,
  saved files, results, dependency cache key and Docker arguments were byte-identical.
- **Differences outside that recording.** When the builder is refused a protected file, the message
  names the group the file is in. In a list of failing tests, files that failed to load come first.
  More spellings of a clause ID match.
- **The JUnit parser was tested on real reports from Jest and vitest**, plus a few small written
  ones. Phase B1 added the rest.

### What phase B1 settled

- **Seven seed projects prove it.** CI's Docker job tries Python with uv, Python with pinned
  requirements, Go, Java with Maven, PHP with Composer, TypeScript with Jest, and Node's own test
  runner. A scripted agent also builds a feature in the Python one.
- **Node's own runner is the seed that runs without Docker.** It needs nothing installed, so the
  ordinary tests use it: twelve wrong descriptions that **Try** must reject, and a whole run with a
  repair, a regression and a passed build.
- **Results go by command, not by file name.** Everything the acceptance command reports is the
  feature's. So that command has to run those tests only, and **Try** checks that.
- **The suite runs before the acceptance tests are copied in.** In a compiled language, an acceptance
  test that doesn't compile yet would otherwise stop the project's own tests too.
- **Some reports leave out files that don't load.** Go's does for a syntax error, and Maven writes no
  report at all when a test doesn't compile. The reason is then taken from the lines of the output
  that name the clause's file.
- **`missingCode` is required**, and `acceptanceDir` is part of the object, because Maven only compiles
  tests under `src/test/java`.
- **Go's build cache** starts as a copy of the one the install filled, in the project's folder. It has to
  be writable, and `/tmp` doesn't allow running the programs Go builds there.
- **`auto` finds vitest by name** in `package.json`, so a Jest project isn't taken for a vitest one.
- **The last try is kept in memory.** Saving it belongs with the saved toolchains in B2, and so do images
  by digest.
- **TypeScript runs are unchanged**: the phase A recording still matches.

### What phase B2 settled

- **At most four proposals**: the first one and three repairs.
- **The agent starts fresh for a repair.** It gets its last proposal and the output of the checks that
  failed, not the conversation before it. That works the same on both backends, and after a wait for
  your approval or a restart.
- **Approvals are remembered per project**, as the exact image and install command. A repair that goes
  back to a pair you approved doesn't ask again.
- **An image that doesn't exist is Claude's to repair. Docker that stops isn't**: the proposal then waits
  for your approval again, and no repair is used up.
- **A folder symlink in a repo led out of the workspace.** An agent could read and write through it, in
  runs too. `Workspace` now refuses every path that is a symlink or goes through one.
- **Only the dashboard's origin can send a `POST` from a browser.** Browsers let any website send one
  without a body, without seeing the answer. That would now be enough to start a search, which costs
  model usage. Tools that send no `Origin` header, such as curl, still work.
- **The example in the prompt is the python-uv seed.** CI proves it. But Claude has seen the answer for
  that seed, so it doesn't count when measuring.
- **TypeScript runs are unchanged**: the phase A recording still matches.

## Measuring it

Free first, then small, with your approval for any paid run:

- **Free, phase A (done):** a recorded project run before and after the move, see
  [what phase A settled](#what-phase-a-settled).
- **Free, phase B1 (done):** small seed repos: Python with uv, Python with pinned requirements, Go, Java
  with Maven, PHP with Composer, and TypeScript with Jest. Each has a toolchain written by hand.
  - CI's Docker job tries every one, which also gives the parser real reports from each runner.
  - **Try** must reject wrong descriptions: a command that hides failures, a wrong report path, a test
    name that loses its clause ID, feedback that quotes the test. These use Node's own test runner.
  - A scripted run goes through the whole loop on the Python seed.
  - The phase A recording must stay the same for TypeScript.
- **Free, phase B2 (done):** a scripted agent on the Node seed: a good proposal, one that needs a fix, one
  that changes the install (and must ask again), and one that gives up. CI's Docker job also runs a
  search with real containers.
- **Small paid runs, phase B2 (one done):** Claude finds the toolchain of one seed, to learn what a search
  costs. Then the others, if the cost is fine, except python-uv, which is the example in the prompt. What
  counts is how many are found without help, in how many rounds, and for how many tokens. On the
  `claude-code` backend this uses your subscription, not API credit.
  - **Go, 2026-12-15**, with `claude-opus-5-5` on `claude-code`: the first proposal passed all eight
    checks. Reading and proposing took 47 seconds and 28,733 tokens, and the checks took 30 seconds. It's
    one run on a project of four files, and the prompt has notes on Go, so it says little about larger
    projects.
  - **It found a bug in specloop.** Go marks the folders in its module cache read-only, and specloop
    couldn't delete its copies of them, so the checks stopped after the install. The Go toolchain written
    by hand had a flag that avoids this, so CI didn't show it. specloop now makes those folders writable
    after the install, and the flag is gone from the seed.
- **Small paid runs, features:** one feature each on the Python and Go seeds, to see whether the
  agents do as well outside TypeScript. For scale, the TypeScript evals' median is $0.19 per run.

## Open questions

1. **Approve every install, or only the first?** Recommended: every new image or install command, and
   nothing else. A changed lockfile installs different packages with the same command, and doesn't
   ask, as with npm today.
2. **Should a run on a project without a toolchain start the search itself?** Recommended: no. It
   costs model usage and then waits for your approval, so it's clearer as its own step.
3. **Private package indexes.** Same as phase 3's open question for `.npmrc`. Credentials need a way
   into the install container only, and with an install command a model wrote, that matters more.
4. **Should the toolchain live in the project's repo?** Then everyone working on the project would
   share it. But anyone who can push could change a command that runs with network access, without
   your approval. Recommended: no, keep it on the server.
5. **Should setup also write a constitution?** Spec Kit's `/speckit.constitution` already does this,
   and you should write it yourself. Recommended: no.
