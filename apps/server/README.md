# @specloop/server

HTTP API for the dashboard ([`apps/web`](../web/README.md)). It starts runs, records every event
to disk, and streams events live over Server-Sent Events. Any finished run can be replayed event
by event.

```bash
pnpm -r build
pnpm --filter @specloop/server start        # http://127.0.0.1:4317
pnpm --filter @specloop/server dev          # same, with reload
```

## Demo mode

`mode: "demo"` runs `002-slugify` in the `examples` project with a scripted model: no API key
and no cost.
The tests and builds run for real in a local sandbox; only the model's replies are scripted.
The run covers everything a dashboard needs to show: tool calls the sandbox denies, a test
that passes without code, a failed first build, feedback, and a passing second build. A demo
run takes about 20 seconds (`SPECLOOP_DEMO_DELAY_MS` sets the pause per model call, default
800).

`mode: "claude"` uses Claude, with the project's model and effort, on the project's backend:

- `api` (the default) calls the Messages API and is billed as API credit. The server uses the
  same credentials as the `ant` CLI: sign in once with `ant auth login`, or set
  `ANTHROPIC_API_KEY` (which takes precedence).
- `claude-code` runs the agents in Claude Code, on the Claude subscription it is signed in
  with. See [Claude Code backend](#claude-code-backend).

## Claude Code backend

With `"backend": "claude-code"`, each agent attempt is one `claude -p` process. Claude Code runs
the loop around the model, but has none of its own tools (`--tools ""`): its only tools are
specloop's own `read_file`, `write_file`, `list_files`, `run_check` and `finish`, served to it
over MCP from the server on 127.0.0.1, behind a token for that attempt alone. So the builder still
can't see `tests/`, the test agent still can't see `src/`, and checks still run in the sandbox.
The design, and why it is built this way: [docs/design/claude-code-backend.md](../../docs/design/claude-code-backend.md).

**For personal, local use only.** Anthropic allows you to use your own subscription in the
unmodified Claude Code. It doesn't allow a tool to offer subscription sign-in to other people, so
the server refuses `claude-code` unless it listens on loopback only (`HOST` is `127.0.0.1`, `::1`
or `localhost`). Anything run for other people uses the `api` backend. specloop never reads or
passes on Claude credentials.

Set it up once:

1. Install Claude Code where the server runs (in WSL, inside WSL), version 2.1.330 or later.
2. Sign in with your subscription: `claude auth login`.
3. Leave usage credits off in claude.ai's settings, so a run past the plan's limit can't be
   billed.

Before queueing a run, the server checks `claude --version` and `claude auth status`. Both are
free. It turns the run down if Claude Code is missing, too old, not signed in, or signed in with
something other than a Claude subscription.

While a run goes:

- API keys and provider variables (`ANTHROPIC_*`, `CLAUDE_CODE_USE_*`, `CLAUDE_CODE_OAUTH_TOKEN`)
  are never passed to Claude Code, so it can't fall back to API credit.
- Its first message lists its tools, MCP servers, permission mode, credentials and model. If any
  of them isn't what specloop asked for, the run stops with `claude-code start check failed: …`,
  before the model is asked anything. Plugins built into Claude Code itself are expected; any other
  plugin, skill or MCP server stops the run.
- Your settings files, hooks, CLAUDE.md files and memory stay out of the agents' sessions.
- The project's token budget counts every model call, as on the API backend.
- The subscription's 5-hour and weekly limits are shared with your other Claude use. At the limit,
  or as soon as Claude Code says usage credits would pay for the run, the run ends as
  `rate-limited`, with the reset time in `resetsAt` and its events. It doesn't wait for the reset
  or spend credits.
- The limit is per account, so after a `rate-limited` run the other queued claude-code runs wait
  until a minute after the reset, with `waitingUntil` set, and then start by themselves. API and
  demo runs go on meanwhile. `POST /queue/resume` (or **Start now** on a waiting run in the
  dashboard) starts them sooner. A restart forgets the pause.
- On a Pro plan, one run of the easy `01-slugify` eval case used about one percentage point of the
  5-hour window.

## Projects

A project is a folder of Spec Kit features plus the settings its runs use. Projects come from
`.specloop/projects.json` (or the file `SPECLOOP_PROJECTS` names), read once at startup:

```json
{
  "projects": [
    { "id": "examples", "name": "Examples", "root": "examples", "specsDir": "." },
    { "id": "shop", "name": "Shop", "root": "/home/me/repos/shop", "specsDir": "specs",
      "settings": { "maxIterations": 6, "effort": "xhigh" } }
  ]
}
```

- `root` is the project's folder. A relative `root` resolves against the specloop repo root.
- `specsDir` holds the feature folders, relative to `root`. Default `specs`, as in a Spec Kit repo.
- `name` defaults to the id.
- Without the file there is one project, `examples`, with its features in `SPECLOOP_FEATURES_DIR`.

To add a project, edit the file and restart. The API never accepts a path, so a request can't
point the server at a folder you didn't register. The server refuses to start if the file is
invalid: an unknown setting or toolchain, a `root` that isn't a folder, a `specsDir` that leads
outside `root`, or a duplicate or unsafe id.

| Setting         | Sets                         | Default                                   |
| --------------- | ---------------------------- | ----------------------------------------- |
| `toolchain`     | the project's language and test runner: `typescript-vitest`. With `"code": "project"` also `auto`, or [an object that describes another one](../../docs/toolchains.md) | `auto` with `"code": "project"`, else `typescript-vitest` |
| `backend`       | which loop runs the agents: `api` or `claude-code` | `SPECLOOP_BACKEND`, else `api` |
| `model`         | ClaudeLLM `model`            | `claude-opus-5-5`                         |
| `effort`        | ClaudeLLM `effort`           | `high`                                    |
| `maxIterations` | runFeature `maxIterations`   | `SPECLOOP_MAX_ITERATIONS`, else 4         |
| `tokenBudget`   | runFeature `maxTokens`: tokens for the whole run | `SPECLOOP_MAX_TOKENS`, else 3,000,000 |

`tokenBudget` is the budget for a whole run. The cap on a single model response is not a
project setting. The published eval pass rates were measured with the defaults.

### Constitution

Both agents get the project's Spec Kit constitution in their system prompt: the test agent
follows its rules for writing tests, the builder its rules for code. The server looks for it in
the project's folder, at `.specify/memory/constitution.md` first and `memory/constitution.md`
(older Spec Kit versions) second. These don't count:

- a path that leads out of the project's folder, for example through a symlink
- an empty file
- Spec Kit's template before `/speckit.constitution` fills it in (it still has `[PROJECT_NAME]`)

`GET /projects/:project` reports which path it found (`constitution`, or `null`). A run reads the
constitution when it is created, so an edit doesn't change a run that is already queued, and
records the path in its `constitution` field. The whole file goes into every model call, so a long
constitution adds to every call's input tokens (the system prompt is cached between turns).

### Building on existing code

By default a run starts from an empty `src/`, which suits a new, self-contained module. With
`"code": "project"`, a run builds on the project's code instead ([design](../../docs/design/existing-code.md)):

1. **The commit.** When the run is created it records the commit checked out in `root`
   (`baseCommit`). It works on the files at that commit, never on your working tree, so uncommitted
   changes aren't part of it (the run says so with `dirty: true`). `.env*`, `*.pem`, `*.key`,
   `id_rsa*`, `id_ed25519*` and `.npmrc` are always left out.
2. **Dependencies.** The project's dependencies are installed once per lockfile (`npm ci`,
   `pnpm install --frozen-lockfile` or `yarn install`, by lockfile), in a container with network
   access and no agent, and cached in `SPECLOOP_DEPS_DIR`. The agents' sandbox still has no
   network and gets them read-only. A `package.json` without a lockfile blocks the run.
