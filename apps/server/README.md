# @specloop/server

HTTP API for the dashboard. It starts runs, records every event to disk, and streams events
live over Server-Sent Events. Any finished run can be replayed event by event.

```bash
pnpm -r build
pnpm --filter @specloop/server start        # http://127.0.0.1:4317
pnpm --filter @specloop/server dev          # same, with reload
```

## Demo mode

`mode: "demo"` runs `examples/002-slugify` with a scripted model: no API key and no cost.
The tests and builds run for real in a local sandbox; only the model's replies are scripted.
The run covers everything a dashboard needs to show: tool calls the sandbox denies, a vacuous
test, a failed first build, feedback, and a passing second build. A demo run takes about
20 seconds (`SPECLOOP_DEMO_DELAY_MS` sets the pause per model call, default 800).

`mode: "claude"` uses Claude Opus. The server uses the same credentials as the `ant` CLI: sign in once with
`ant auth login`, or set `ANTHROPIC_API_KEY` (which takes precedence).

## Endpoints

| Method | Path                | What it does                                                        |
| ------ | ------------------- | ------------------------------------------------------------------- |
| GET    | `/features`         | Feature folders with counts and a `blocked` flag                     |
| GET    | `/features/:id`     | Parsed spec, plan, tasks and validation issues                       |
| POST   | `/runs`             | `{ "feature": "002-slugify", "mode": "demo" }` → `202` and the run   |
| GET    | `/runs`             | All runs, newest first                                               |
| GET    | `/runs/:id`         | One run: state, timings, result                                      |
| GET    | `/runs/:id/events`  | Events as JSON (`?after=N`), or an SSE stream                        |

Runs execute one at a time. Later ones wait with `state: "queued"`.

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
| `SPECLOOP_FEATURES_DIR`   | `examples/`              | Folder of Spec Kit feature folders       |
| `SPECLOOP_RUNS_DIR`       | `.specloop/runs/`        | Where runs and events are stored         |
| `SPECLOOP_SANDBOX`        | `docker`                 | `local` to skip Docker for Claude runs   |
| `SPECLOOP_MAX_ITERATIONS` | `4`                      |                                          |
| `SPECLOOP_MAX_TOKENS`     | `3000000`                | Token budget per run                     |
| `ANTHROPIC_API_KEY`       |                          | Optional: overrides the `ant auth login` profile |
| `ANTHROPIC_PROFILE`       | CLI's active profile     | Which `ant` profile to use               |

Runs are saved as `meta.json` and an append-only `events.jsonl` per run. A run that was in
progress when the server stopped is marked `interrupted` on the next start.
