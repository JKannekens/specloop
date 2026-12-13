# Design: projects

Status: phase 1 is built. Phases 2 and 3 are proposals. The server README documents
[projects as built](../../apps/server/README.md#projects).

## Why

The server knows one folder of features: `SPECLOOP_FEATURES_DIR`, `examples/` by default.
Everything lives in one implicit project. Spec Kit has a level above features: a repo has
features in `specs/NNN-name/` and project-wide rules in a constitution. Some things belong to
that level, not to any one feature:

- **Which repo.** You want to see the features of the repo you're working on, not every
  feature folder in one place.
- **Toolchain.** `runFeature` takes a `Toolchain`, but nothing picks one, so every run uses
  `typescript-vitest`. A Python repo needs a different one, and every feature in it needs the same one.
- **Settings.** Iteration and token budgets are server-wide env vars
  (`SPECLOOP_MAX_ITERATIONS`, `SPECLOOP_MAX_TOKENS`), and effort is always `ClaudeLLM`'s default.
- **Run history.** `GET /runs` lists every run from every folder.
- **Constitution.** The project's rules (for example "no runtime dependencies"). The agents
  never see it today.
- **Existing code.** Every run starts from an empty `src/`. In a real repo, feature 003 builds
  on the code from 001 and 002.

The dashboard UI (Step 4b) will navigate project → feature → run, so projects should exist in
the API before the UI is built on it.

## Phases

1. **Projects in the server** (this document). Group features and runs by project, with
   settings per project. No change to the agents, so eval results don't move.
2. **Project context for the agents.** Give both agents the constitution. This changes the
   prompts, so measure it with the eval set before and after.
3. **Build on existing code.** The builder starts from the project's code instead of an empty
   `src/`, and verify runs the project's whole test suite to catch regressions. This changes
   the agents, the sandbox and what a run produces (a diff instead of a folder). It needs its
   own design.

## Phase 1

### What a project is

A project is a registered folder of Spec Kit features plus its settings.

```ts
interface Project {
  id: string;          // URL-safe slug, same rule as feature ids (SAFE_ID)
  name: string;
  root: string;        // absolute path on the server. Never returned by the API
  specsDir: string;    // feature folders, relative to root: "specs" for a Spec Kit repo
  settings: {
    toolchain?: string;     // a name from the toolchain registry. Default "typescript-vitest"
    model?: string;         // ClaudeLLM model. Default "claude-opus-5-5"
    effort?: "low" | "medium" | "high" | "xhigh" | "max"; // ClaudeLLM effort. Default "high"
    maxIterations?: number; // runFeature maxIterations. Default 4
    tokenBudget?: number;   // runFeature maxTokens: the whole run's budget. Default 3,000,000
  };
}
```

A feature is still its folder name, unique within its project. `(project, feature)` identifies
it across the server.

**Settings follow the existing options.** Each setting is named after the `runFeature` or
`ClaudeLLM` option it sets. When a setting is left out, its value comes from the server's env
var if one is set, and otherwise from the package default.

The run budget is called `tokenBudget` on purpose, because `maxTokens` means two different
things today:
- In `runFeature` and `SPECLOOP_MAX_TOKENS`, it is the token budget for the whole run (3M).
- In `ClaudeLLM`, it is the cap on one response (32k).

The per-response cap is not a project setting.

The eval set runs on the package defaults, so its published pass rates describe every project
that doesn't override them.

**Defaults live in one place.** `maxIterations` (4) and the run budget (3M) are written twice
today: in `runFeature` and in `apps/server/src/main.ts`. Phase 1 exports them from
`@specloop/agents` (`RUN_DEFAULTS`, next to `CLAUDE_DEFAULTS`). Both `runFeature` and the server
read them from there, so adding the project layer doesn't add a third copy.

### Where projects come from

A config file, read once at startup: `SPECLOOP_PROJECTS`, default `.specloop/projects.json`.

```json
{
  "projects": [
    { "id": "examples", "name": "Examples", "root": "examples", "specsDir": "." },
    { "id": "shop", "name": "Shop", "root": "/home/me/repos/shop", "specsDir": "specs",
      "settings": { "maxIterations": 6 } }
  ]
}
```

- Relative `root` paths resolve against the specloop repo root.
- Without the file, the server behaves like today: one project, `examples`, rooted at
  `SPECLOOP_FEATURES_DIR`. A fresh checkout keeps working with no config.
- The startup checks fail loudly:
  - each `root` exists and is a directory
  - `specsDir` resolves inside `root`
  - ids are unique and URL-safe
  - every `toolchain` name is in the registry
- The eval cases work as a project with no extra code:
  `{ "id": "evals", "name": "Eval cases", "root": "evals", "specsDir": "cases" }`.
  `FeatureRepo` only reads `spec.md`, `plan.md` and `tasks.md`, so the API never serves the
  hidden `reference/` folders.
- `specsDir` defaults to `specs` and `name` to the id. Unknown settings are rejected, so a
  `maxTokens` written in place of `tokenBudget` stops the server instead of being ignored.
- To add a project, edit the file and restart. The API never accepts a path. This server runs
  agents that spend API credit and execute code, so a request must never be able to point it at
  an arbitrary folder. That's the same rule `FeatureRepo` follows for feature ids today.

### API

Run ids are global UUIDs, so run endpoints stay flat. Features move under their project.

| Method | Path                                  | Change                                              |
| ------ | ------------------------------------- | --------------------------------------------------- |
| GET    | `/projects`                           | New. Id, name, toolchain, feature count, last run   |
| GET    | `/projects/:project`                  | New. Settings and whether a constitution exists      |
| GET    | `/projects/:project/features`         | Replaces `GET /features`, same shape                 |
| GET    | `/projects/:project/features/:id`     | Replaces `GET /features/:id`, same shape             |
| POST   | `/runs`                               | Body gains `project`: `{ project, feature, mode }`   |
| GET    | `/runs?project=:project`              | New filter. Without it, all runs as today            |
| GET    | `/runs/:id`, `/runs/:id/events`       | Unchanged. `RunMeta` gains `project`                 |

The old `/features` routes go away rather than becoming aliases. Nothing outside this repo
calls them yet, and the UI is still to come.

### Code changes

- `apps/server/src/projects.ts` (new):
  - `loadProjects(file, fallbackFeaturesDir)` does the startup checks.
  - `ProjectRepo` has `list()` and `get(id)`. Each project wraps a `FeatureRepo` rooted at
    `join(root, specsDir)`.
  - `FeatureRepo` itself doesn't change. It already confines lookups to one folder.
- `apps/server/src/store.ts`:
  - `RunMeta.project`.
  - On open, runs saved before this change get the default project's id, the same way
    unfinished runs already get marked `interrupted`.
  - `list(project?)`.
- `apps/server/src/runner.ts`:
  - `start(project, feature, mode)`.
  - `runFeature` gets the project's `toolchain`, `maxIterations` and `tokenBudget`, and
    `ClaudeLLM` gets its `model` and `effort`, each falling back as described above.
  - Demo mode checks `(examples, 002-slugify)` instead of the feature id alone.
  - The queue stays global, one run at a time.
- `apps/server/src/app.ts` and `main.ts`: the routes above, loading the config. `main.ts` takes
  its env var fallbacks from `RUN_DEFAULTS` instead of repeating 4 and 3,000,000.
- `packages/agents/src/toolchain.ts`: export a registry, `toolchains: Record<string, Toolchain>`,
  that only holds `typescript-vitest` for now.
- `packages/agents/src/run-feature.ts`: export `RUN_DEFAULTS` and use it in place of the inline
  defaults. Behaviour doesn't change.
- `apps/server/test/app.test.ts`:
  - Move the feature tests under `/projects/examples/...`.
  - Add tests for:
    - an unknown project returns 404
    - a feature id can't leave its project (`..`, other projects' features)
    - a `specsDir` that escapes its root fails at startup
    - old runs get the default project
    - `?project=` filters
- `apps/server/README.md`: endpoints and configuration.

### Not in phase 1

- Accounts, sharing or a database. Projects are local config on a localhost server.
- Adding projects from the API or the dashboard. That needs a design for which folders are
  allowed first.
- Running projects in parallel. Runs still go one at a time.
- Constitution and existing code: phases 2 and 3.

## Open questions

1. **Where do settings live?** Phase 1 keeps everything in the server's `projects.json`. The
   alternative is a `.specloop/config.json` inside each project repo, so settings are versioned
   with the specs, while the server only keeps the list of paths. Recommended: start with one
   file, and move settings into the repo when a second person works on a project.
2. **Constitution path.** Current Spec Kit keeps it at `.specify/memory/constitution.md`, and
   older versions at `memory/constitution.md`. Phase 2 should check both, and
   `GET /projects/:project` can report which one it found.
3. **Picking the toolchain.** Set by hand in phase 1. Later it could come from the plan's
   Technical Context ("Language: Python 3.12, Testing: pytest").
