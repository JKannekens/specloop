# @specloop/web

The specloop dashboard: watch a run live, replay a finished one event by event, read the code
each build wrote, and see each clause's hidden test once the run is over. It talks to
[`apps/server`](../server/README.md) and has no backend of its own.

## Run it

Start the server, then the dashboard, from the repo root:

```bash
pnpm -r build && pnpm --filter @specloop/server start
```

```bash
pnpm --filter @specloop/web dev
```

Open http://localhost:5173 and choose **Run the demo**. The demo replays a scripted run of
`examples/002-slugify` through the real loop: hidden tests, a failed build, feedback and a
fix. It takes about 20 seconds and needs no API key. Claude runs need `ant auth login` (or
`ANTHROPIC_API_KEY`) on the machine running the server.

The server allows requests from `http://localhost:5173` only (`SPECLOOP_WEB_ORIGIN`), so keep
that port and open the dashboard at `localhost`, not `127.0.0.1`.

| Variable            | Default                 | Meaning                         |
| ------------------- | ----------------------- | ------------------------------- |
| `VITE_SPECLOOP_API` | `http://127.0.0.1:4317` | Where the dashboard finds the server |

## Screens

| Path                          | Shows                                                                 |
| ----------------------------- | --------------------------------------------------------------------- |
| `/projects`                   | Every project, its last run, and the current project's settings, each marked as set for the project, from an env var, or the default. For a project with its own code also its toolchain: find it, approve the install, try it |
| `/p/:project/runs`            | Runs with filters and search. The running run updates as it goes      |
| `/p/:project/features[/:id]`  | A feature's stories, acceptance clauses, requirements and tasks, with buttons to start a run |
| `/runs/:id`                   | A running run, live: pipeline, clauses per build, timeline, agents, feedback, refused tool calls (ones that broke an agent's folder rules, kept apart from calls that just failed), token budget, **Stop run**. A finished run: outcome, replay controls and the same views at any point in the run |
| `/runs/:id?clause=US1-AS2`    | The clause drawer: results per build, failure messages, the hidden test (after the run ends) and linked tasks |
| `/runs/:id/code`              | Each build's source and the diff between builds, plus the tests once the run has ended |

Project settings are read-only here: they live in `.specloop/projects.json` on the server.

## How it's built

- React and Vite, with no other runtime dependencies. Types come from `@specloop/agents` and
  `@specloop/core` as type-only imports, so none of their code is bundled.
- `src/run-model.ts` turns a run's events into everything the run screens show. The live view
  calls it on the events so far, and replay calls it on the events up to the scrub position, so
  both always agree.
- `src/hooks.ts` loads data and keeps the last answer per page, and opens the SSE stream for a
  running run. `EventSource` reconnects by itself and sends `Last-Event-ID`, so the server
  resumes where the stream dropped.
- `src/router.tsx` is a small History API router. `src/diff.ts` is a line diff for comparing builds.
- No fonts or other assets are fetched from the internet. Inter and JetBrains Mono are used when
  installed, else system fonts.

The look follows the "specloop dashboard" design canvas.

## Tests

```bash
pnpm --filter @specloop/web test
```

- `run-model.test.ts` checks the event model against `test/demo-run.ts`, the events of a real
  demo run recorded from the server. The fixture is typed, so a change to the event format
  fails the typecheck.
- `views.test.tsx` renders the screens to HTML and checks what they say.
- `interaction.test.tsx` uses jsdom to drive replay (play, pause, scrub, jump), Stop, the
  timeline filters, the clause drawer and the SSE hook against a fake `EventSource`.
