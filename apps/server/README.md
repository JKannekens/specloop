# @specloop/server

HTTP API for the dashboard. It starts runs, records every event to disk, and streams events
live over Server-Sent Events. Any finished run can be replayed event by event.

```bash
pnpm -r build
pnpm --filter @specloop/server start        # http://127.0.0.1:4317
pnpm --filter @specloop/server dev          # same, with reload
```

## Demo mode

`mode: "demo"` runs `002-slugify` in the `examples` project with a scripted model: no API key
and no cost.
The tests and builds run for real in a local sandbox; only the model's replies are scripted.
The run covers everything a dashboard needs to show: tool calls the sandbox denies, a vacuous
test, a failed first build, feedback, and a passing second build. A demo run takes about
20 seconds (`SPECLOOP_DEMO_DELAY_MS` sets the pause per model call, default 800).

`mode: "claude"` uses Claude, with the project's model and effort. The server uses the same
credentials as the `ant` CLI: sign in once with `ant auth login`, or set `ANTHROPIC_API_KEY`
(which takes precedence).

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
| `toolchain`     | the project's language and test runner | `typescript-vitest` (the only one so far) |
| `model`         | ClaudeLLM `model`            | `claude-opus-5-5`                         |
| `effort`        | ClaudeLLM `effort`           | `high`                                    |
| `maxIterations` | runFeature `maxIterations`   | `SPECLOOP_MAX_ITERATIONS`, else 4         |
| `tokenBudget`   | runFeature `maxTokens`: tokens for the whole run | `SPECLOOP_MAX_TOKENS`, else 3,000,000 |

`tokenBudget` is the budget for a whole run. The cap on a single model response is not a
project setting. The published eval pass rates were measured with the defaults.

The eval cases work as a project too:
`{ "id": "evals", "name": "Eval cases", "root": "evals", "specsDir": "cases" }`. Only `spec.md`,
`plan.md` and `tasks.md` are read, so the hidden `reference/` folders are never served.

## Endpoints

| Method | Path                               | What it does                                                    |
| ------ | ---------------------------------- | --------------------------------------------------------------- |
| GET    | `/projects`                        | Projects with their toolchain, feature count and latest run      |
| GET    | `/projects/:project`               | Settings (defaults filled in) and the constitution's path, if any |
| GET    | `/projects/:project/features`      | Feature folders with counts and a `blocked` flag                 |
| GET    | `/projects/:project/features/:id`  | Parsed spec, plan, tasks and validation issues                   |
| POST   | `/runs`                            | `{ "project": "examples", "feature": "002-slugify", "mode": "demo" }` → `202` and the run |
| GET    | `/runs`                            | All runs, newest first. `?project=examples` for one project's    |
| GET    | `/runs/:id`                        | One run: project, feature, state, timings, result                |
| GET    | `/runs/:id/events`                 | Events as JSON (`?after=N`), or an SSE stream                    |

Responses never include a project's folder path. Runs from every project execute one at a time.
Later ones wait with `state: "queued"`.

### Streaming

```ts
const source = new EventSource(`http://localhost:4317/runs/${id}/events`);
source.addEventListener("run-event", (m) => handle(JSON.parse(m.data)));
source.addEventListener("end", (m) => { setRun(JSON.parse(m.data)); source.close(); });
```

You get past events first, then live ones. When the run finishes, an `end` event carries the
final run object and the server closes the stream. Each event's SSE `id` is its `seq`, so a
reconnecting `EventSource` resumes where it stopped. A comment line goes out every 15 seconds
to keep proxies from dropping the connection.

**Replay:** fetch `/runs/:id/events` as JSON and play the events back on the client using
their `at` timestamps. You choose the speed and can scrub.

## Event reference

Every event has `seq` (1, 2, 3, …), `at` (ms since epoch) and `type`:

| type             | fields                                                              |
| ---------------- | ------------------------------------------------------------------- |
| `run-start`      | `targets` (clause IDs), `model`, `sandbox`                          |
| `blocked`        | `issues` (why the spec can't run yet)                               |
| `agent-start`    | `agent` (`test-agent` \| `builder`), `iteration`                    |
| `tool`           | `agent`, `name`, `path?`, `ok` (false = denied or failed)           |
| `agent-end`      | `agent`, `iteration`, `stop`, `turns`, `summary`                    |
| `vacuous-tests`  | `clauses`: tests that passed with no code at all                    |
| `tests-missing`  | `clauses` with no test file                                         |
| `tests-broken`   | `clauses` whose test files still don't load after repair            |
| `verify`         | `iteration`, `summary.results[]` with `id`, `status`, `failures`    |
| `run-end`        | `status`, `iterations`, `tokens`                                    |

TypeScript types: `RunEvent` from `@specloop/agents`, `RunMeta` and `StoredEvent` from
`apps/server/src/store.ts`.

## Configuration

| Variable                  | Default                  |                                          |
| ------------------------- | ------------------------ | ---------------------------------------- |
| `PORT`, `HOST`            | `4317`, `127.0.0.1`      | Localhost only by default                |
| `SPECLOOP_WEB_ORIGIN`     | `http://localhost:5173`  | Browser origin allowed by CORS (Vite)    |
| `SPECLOOP_PROJECTS`       | `.specloop/projects.json` | The projects file (see Projects)         |
| `SPECLOOP_FEATURES_DIR`   | `examples/`              | Features of the `examples` project when there is no projects file |
| `SPECLOOP_RUNS_DIR`       | `.specloop/runs/`        | Where runs and events are stored         |
| `SPECLOOP_SANDBOX`        | `docker`                 | `local` to skip Docker for Claude runs   |
| `SPECLOOP_MAX_ITERATIONS` | `4`                      | For projects that don't set `maxIterations` |
| `SPECLOOP_MAX_TOKENS`     | `3000000`                | Token budget per run, for projects that don't set `tokenBudget` |
| `ANTHROPIC_API_KEY`       |                          | Optional: overrides the `ant auth login` profile |
| `ANTHROPIC_PROFILE`       | CLI's active profile     | Which `ant` profile to use               |

Runs are saved as `meta.json` and an append-only `events.jsonl` per run. A run that was in
progress when the server stopped is marked `interrupted` on the next start. Runs saved before
projects existed are given the `examples` project.