3. **The project's tests at the commit.** The whole suite and typecheck run before the test
   agent. Tests that already fail there (often ones that need a network or a database) aren't
   checked later. If the suite can't run, the run is `blocked` before any model call.
4. **The agents.** The test agent reads the project and writes only
   `<acceptanceDir>/<feature>/`. The builder reads and changes the project, except the protected
   paths: existing test files, the acceptance tests, `package.json` and lockfiles, vitest, vite
   and tsconfig files, `.specify/`, `.github/`, the specs folder and the `protect` globs. Both
   agents also get the feature's `contracts/` and `data-model.md`.
5. **Verify.** A build passes when every clause passes, no test that passed at the commit fails
   (a regression), and the project typechecks (if it did at the commit).
6. **The result** is a patch against the commit: `GET /runs/:id/patch`, or **Download patch** on
   the run page, for `git apply` at that commit. `?tests=1` also adds the feature's acceptance
   tests to the project, so later runs check them as regressions.
7. **Apply to a branch.** On a passed run, `POST /runs/:id/apply` (or **Apply to a branch**)
   commits that patch with the acceptance tests to a new branch, `specloop/<feature>-<run8>`, at
   the run's commit. Nothing is checked out: your working tree, current branch and uncommitted
   work stay as they are, and your git hooks don't run. The commit is from your repository's git
   identity, with a `Generated-by: specloop run <id>` trailer. Merge the branch or open a pull
   request from it.

