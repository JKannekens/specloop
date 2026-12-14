# Design: Claude Code backend

Status: phases 1 and 2 are built. On a real Pro subscription, `01-slugify` passed all three
clauses in one build, in 41 seconds ([Smoke run 2](#smoke-run-2)). The first smoke run had stopped
at the start check, before the agent did anything, because `--safe-mode` dropped specloop's tool
server ([Smoke run 1](#smoke-run-1)). [Phase 2](#phase-2) added the queue pause and the eval
option. The first claude-code eval, one run of `01-slugify`, passed every hidden reference test
([results](../../evals/RESULTS.md#claude-code-backend)). The server README documents
[the backend as built](../../apps/server/README.md#claude-code-backend).

## Why

Every model call specloop makes goes through the Anthropic Messages API (`ClaudeLLM` in
`packages/agents/src/llm.ts`) and is billed to a Console organization as API credit. A full eval
run costs about $10 for 45 runs (see [evals/RESULTS.md](../../evals/RESULTS.md)), and when the
organization runs out of credit, specloop stops: the last three runs of the constitution eval did
exactly that.

A Claude subscription (Pro, Max) doesn't pay for direct API calls, but Claude Code signed in with
that subscription runs on it. This document designs a second agent backend that runs the test
agent and the builder through Claude Code in headless mode (`claude -p`), so a run uses the
subscription login instead of API credit.

specloop's core guarantee is that the two agents can't see each other's work: the builder never
sees `tests/`, and the test agent never sees `src/`. The new backend must not weaken that.

## Summary

- **A second backend, chosen per project.** `backend: "api" | "claude-code"` in a project's
  settings, default `api`. Nothing changes for projects that don't set it, and the published eval
  numbers stay valid for `api`.
- **Claude Code runs the agent loop, but with none of its own tools.** Each agent attempt is one
  `claude -p` process started with `--tools ""`, so Claude Code has no Read, Edit, Bash or any
  other built-in tool. Its only tools are specloop's own (`read_file`, `write_file`,
  `list_files`, `run_check`, `finish`), served to it over MCP from the specloop process. The
  scope checks, the path checks and the Docker sandbox for checks are the same code as today.
- **specloop never touches Claude credentials.** The user signs in with `claude auth login`.
  specloop starts the unmodified `claude` binary and removes API keys from its environment, so the
  run can't fall back to API credit.
- **Personal, local use only.** Anthropic's terms allow someone to use their own subscription in
  Claude Code. They don't allow a tool to offer subscription login to other people. Anything run
  for other people uses the `api` backend.
- **Phase 1** builds the backend behind the setting and tests it for free with a fake `claude`
  binary. It ends with one smoke run on the subscription, made only with the user's approval.

## What was checked (2026-12-14)

On the development machine (WSL):

- `claude` is not on the WSL `PATH`. A Windows install of `claude.exe` (2.1.330) is signed in with
  a subscription (`claude auth status`: `"loggedIn": true`, `"authMethod": "claude.ai"`).
- The desktop app ships its own copy of the CLI under `~/.claude/remote/ccd-cli/` (2.1.335). Run
  on its own it reports `Not logged in`. It is the app's private copy, not something specloop
  should depend on.
- So phase 1 needs Claude Code installed natively in WSL and signed in there with
  `claude auth login`. Driving the Windows `claude.exe` from WSL is possible but awkward: stopping
  a run would have to kill a Windows process across the WSL boundary.
- `claude --help` on 2.1.330 lists the flags this design relies on: `--tools`,
  `--mcp-config`, `--strict-mcp-config`, `--allowedTools`, `--permission-mode`,
  `--permission-prompts`, `--safe-mode`, `--restricted`, `--setting-sources`,
  `--disable-slash-commands`, `--no-session-persistence` and `--effort`. `--system-prompt-file`
  and `--max-turns` aren't in `--help`, but the CLI reference documents both.

Docs read, all on 2026-12-14 (none of these pages shows a date of its own):

- Claude Code: [legal and compliance](https://code.claude.com/docs/en/legal-and-compliance),
  [authentication](https://code.claude.com/docs/en/authentication),
  [CLI reference](https://code.claude.com/docs/en/cli-reference),
  [headless mode](https://code.claude.com/docs/en/headless),
  [permissions](https://code.claude.com/docs/en/permissions),
  [sandboxing](https://code.claude.com/docs/en/sandboxing),
  [model configuration](https://code.claude.com/docs/en/model-config),
  [status line](https://code.claude.com/docs/en/statusline),
  [costs](https://code.claude.com/docs/en/costs).
- Agent SDK: [overview](https://code.claude.com/docs/en/agent-sdk/overview),
  [TypeScript reference](https://code.claude.com/docs/en/agent-sdk/typescript),
  [permissions](https://code.claude.com/docs/en/agent-sdk/permissions),
  [custom tools](https://code.claude.com/docs/en/agent-sdk/custom-tools).
- Support: [using Claude Code with your Pro or Max plan](https://support.claude.com/en/articles/11145838-using-claude-code-with-your-pro-or-max-plan).

## How an agent runs today

`runFeature` creates two sandboxes, each its own temp folder: one for the test agent
(`specloop-tests-*`) and one for the builder (`specloop-build-*`). `runTestAgent` and
`runBuilder` build a system prompt, a user prompt and a list of tools, then call `runAgent`
(`packages/agents/src/loop.ts`), which:

- calls `llm.complete` with the conversation so far,
- runs every tool the model asks for and sends the results back,
- stops when the model calls `finish`, stops on its own, or runs out of turns or budget,
- adds each call's tokens to the run's shared `Budget` and reports tool calls and usage through
  `AgentEvents`, which `runFeature` turns into `RunEvent`s for the dashboard.

Isolation has two layers today:

1. **Separate folders.** The builder's sandbox never contains `tests/`, and the test agent's never
   contains `src/`. They meet only in verify, in a fresh sandbox that no agent works in.
2. **Scoped tools.** `fileTools` (`packages/agents/src/tools.ts`) only reads and writes under the
   agent's own folder (`src/` or `tests/`). Every path goes through `Workspace.resolve`, which
   refuses `..`, absolute paths, `node_modules` and symlinks. The builder's `run_check` runs a
   named command from `toolchain.builderChecks` in a Docker container with no network, never a
   command the model writes.

## Design

### Replace `runAgent`, not `LLM`

Claude Code runs a whole agent loop: it calls the model, runs tools and decides when to stop. So
the seam is one agent attempt, not one model call:

```ts
/** Runs one agent attempt: the loop around the model, with the given tools. */
export interface AgentLoop {
  readonly backend: "api" | "claude-code";
  readonly model: string;
  run(args: {
    agent: AgentName;
    system: string;
    prompt: string;
    tools: Tool[];
    budget: Budget;
    maxTurns?: number;
    events?: AgentEvents;
    signal?: AbortSignal;
  }): Promise<AgentResult>;
}
```

- `apiLoop(llm)` wraps today's `runAgent`. `ClaudeLLM`, `ScriptedLLM` and the eval harness's
  `RecordingLLM` keep working through it unchanged.
- `claudeCodeLoop(options)` is the new backend, described below.
- `runTestAgent` and `runBuilder` take an `AgentLoop` instead of an `LLM`. They still build the
  system prompt, the user prompt and the tool list, so both backends give the agents exactly the
  same instructions and the same tools.
- `runFeature` takes the `AgentLoop` in place of `llm`. Sandboxes, the check that tests fail
  without code, verify, feedback and file snapshots don't change. Verify never depends on the
  backend.
- The part of `runAgent` that runs one tool call (catch the error, decide `ok` and `refused`) moves
  into a shared `callTool(tool, input)`, so both backends report tool calls the same way.

### One agent attempt on Claude Code

1. **Start a tool server for this attempt.** An MCP endpoint (Streamable HTTP) on `127.0.0.1`, on
   a random port, that requires a random bearer token. It serves exactly the `Tool[]` passed to
   `run`, with the same names, descriptions and input schemas, and runs each call through
   `callTool`, firing `events.onTool` just like `runAgent` does. The builder's server holds the
   builder's sandbox and nothing else. It has no handle on the tests folder at all.
2. **Write the run files** to a new private temp folder (mode 0700): `system.md` (the system
   prompt), `mcp.json` (the server's URL and `Authorization` header) and an empty `cwd/` folder.
3. **Start `claude`** in `cwd/` with the flags below. The user prompt goes in on stdin, because a
   spec plus a plan can be long and command lines are visible to other processes.
4. **Read the output** (`stream-json`, one JSON object per line). It feeds the budget, the
   dashboard and the final result, as described in the sections below.
5. **End.** When the process exits, or specloop stops it, close the tool server. The token stops
   working, so a call that arrives late is refused.

```sh
claude -p \
  --output-format stream-json --verbose \
  --model claude-opus-5-5 --effort high \
  --system-prompt-file "$RUN/system.md" \
  --tools "" \
  --mcp-config "$RUN/mcp.json" --strict-mcp-config \
  --allowedTools "mcp__specloop__*" \
  --permission-mode dontAsk --permission-prompts none \
  --restricted \
  --disable-slash-commands --no-session-persistence \
  --max-turns 40 \
  < prompt.md
```

| Flag | Why |
|---|---|
| `--output-format stream-json --verbose` | One JSON message per line while the agent works, for the dashboard and the budget. |
| `--model`, `--effort` | The project's settings. See [Model, effort and the system prompt](#model-effort-and-the-system-prompt). |
| `--system-prompt-file` | specloop's own system prompt for the agent. |
| `--tools ""` | "Built-in tools to make available: "" for none". No Read, Edit, Write, Glob, Grep, Bash, WebFetch, Agent or any other built-in tool. |
| `--mcp-config`, `--strict-mcp-config` | Load only specloop's tool server. MCP servers from the user's config or a `.mcp.json` don't load. |
| `--allowedTools "mcp__specloop__*"` | specloop's tools run without asking. |
| `--permission-mode dontAsk` | "Auto-denies every call that would otherwise prompt." Anything not allowed above is denied. |
| `--permission-prompts none` | Nobody answers prompts in a run, so nothing waits for an answer. |
| `--restricted` | Ignores the user, project and local settings files, and with them the user's hooks, plugins, MCP servers and output styles. Keeps file tools inside the working directories and refuses `bypassPermissions`. A second layer behind `--tools ""`. |
| `--disable-slash-commands` | No skills or commands. |
| `--no-session-persistence` | Runs aren't saved as resumable Claude Code sessions. |
| `--max-turns 40` | The same turn limit as `runAgent`. specloop's token budget is the main limit. |

`--bare` would be the obvious way to skip the user's configuration, but it can't be used here:
"Anthropic auth is strictly ANTHROPIC_API_KEY or apiKeyHelper via --settings (OAuth and keychain
are never read)". So `--bare` can't run on a subscription. `--safe-mode` keeps the sign-in, but it
also drops the server passed with `--mcp-config`, which leaves the agent with no tools at all (the
first smoke run found this). So specloop uses `--restricted` without `--safe-mode`, and switches
CLAUDE.md, memory and bundled skills off in the environment instead.

**Environment.** specloop starts `claude` with a minimal environment, built from an allow-list:
`PATH`, `HOME` (Claude Code needs it to find its sign-in), `USER`, the locale, `TMPDIR`,
`CLAUDE_CONFIG_DIR`, proxy settings and WSL's interop variables. It adds
`DISABLE_AUTOUPDATER=1`, so a run never updates the binary it was checked against. These are left
out on purpose, even when a caller passes them. It also sets `CLAUDE_CODE_DISABLE_CLAUDE_MDS=1`,
`CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` and `CLAUDE_CODE_DISABLE_BUNDLED_SKILLS=1`, which
`--safe-mode` would have covered. These left out:

- `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` and `ANTHROPIC_BASE_URL`. The docs say "In
  non-interactive mode (`-p`), the key is always used when present", so a key left in the
  environment would quietly bill API credit, which is exactly what this backend exists to avoid.
- `CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX` and `CLAUDE_CODE_USE_FOUNDRY`, which
  switch Claude Code to a cloud provider.
- `CLAUDE_CODE_EFFORT_LEVEL`, which overrides `--effort`.
- `CLAUDE_CODE_OAUTH_TOKEN`. specloop doesn't pass tokens around (see [Terms](#anthropics-terms)).
  Claude Code finds the login that `claude auth login` saved by itself.

### Start check: fail closed

The first message in the stream is `system`/`init`. It lists the session's tools, MCP servers,
permission mode, model, skills, plugins and slash commands, and where the credentials came from
(`apiKeySource`). specloop checks it before letting the attempt go on:

- `tools` is exactly the attempt's tools, with the MCP prefix (`mcp__specloop__read_file`, …).
  Nothing else.
- `mcp_servers` is only `specloop`, with status `connected`.
- `permissionMode` is `dontAsk`.
- `apiKeySource` is `"none"`. The CLI's own schema describes that value as "no API key in use -
  e.g. claude.ai OAuth login, a bearer token, or a third-party cloud provider". specloop removes
  bearer tokens and cloud providers from the environment, so here it means the subscription.
- `apiProvider`, when reported, is `firstParty`.
- `model` is the requested model, and `effort`, when reported, the requested effort.
- `skills` is empty, and `plugins` holds only plugins built into Claude Code itself
  (`path: "builtin"`, `source: "…@builtin"`). Claude Code 2.1.332 loads four or five of these
  (`cc-plugin-agents-md`, `-telemetry`, `-privacy`, `-plugin-authoring`, sometimes `-easel`) even
  with `--safe-mode`, so they can't be switched off with a flag. They are part of the unmodified
  binary, and a tool one of them added would show in `tools`. Any other plugin fails the check.
- Agents and slash commands aren't checked: without the Agent tool and with slash commands off,
  they can't be used.

If anything differs, specloop kills the process and the run fails with a clear message, for
example `claude-code start check failed: tool Bash is available`. The check catches an option
that a Claude Code update renamed or changed, before the agent can act. `init` arrives before the
first model request, so a failed check costs nothing: the first smoke run proved both.

### Isolation

Three ways to keep the agents apart were considered.

| | A. Claude Code's tools, limited by permission rules | B. Claude Code inside the Docker sandbox | **C. Only specloop's tools, over MCP (recommended)** |
|---|---|---|---|
| What keeps the builder out of `tests/` | Its own working folder, `Read`/`Edit` deny rules and `blockReadsOutsideWorkingDirectories` | The container mounts only the builder's folder | The builder's tools can only reach its own sandbox, the same code as today |
| How checks run | Bash limited to fixed commands, on the host | Bash in the same container | `run_check` in a fresh Docker container with no network, as today |
| Network for code the agent wrote | Yes, if checks run on the host | Yes: Claude Code needs the network in that container | No |
| Claude credentials | Stay with Claude Code on the host | Must be copied or passed into the container | Stay with Claude Code on the host |
| Tested by today's isolation tests | No, a new enforcement path | No | Yes, the same `fileTools` and `Workspace` |

**Why not A.** Permission rules are real enforcement ("Permission rules are enforced by Claude
Code, not by the model"), but they leave gaps for this job:

- Deny rules reach Glob and Grep only as "a best-effort attempt".
- Reads outside the working folder are blocked only with the extra
  `blockReadsOutsideWorkingDirectories` setting. Otherwise the builder could reach the eval
  cases' `reference/` folders, which sit on disk in this repo.
- The builder's checks need Bash. On the host, `own_tests` runs test files the builder wrote, as
  the user, with the network on. Such a test can read `../specloop-tests-*/` with Node's `fs` and
  no permission rule sees it. The docs say so: "a Python or Node script that opens files itself"
  can still read a denied file. That breaks both isolation and the sandbox.

**Why not B.** A container with only the agent's folder mounted would be a strong wall, but:

- Claude Code needs the network to reach Anthropic, and today's runner runs with
  `--network none`. Docker can't allow a single host without a proxy.
- The sign-in would have to be inside the container. specloop would have to copy the user's
  credentials or a `setup-token` token in. The terms say developers "may not collect, store, or
  intermediate Claude.ai credentials or session tokens", and an agent with network access next to
  a token could leak it.
- The builder's checks would then run with the network on, unless they ran in a second
  container, which brings back C's structure with more moving parts.

B can come back later as extra hardening around C (Claude Code in a container with no tools and a
proxy that allows only Anthropic's API), but it isn't needed for phase 1.

**Why C.** The model's only way to act is a tool call, and in C every tool call lands in specloop's
own code. That code has refused out-of-scope paths since the first version, and its tests cover
it. Claude Code supplies the loop and the model; it never gets a file or shell tool. The layers,
from the inside out:

1. The tool server holds one sandbox. The builder's server can't name the tests folder.
2. `fileTools` scope checks and `Workspace.resolve` path checks, unchanged.
3. `run_check` runs named commands in Docker with no network, unchanged.
4. `--tools ""`, `dontAsk` with only specloop's tools allowed, `--restricted`.
5. The start check refuses to run if any other tool is present.
6. `cwd` is an empty folder, so Claude Code finds no project files or CLAUDE.md around it.

**What C still trusts.** The `claude` process itself runs on the host as the user, with the
network on. If a Claude Code bug gave the model a tool despite `--tools ""` and the start check
didn't list it, that tool would run with the user's rights. That is the same trust the user
already gives Claude Code in their own sessions. If it ever needs closing, run `claude` under an
OS sandbox (bubblewrap) that hides everything but its own config and the empty `cwd/`, or use B's
container. Claude Code's own sandbox doesn't help here: it covers only Bash, and these agents
have no Bash.

### Named checks without a shell

Unchanged. The builder gets the same `run_check` tool, with `check` limited to the names in
`toolchain.builderChecks` (`typecheck`, `own_tests`). It runs the fixed command in a fresh
container with no network, memory and process limits, and returns the last 80 lines of output.
Claude Code never has Bash, so there is no arbitrary command, and no command allow-list to get
right.

### Live events for the dashboard

Tool calls come from the tool server, which runs inside specloop. Everything else comes from the
stream.

| Source | What specloop does | `RunEvent` |
|---|---|---|
| Tool server, each call | `callTool`, then `events.onTool` with the same `ok`, `refused` and check result as today. Names stay `write_file`, `run_check`, without the `mcp__specloop__` prefix. | `tool` (unchanged) |
| `assistant` message | Adds `message.usage` to the budget (see below), then `events.onModelCall`. Text blocks become the agent's summary. | `usage` (unchanged) |
| `system`/`api_retry` | Reports Claude Code retrying a request (`attempt`, `max_retries`, `retry_delay_ms`, `error`, for example `rate_limit` or `overloaded`). | new: `retry` |
| `rate_limit_event` | Reports plan usage (`status`: `allowed`, `allowed_warning` or `rejected`, plus `resetsAt` and `utilization`). See [usage limits](#subscription-usage-limits). | new: `plan-usage` |
| `result` | Ends the attempt (see the table below). | `agent-end` (unchanged) |
| `system`/`init` | The start check. | `run-start` gains `backend` |

The new fields and events are optional, so runs saved before them still replay. The dashboard's
`deriveRun` ignores event types it doesn't know, so it keeps working before it learns to show the
new ones.

How an attempt ends:

| What happened | `AgentResult.stop` |
|---|---|
| The model called `finish`, then Claude Code ended (`result`, `subtype: "success"`) | `finished` |
| Claude Code ended without `finish` | `end_turn` |
| `result` with `subtype: "error_max_turns"` | `max_turns` |
| specloop stopped it because the token budget ran out | `budget` |
| The run's `signal` was aborted | `stopped` |
| An assistant message with `stop_reason: "refusal"` | `refusal` |
| `rate_limit_event` with `status: "rejected"` | new: `rate-limited` |
| Exit without a `result`, `error_during_execution`, or a sign-in failure | The attempt throws, and the run ends `crashed` with the message, as an API error does today |

After `finish`, Claude Code usually ends with one short reply. specloop gives it 60 seconds, then
stops it. Stopping means SIGTERM to the process group, then SIGKILL after 5 seconds. If Claude Code
writes nothing for 10 minutes, specloop stops it and the attempt fails, so a hung process can't
hold the queue.

### Tokens, usage and budget

- **The budget stays specloop's.** The run's `Budget` counts tokens the same way on both backends:
  input includes cache reads and cache writes, as `ClaudeLLM` reports them. specloop adds each
  assistant message's `usage` as it arrives. When `budget.exceeded`, it stops the process and the
  attempt ends with `budget`. That is the same rule as `runAgent`, which checks before each model
  call. Either way one call can go over.
- **Count each model call once.** Claude Code writes one model response as several `assistant`
  lines, one per content block, that share a `message.id` and repeat the same `usage`. specloop
  counts usage once per id. That `usage` is the response's opening figure: its input is right, but
  its output is 3 to 24 tokens whatever the response wrote. Output tokens reach the budget only with
  the `result`, at the end of each attempt (smoke run 2).
- **Reconcile at the end.** The `result` message's `modelUsage` has "per-model totals ...
  including the main loop, subagents, and internal calls such as compaction". If it adds up to
  more than the streamed usage, specloop adds the difference, so the budget counts every call.
  Given the opening-figure `usage` above, this is where every attempt's output tokens are counted.
- **Dollars.** `result.total_cost_usd` is an estimate at API list prices. For subscribers the docs
  say "the session cost figure isn't relevant for billing purposes". specloop records it as the
  list-price equivalent, so a run on either backend can be compared. On the subscription the
  amount billed is $0, unless usage credits are on (see below).
- **`--max-budget-usd` is not used.** It is a dollar estimate. The token budget is specloop's
  rule on both backends.
- **Expect different token counts.** Claude Code caches the whole conversation. The `api` backend
  caches only the system prompt (see RESULTS.md, "Conversation history is not prompt-cached"). So
  on Claude Code most input should show up as cache reads.
- **Eval records.** For a claude-code run, the eval harness saves the raw stream of each attempt as
  its trace. It counts model calls by distinct `message.id` and checks the served model with each
  assistant message's `message.model`, as `serving_substitution` does today.

### Model, effort and the system prompt

- **Model and effort** come from the project's `model` and `effort` settings, as for `ClaudeLLM`.
  Always pass `--effort`: Claude Code's own default for Opus 5.5 is `medium`, while specloop's is
  `high`. `CLAUDE_CODE_EFFORT_LEVEL` would override `--effort`, so it is removed from the
  environment, and the start check compares `init`'s `effort` with the setting.
- **Thinking** is adaptive by default in Claude Code for these models, as `ClaudeLLM` sets it.
- **System prompt: replace, don't append.** `--system-prompt-file` gets the same text the `api`
  backend sends: `testAgentSystem` or `builderSystem`. With identical prompts, a change in eval
  results comes from the loop, not from the instructions. The alternative,
  `--append-system-prompt-file`, keeps Claude Code's own system prompt and adds specloop's after
  it. That prompt is written for an interactive coding assistant with tools these agents don't
  have, and it adds tokens to every call. Appending is the fallback if the smoke run shows a
  replaced prompt doesn't work with a subscription login.
- **The constitution** ([projects phase 2](projects.md#phase-2)) is already part of that text:
  `testAgentSystem` and `builderSystem` end with the project's constitution inside
  `<constitution>` tags. Replacing the system prompt passes it on unchanged, and the Claude Code
  backend adds nothing of its own. With Claude Code's default prompt kept, the same role prompt,
  constitution included, would go through `--append-system-prompt-file`.
- **Never through CLAUDE.md.** Claude Code would normally load CLAUDE.md files from the folder
  tree and the user's home. specloop turns that off (`CLAUDE_CODE_DISABLE_CLAUDE_MDS=1`, an empty
  `cwd`), so the only
  project rules the agents see are the ones specloop puts in the system prompt. A CLAUDE.md that
  describes the project's `src/` or `tests/` must not reach the wrong agent.
- **One change at a time.** The eval set now runs with the constitution by default
  (`SPECLOOP_EVAL_CONSTITUTION=off` withholds it). Compare a claude-code eval run only with an
  `api` run that used the same constitution setting.

### Subscription usage limits

What the docs say:

- Pro and Max have "a five-hour session limit and a weekly limit", and "These limits are shared
  across Claude and Claude Code". specloop's runs use the same allowance as the user's chats and
  their own Claude Code sessions.
- Anthropic publishes no token figures for these limits. Claude Code shows usage as percentages:
  `/usage` and `/status` interactively, `rate_limits.five_hour` and `rate_limits.seven_day`
  (`used_percentage`, `resets_at`) in the status line, and `rate_limit_event` (`status`,
  `resetsAt`, `utilization`) in the SDK stream.
- Pro, Max and the API all default to Opus 5.5 in Claude Code, so Pro can run specloop's default
  model.
- At the limit, Claude Code offers ways to keep going that cost money: usage credits on the
  subscription, or API credits from a Console account, which are "billed at standard API rates".
  The other choice is to wait for the reset. On Pro it may finish the step in progress, "up to
  once per weekly usage period". Usage credits are opt-in, in claude.ai's settings.

What specloop does:

- **Never spend past the limit.** If usage credits are on, a run past the limit is billed as extra
  usage, which is the thing this backend exists to avoid. The setup docs tell the user to leave
  usage credits off. When a `rate_limit_event` has `status: "rejected"`, or `isUsingOverage:
  true` (credits are paying for the run), specloop stops the attempt. The run ends with a new
  status, `rate-limited`, with the reset time.
- **Never sit and wait.** Claude Code can wait for the reset and then continue. specloop stops
  instead, so a run never holds the queue for hours without anyone seeing it.
- **Show it.** The dashboard shows `plan-usage` events, for example "5-hour limit 80% used, resets
  15:00", and a `retry` event while Claude Code retries a rate-limited request.
- **Pause the queue (phase 2).** The limit is per account, so after a `rate-limited` run the
  server keeps the remaining queued claude-code runs waiting until a minute after the reset time,
  then starts them. API and demo runs go on. The dashboard shows the wait on each held run, with a
  **Start now** button (`POST /queue/resume`).

**The eval set.** On the `api` backend the full set is 45 runs. Without the constitution that was
about 1.26M tokens (308k of them output), $9.33 at list prices and 16 minutes at 4 runs in
parallel. With the constitution, which the set now uses, a run costs about 17% more (median 34k
tokens and $0.24 against 25k and $0.18). How much of a 5-hour window or a week that is on a
subscription is unknown: Anthropic doesn't publish the conversion. Pro is the
smallest plan, so assume a full set doesn't fit in one window there, and that it would use a large
share of a week that the user also needs for their own work, until a measurement says otherwise.
To find out:

1. Run one case once with the user's approval. Read `utilization` before and after, from
   `rate_limit_event` or `/usage`.
2. Extrapolate to the full set and decide how much of it fits in a window.
3. Run claude-code evals with `--concurrency 1`, on a subset (`SPECLOOP_EVAL_CASES`), and stop at
   the first `rate-limited` run. The runner already resumes where it stopped.

Claude-code results get their own variant and are never mixed into `baseline`: the loop around
the model differs, so the numbers aren't comparable without saying so. The terms also say
"Advertised usage limits for Pro, Max, and Ultra plans assume ordinary, individual usage of
Claude Code and the Agent SDK". Repeated full eval sweeps on a subscription are a poor fit for
that, which is another reason to keep subscription evals small.

### Anthropic's terms

What the docs say, quoted:

- From [legal and compliance](https://code.claude.com/docs/en/legal-and-compliance), "Authentication
  and credential use":
  - "OAuth authentication is intended exclusively for purchasers of Claude Free, Pro, Max, Ultra,
    Team, and Enterprise subscription plans and is designed to support ordinary use of Claude
    Code and other native Anthropic applications."
  - "Developers building products or services that interact with Claude's capabilities, including
    those using the Agent SDK, should use API key authentication through Claude Console or a
    supported cloud provider."
  - "Anthropic does not permit third-party developers to offer Claude.ai login into their own
    applications, or to route requests through Free, Pro, Max, or Ultra plan credentials on
    behalf of their users."
  - "Moreover, developers may not collect, store, or intermediate Claude.ai credentials or session
    tokens — sign-in to a Claude account must complete through Anthropic's own flow."
  - "Nor does it prevent an end user from signing in to the unmodified Claude Code binary with
    their own Claude subscription".
- Same page, on offering Claude Code in a product: "The Claude Code binary must not be modified",
  and "Customers may not pay for, resell, or intermediate Claude usage on their end users'
  behalf."
- Same page, usage policy: "Advertised usage limits for Pro, Max, and Ultra plans assume ordinary,
  individual usage of Claude Code and the Agent SDK."
- From the [Agent SDK overview](https://code.claude.com/docs/en/agent-sdk/overview): "Unless
  previously approved, Anthropic does not allow third party developers to offer claude.ai login
  or rate limits for their products, including agents built on the Claude Agent SDK. Use the API
  key authentication methods described in the Quickstart instead."
- The docs don't say anything specific about running `claude -p` from your own script on your own
  subscription. The authentication page does expect scripted use: it describes
  `claude setup-token` "For CI pipelines, scripts, or other environments where interactive browser
  login isn't available", with a token that "authenticates with your Claude subscription".

What this means for specloop:

- **Allowed, as written: personal, local use.** The user runs specloop on their own machine for
  their own projects, and specloop starts the unmodified `claude` binary, which the user signed
  in to through Anthropic's own flow. That is an end user signing in to the unmodified binary
  with their own subscription.
- **Not allowed: offering it to others.** A hosted specloop, a shared team server, or specloop
  shipped as a product where other people's runs use someone's subscription, or where specloop
  signs people in. Those must use the `api` backend with API keys, or Bedrock, Vertex or Foundry.
- **Rules the code follows:**
  - specloop never reads, copies, stores or forwards Claude credentials or tokens.
    `CLAUDE_CODE_OAUTH_TOKEN` isn't passed through, and the Docker option (B) is out partly for
    this reason.
  - specloop runs the user's own installed `claude`. It never patches it or switches off its
    sign-in methods.
  - The server refuses the `claude-code` backend unless it listens on loopback only. It does by
    default (`HOST=127.0.0.1` in `apps/server/src/main.ts`), so setting `HOST` to anything else
    turns the backend off with a clear message.
  - The README says the backend is for personal, local use and links this section.
- **Why the CLI and not the Agent SDK.** The Agent SDK would be easier to build on: typed
  messages, in-process MCP tools (`createSdkMcpServer`), `tools: []`, `settingSources: []`. It
  starts a Claude Code binary it bundles. But the terms name the Agent SDK as something developers
  "should use API key authentication" for, while starting the user's own unmodified `claude`
  binary is the case they explicitly allow. The CLI also adds no new dependency. The CLI costs
  one extra piece, a local MCP endpoint, which this design needs anyway.
- This is a reading of the docs on 2026-12-14, not legal advice. The pages show no dates and the
  policy has changed before, so re-read them before building phase 1 and before any change in
  who uses specloop. If in doubt, ask Anthropic.

## Settings

A new project setting, following the [projects](projects.md) rules: named after what it sets,
falling back to an env var and then the package default.

```ts
interface RunSettings {
  // ...existing settings
  /** Which agent loop runs the agents. Default "api". */
  backend: "api" | "claude-code";
}
```

```json
{ "id": "shop", "root": "/home/me/repos/shop", "settings": { "backend": "claude-code" } }
```

- **Per project, with an env fallback** (`SPECLOOP_BACKEND`). `model` and `effort` are already
  per project, and the backend belongs with them. A personal project can use the subscription
  while the eval project stays on `api`, and the default leaves every existing setup and the
  published eval numbers unchanged.
- `model`, `effort`, `maxIterations` and `tokenBudget` mean the same thing on both backends.
- The path to the binary is a server setting, `SPECLOOP_CLAUDE_BIN` (default `claude`), not a
  project setting: it describes the machine, not the project.
- **Check before queueing.** `RunManager.start` checks credentials before it queues a run. For
  `claude-code` that becomes: `claude --version` is at least the version the smoke run was made
  with, and `claude auth status` reports `"loggedIn": true` and `"authMethod": "claude.ai"`.
  Otherwise the request fails with "Claude Code is not signed in. Run `claude auth login`." Both
  commands are free.
- `RunMeta` and the `run-start` event gain `backend`. The dashboard shows "Claude subscription" or
  "API" on the run, and `GET /projects/:project` reports the setting and its source like the
  others.
- **Not in phase 1:** choosing the backend per run from the dashboard, for example switching to
  the API when the subscription window is used up.

## Phase 1

Build the backend behind the setting, prove it for free, then make one smoke run with approval.

Code:

- `packages/agents/src/loop.ts`: the `AgentLoop` interface, `apiLoop(llm)` around `runAgent`, and
  `callTool` moved out of `runAgent`. `AgentStop` gains `rate-limited`.
- `packages/agents/src/claude-code.ts` (new): `ClaudeCodeLoop`, with the process, the stream
  reader, the start check, the budget and the event mapping, and `claudeCodeStatus`, the free check
  before queueing. `packages/agents/src/tool-server.ts` (new): the MCP endpoint.
- `packages/agents/src/agents.ts` and `run-feature.ts`: take an `AgentLoop` instead of an `LLM`.
  `RunStatus` gains `rate-limited`. The new `retry` and `plan-usage` events.
- `packages/agents/package.json`: `@modelcontextprotocol/sdk` for the MCP endpoint.
- `apps/server/src/projects.ts`, `runner.ts`, `main.ts`: the `backend` setting, the check before
  queueing, `SPECLOOP_CLAUDE_BIN`, and refusing `claude-code` when the server doesn't listen on
  loopback only.
- `apps/web`: show the backend, `rate-limited`, `retry` and `plan-usage`. `stopText` must cover
  the new stop.
- `evals`: not changed. The eval harness's files are approved by hash (`--approve-harness`), so a
  backend option for it waits until the smoke run shows the backend works. The smoke run doesn't
  need it: the eval cases already work as a server project.
- READMEs: installing and signing in to Claude Code in WSL, keeping usage credits off, and the
  personal-use rule.

Tests, all free:

- A fake `claude`: a small Node script that reads its arguments, connects to the MCP server named
  in `--mcp-config` and writes scripted `stream-json`. Through it, test:
  - a full `runFeature` on the claude-code backend
  - a builder that asks for `tests/…` or `../…` is refused, and the event says `refused`
  - the start check fails when `init` lists an extra tool, a missing server, a different model or
    an API key
  - the budget stops the process
  - the abort signal stops it
  - a `rejected` rate-limit event ends the run `rate-limited`
  - usage lines that share a `message.id` count once
  - API keys are removed from the child's environment
- Everything that exists keeps passing through `apiLoop`, unchanged.

Then, **only with the user's approval**, one smoke run of `evals/cases/01-slugify` on the
subscription, from the dashboard. It uses plan usage, not API credit. The eval cases as a project
on this backend:

```json
{ "id": "evals", "name": "Eval cases", "root": "evals", "specsDir": "cases",
  "settings": { "backend": "claude-code" } }
```

It answers the open questions below and records how much of the 5-hour window one run uses.

Not in phase 1: the queue pausing until the reset (phase 2), any claude-code eval beyond the
smoke run, choosing the backend per run, and running `claude` inside an OS sandbox or container.

## Smoke run 1

Claude Code 2.1.332, installed natively in WSL, signed in on a Pro plan; `01-slugify` from the
dashboard's API on Opus 5.5. The run ended `crashed` after under a second:
`claude-code start check failed: tool mcp__specloop__write_file is missing; …; specloop's tool
server is not loaded; plugins are loaded: cc-plugin-agents-md, …`. Claude Code had written only its
`init` message when specloop stopped it. No reply came back, and the attempt used no turns.

What it showed:

- `init` lists `tools: []` and `mcp_servers: []`: `--safe-mode` drops the `--mcp-config` server.
- Claude Code loads plugins of its own (`…@builtin`), even with `--safe-mode`.
- `apiKeySource` is `"none"` on a subscription login, `model` is the requested model, and `init`
  has no `effort` or `apiProvider` field.

The fix was found and checked for free. Claude Code ran with specloop's real tool server and
`HTTPS_PROXY` pointed at a closed local port (loopback exempt), so it could start and report its
`init` but no request could reach Anthropic. After `init`, only `api_retry` messages followed.
With `--restricted` and without `--safe-mode`, `init` lists exactly specloop's tools and the
`specloop` server, `connected`, with no skills and no slash commands. Then specloop's own
`ClaudeCodeLoop` ran the same way: the start check passed on the real `init`, the retries came
through as `retry` events, and the stop signal ended the attempt. That `init` is now a test
fixture (`packages/agents/test/fixtures/claude-code-2.1.332-init.json`).

Not verified: that `CLAUDE_CODE_DISABLE_CLAUDE_MDS` keeps a CLAUDE.md out. Claude Code reads it
while building a request, which neither `init` nor the debug log shows. In practice the working
folder is an empty temp folder and the user has no `~/.claude/CLAUDE.md`.

## Smoke run 2

The same run after the fix. It passed: the test agent wrote one test per clause, the builder wrote
`src/index.ts` and its own tests, ran `typecheck` and `own_tests` in the Docker sandbox, and all
three clauses passed in the first build.

| | |
|---|---|
| Time | 41 s (the API eval's slugify runs: 28 s) |
| Tokens | 29,956 input (cache reads and writes included), 3,045 output |
| Turns | test agent 3, builder 5 (Claude Code counts 5 and 7) |
| List-price equivalent | $0.058 + $0.076 = $0.13, Claude Code's own estimate. Not billed |
| Plan usage | the 5-hour window went from 91% to 92% used |

The plan was already at 91% of its 5-hour window from the user's other Claude use when the run
started, so Claude Code reported `allowed_warning` throughout. One easy run used about one
percentage point. `utilization` comes in whole points, so that is rough. The API evals' $0.06 for
this case was measured without the constitution, and one run is too few to say whether Claude Code
uses more tokens per run.

What else it showed:

- Opus 5.5 at `--effort high` runs on Pro. The responses had thinking blocks.
- The test agent wrote its three test files in one response, as three parallel `write_file` calls.
  The builder ran `typecheck` and `own_tests` in parallel. The tool server handled both.
- `rate_limit_event` carries `rateLimitType` (`five_hour`), `overageStatus` (`rejected` here,
  because usage credits are off), `isUsingOverage` and `unifiedWindows` as well as `status`,
  `resetsAt` (seconds) and `utilization`. After this run specloop also stops when
  `isUsingOverage` is true.
- Built-in plugins differ between sessions: the test agent's session had `cc-plugin-easel`, and the
  builder's didn't.
- New stream messages specloop ignores: `system`/`thinking_tokens` (an estimate while the model
  thinks).

## Open questions for the smoke run

1. ~~Does `system`/`init` arrive before the first model request?~~ Yes: in smoke run 1 and behind
   the closed proxy, `init` came first and the model requests after it.
2. ~~Does `--safe-mode` drop the `--mcp-config` server?~~ Yes. specloop now leaves it out and uses
   `--restricted` with environment switches (see [Smoke run 1](#smoke-run-1)).
3. ~~What does `apiKeySource` say on a subscription login?~~ `"none"`, as the CLI's own schema
   says; smoke run 1 confirmed it.
4. ~~Does `claude -p` write `rate_limit_event` messages to `stream-json`?~~ Yes, with the fields
   listed under [Smoke run 2](#smoke-run-2).
5. ~~Does one model response arrive as several `assistant` lines, and does `usage` repeat?~~ Yes,
   one line per content block, with the same `usage`, whose output count is only the opening
   figure. specloop counts it once and takes output tokens from the `result`.
6. ~~Does `--system-prompt-file` work with a subscription login?~~ Yes. Both agents followed
   specloop's own prompts.
7. ~~When a response hits its output limit in the middle of a `write_file` call, does Claude Code
   still send the cut-off call?~~ No. From the 2.1.332 binary's own text (checked for free, not
   seen in a run): Claude Code marks the response `toolCallCutAtOutputLimit` and tells the model
   "The cut fell inside a tool call, so that call did not run and nothing of it was kept. Make the
   call again in a shorter response: split long content across several smaller tool calls." That
   matches `runAgent`, which refuses such calls.

## Phase 2

Built, and tested for free:

- **The queue pause** (`apps/server/src/runner.ts`). `runFeature` returns `resetsAt` with a
  `rate-limited` run. The server records it on the run, holds the queued claude-code runs
  (`waitingUntil`) until a minute after it, and starts them by itself then. `GET /queue` and
  `POST /queue/resume`; the run stream sends `meta` events, so an open run page sees a run start
  or stop waiting. A restart forgets the pause: the next claude-code run would meet the limit at
  once, at no cost, and pause the queue again.
- **`--backend claude-code` for the eval runner.** `RecordingLoop` (`evals/src/record.ts`) keeps
  the same record as `RecordingLLM`: one call record per agent attempt, with its usage split by
  cache and the models that served it (`usageDetail` and `models` on Claude Code's results), and
  a trace built from each attempt's prompt, text and tool calls. The runner refuses `baseline` and
  the scripted models with this backend, runs one case at a time, checks Claude Code for free
  before starting, and stops at the first case that meets the plan's limit. That case lands in
  `errors.jsonl` as `rate_limited`, so a resume re-runs it. The summary says when a variant ran on
  Claude Code, since its costs are list-price equivalents with 1-hour cache writes priced as
  5-minute ones. The eval self-test runs a case through the real `ClaudeCodeLoop` with the fake
  CLI: the oracle scores `ref_pass` 1, and a limit becomes a `rate_limited` error.
- **The harness gate.** These are harness files, so `run-eval.mjs` refuses to run until a human
  reviews the change and passes `--approve-harness` once. (`pnpm-lock.yaml`, changed in phase 1,
  had already tripped it.)

The user approved the harness change, and the first claude-code eval ran on 2026-12-14: one run of
`01-slugify` as variant `v2`. It passed every hidden reference test, and every check on the
agents' work scored as on the API, in 46 seconds and 30k tokens, against 33–37 seconds and
13–21k tokens on the API (`v1`). The extra tokens are almost all cache reads and writes. The
numbers are in [the eval results](../../evals/RESULTS.md#claude-code-backend).