**The toolchain.** With `auto`, a run uses the toolchain Claude found for the project, or else the
built-in one that fits the project's files at its commit. It's recorded as `toolchain`, with
`toolchainFound: true` for a found one. `typescript-vitest` fits a project that lists `vitest` in its
`package.json`, at the root or in the package its acceptance tests are in. If none fits, `POST /runs`
answers `400` with the reason and no run is created. Set `toolchain` by name to skip the check.

For any other language or test runner, press **Find the toolchain** on the project page. Claude reads the
project, you approve the image and the install command, and specloop checks the result before any run
uses it. Or describe the toolchain yourself in `toolchain`. [The guide](../../docs/toolchains.md) covers
both. The toolchain then decides the image, the install, the test files and the test commands, so what
this section says about Node and vitest doesn't apply.

Project mode needs `root` to be in a git repository with a commit. For `typescript-vitest`, Docker
uses `node:<major>-bookworm-slim`; the local sandbox installs and runs on the host. Everything an
agent reads goes to the model, so `"code": "project"` is also the decision to send it the project's
files (except the ones left out).

| Setting           | Sets                                                    | Default             |
| ----------------- | ------------------------------------------------------- | ------------------- |
| `code`            | `empty` (start from nothing) or `project` (start from the commit) | `empty` |
| `acceptanceDir`   | where each feature's acceptance tests go, relative to `root` | `tests/acceptance` |
| `checks`          | named commands the builder can run, e.g. `{ "lint": "npx eslint ." }` | `typecheck` (`npx tsc --noEmit -p .`, with a `tsconfig.json`) and `test` (`npx vitest run`) |
| `exclude`         | globs left out of the run, besides the built-in list    | none                |
| `protect`         | globs the builder can't change, besides the built-in list | none              |
| `node`            | the Node major version in the sandbox                   | `auto`: `.nvmrc`, else 22 |
| `suiteTimeoutSec` | how long one run of the whole suite may take            | 600                 |

Checks run in the package the acceptance tests are in, with no network, so they call the tools
directly rather than through pnpm or Yarn. Globs work like `.gitignore`: `fixtures/` matches that
folder anywhere, `/fixtures/` only at the root.

The eval cases work as a project too:
`{ "id": "evals", "name": "Eval cases", "root": "evals", "specsDir": "cases" }`. Only `spec.md`,
`plan.md` and `tasks.md` are read, so the hidden `reference/` folders are never served.

## Endpoints

| Method | Path                               | What it does                                                    |
| ------ | ---------------------------------- | --------------------------------------------------------------- |
| GET    | `/projects`                        | Projects with their toolchain, feature count and latest run      |
| GET    | `/projects/:project`               | Settings (defaults filled in), where each came from (`sources`: `project`, `env`, `toolchain` or `default`) and the constitution's path, if any |
| GET    | `/projects/:project/toolchain`     | The toolchain the next run uses and its `source` (`settings`, `found`, `built-in` or `none`), its description and last try, the last `search`, and `cannotFind`: why Claude can't look for one |
| POST   | `/projects/:project/toolchain/try` | Check a described or found toolchain: install, run the project's tests and the samples → `202`. Waits for the current run, goes before queued ones. `400` for a built-in toolchain |
| POST   | `/projects/:project/toolchain/find` | Let Claude work it out → `202` and the search. **Uses the model.** Then it waits in state `approval` |
| POST   | `/projects/:project/toolchain/approve` | `{ "proposal": "<id>" }`: approve that proposal's image and install command, and check it → `202`. `409` if it isn't the last proposal |
| POST   | `/projects/:project/toolchain/stop` | End the search, or turn the proposal down → `202`. `409` if there is none |
| GET    | `/projects/:project/features`      | Feature folders with counts and a `blocked` flag                 |
| GET    | `/projects/:project/features/:id`  | Parsed spec, plan, tasks and validation issues                   |
| POST   | `/runs`                            | `{ "project": "examples", "feature": "002-slugify", "mode": "demo" }` → `202` and the run |
| GET    | `/runs`                            | All runs, newest first. `?project=examples` for one project's    |
| GET    | `/runs/:id`                        | One run: project, feature, state, limits, constitution, timings, result |
| GET    | `/runs/:id/events`                 | Events as JSON (`?after=N`), or an SSE stream                    |
| POST   | `/runs/:id/stop`                   | Stop a queued or running run → `202` and the run. `409` if it has already ended |
| GET    | `/runs/:id/files`                  | The run's saved files: `[{ stage, iteration, files }]`           |
| GET    | `/runs/:id/files/:stage/:iteration/*` | One saved file as plain text, e.g. `/runs/:id/files/src/2/src/index.ts` |
| GET    | `/runs/:id/patch`                  | A run on existing code: its change as a patch against `baseCommit`, for `git apply`. `?tests=1` adds the acceptance tests. `404` for other runs |
| POST   | `/runs/:id/apply`                  | A passed run on existing code: commit the change and the acceptance tests to a new branch at `baseCommit` → `201` and the run, with `applied`. `409` with the reason when it can't (not passed, already applied, the branch exists, the commit is gone) |
| GET    | `/queue`                           | `{ "pausedUntil": <ms> }` while claude-code runs wait for the plan's limit to reset, else `{}` |
| POST   | `/queue/resume`                    | Start the waiting claude-code runs now, without waiting for the reset |

Responses never include a project's folder path. Runs from every project execute one at a time.
Later ones wait with `state: "queued"`.

A run's `state` is `queued`, then `running`, then one of:
- `passed`, `failed` (still failing after the last build) or `blocked` (the spec isn't ready)
- `tests-incomplete` (the test agent couldn't write loadable tests) or `budget-exceeded`
- `agent-stopped` (Claude declined to continue) or `stopped` (someone called `/stop`)
- `rate-limited` (claude-code: the Claude subscription's usage limit was reached)
- `interrupted` (the server stopped mid-run) or `crashed` (the error is in `error`)

`backend` says which loop ran the agents (`api` or `claude-code`). Demo runs and runs from before
there was a choice don't have it. A `rate-limited` run has `resetsAt` (ms) when Claude Code said when
the limit resets, and a queued run held back by the limit has `waitingUntil` (see
[Claude Code backend](#claude-code-backend)).

A run on existing code has `code: "project"`, `baseCommit`, and `dirty` (the project had
uncommitted changes, which the run left out). Its `result` adds `regressions` (tests that passed
at the commit and failed at the last verify) and `changed` (files the patch adds, changes or
deletes). Once applied, `applied` holds `branch`, `commit` and `at` (ms).

`limits` holds the run's build limit and token budget (`{ iterations, tokens }`), taken from its
project's settings when the run is created. `constitution` is the path of the constitution both agents
got, relative to the project's folder, or `null` when the project has none (missing on runs from
before agents got it).

### Stopping

`POST /runs/:id/stop` ends a queued run at once. A running run ends with `stopped` at its next
step: an in-flight model call is aborted, but a check or verify that's already running finishes
first. Its events and files up to that point are kept.

### Files

A run saves a copy of `tests/` after each test-agent attempt (`stage: "tests"`) and of `src/`
after each build (`stage: "src"`), so you can show the code each build wrote, diff builds, and
show the hidden tests once the run is over. Files over 256 KB are left out. On existing code, a
build's copy holds only the files it added or changed, and the tests' copy only the feature's
acceptance tests. The builder never
sees `tests/`, and this API doesn't change that: the agents run inside the server, not through it.

### Streaming

```ts
const source = new EventSource(`http://localhost:4317/runs/${id}/events`);
source.addEventListener("run-event", (m) => handle(JSON.parse(m.data)));
source.addEventListener("end", (m) => { setRun(JSON.parse(m.data)); source.close(); });
```

You get past events first, then live ones. A `meta` event carries the run object when it changes
before the end, for example when a queued run starts or stops waiting for the plan's limit. When
the run finishes, an `end` event carries the final run object and the server closes the stream. Each event's SSE `id` is its `seq`, so a
reconnecting `EventSource` resumes where it stopped. A comment line goes out every 15 seconds
to keep proxies from dropping the connection.

**Replay:** fetch `/runs/:id/events` as JSON and play the events back on the client using
their `at` timestamps. You choose the speed and can scrub.

## Event reference

Every event has `seq` (1, 2, 3, …), `at` (ms since epoch) and `type`:

| type             | fields                                                              |
| ---------------- | ------------------------------------------------------------------- |
| `prepare`        | On existing code, before `run-start`. `step: "snapshot"` with `commit` and `files`, then `step: "dependencies"` with `cached`; both with `seconds` |
| `baseline`       | On existing code: the project's suite at the commit. `passed`, `failed`, `failing` (names, at most 50), `typecheck?`, `seconds` |
| `run-start`      | `targets` (clause IDs), `model`, `backend` (`api` \| `claude-code`; missing on older runs), `sandbox`, `limits` (`iterations`, `tokens`) |
| `blocked`        | `issues` (why the spec can't run yet)                               |
| `agent-start`    | `agent` (`test-agent` \| `builder`), `iteration`                    |
| `tool`           | `agent`, `name`, `path?`, `ok`. When `ok` is false, `refused` is true if the call broke the agent's rules (a folder outside its scope, a path out of the workspace) and false if it just went wrong (a missing file, bad input). Runs recorded before `refused` existed don't have it. For `run_check`: `check` and `passed` |
| `usage`          | `agent`, `tokens` (`input`, `output`): the run's totals so far, after each model call |
| `retry`          | `agent`, `attempt`, `maxRetries`, `delayMs`, `error`: Claude Code is retrying a model call (claude-code) |
| `plan-usage`     | `agent`, `status` (`allowed` \| `allowed_warning` \| `rejected`), `resetsAt?` (ms), `utilization?`: the subscription's usage limit (claude-code) |
| `agent-end`      | `agent`, `iteration`, `stop`, `turns`, `summary`. On claude-code, `listPriceUsd`: the attempt's tokens at API list prices, not what was billed |
| `files`          | `stage` (`tests` \| `src`), `iteration`, `paths`: a copy was saved; fetch it from `/runs/:id/files` |
| `vacuous-tests`  | `clauses`: tests that passed with no code at all                    |
| `tests-missing`  | `clauses` with no test file                                         |
| `tests-broken`   | `clauses` whose test files still don't load after repair            |
| `verify`         | `iteration`, `summary.results[]` with `id`, `status`, `failures`. On existing code also `regressions[]` (`name`, `message`) and `typecheck?` |
| `run-end`        | `status`, `iterations`, `tokens`                                    |

TypeScript types: `RunEvent` from `@specloop/agents`, `RunMeta` and `StoredEvent` from
`apps/server/src/store.ts`.

## Configuration

| Variable                  | Default                  |                                          |
| ------------------------- | ------------------------ | ---------------------------------------- |
| `PORT`, `HOST`            | `4317`, `127.0.0.1`      | Localhost only by default                |
| `SPECLOOP_WEB_ORIGIN`     | `http://localhost:5173`  | Browser origin allowed by CORS (Vite). A `POST` from any other origin gets `403` |
| `SPECLOOP_PROJECTS`       | `.specloop/projects.json` | The projects file (see Projects)         |
| `SPECLOOP_FEATURES_DIR`   | `examples/`              | Features of the `examples` project when there is no projects file |
| `SPECLOOP_RUNS_DIR`       | `.specloop/runs/`        | Where runs and events are stored         |
| `SPECLOOP_SANDBOX`        | `docker`                 | `local` to skip Docker for Claude runs   |
| `SPECLOOP_MAX_ITERATIONS` | `4`                      | For projects that don't set `maxIterations` |
| `SPECLOOP_MAX_TOKENS`     | `3000000`                | Token budget per run, for projects that don't set `tokenBudget` |
| `SPECLOOP_BACKEND`        | `api`                    | `api` or `claude-code`, for projects that don't set `backend` |
| `SPECLOOP_CLAUDE_BIN`     | `claude`                 | The Claude Code binary, for the claude-code backend |
| `SPECLOOP_DEPS_DIR`       | `.specloop/deps/`        | Installed dependencies of projects with `"code": "project"`, one entry per lockfile |
| `SPECLOOP_TOOLCHAINS_DIR` | `.specloop/toolchains/`  | Toolchains Claude found and the installs you approved, one file per project |
| `ANTHROPIC_API_KEY`       |                          | Optional: overrides the `ant auth login` profile |
| `ANTHROPIC_PROFILE`       | CLI's active profile     | Which `ant` profile to use               |

Runs are saved as `meta.json`, an append-only `events.jsonl` and the saved files under
`files/<stage>-<iteration>/`, one folder per run. A run that was in
progress when the server stopped is marked `interrupted` on the next start. Runs saved before
projects existed are given the `examples` project.
