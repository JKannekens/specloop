import type { Clause } from "@specloop/core";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ApiError, OfflineError, type ProjectDetail, type ProjectToolchain, type RunMeta, type StoredEvent, type ToolchainSearch, type ToolchainTry } from "../src/api.js";
import { SettingsList } from "../src/pages/projects.js";
import { ToolchainView } from "../src/pages/toolchain.js";
import { ErrorCard } from "../src/components/ui.js";
import { versionsFor } from "../src/pages/code.js";
import { testFileFor } from "../src/pages/clause-drawer.js";
import { LiveView, ReplayView } from "../src/pages/run.js";
import { Outcome, pipelineSteps } from "../src/pages/run-parts.js";
import { RunsView } from "../src/pages/runs.js";
import { timeOfDay } from "../src/format.js";
import { deriveRun, isStep } from "../src/run-model.js";
import { demoEvents } from "./demo-run.js";

/** Markup as plain text, so assertions read like what's on screen. */
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").replace(/\s+/g, " ");

const meta = (over: Partial<RunMeta> = {}): RunMeta => ({
  id: "ce7d702a-965c-489a-9a61-3e690304e92a",
  project: "examples",
  feature: "002-slugify",
  mode: "demo",
  model: "scripted",
  state: "passed",
  createdAt: 1,
  startedAt: demoEvents[0]!.at,
  endedAt: demoEvents.at(-1)!.at,
  limits: { iterations: 4, tokens: 3_000_000 },
  result: { iterations: 2, passed: 3, total: 3, vacuous: ["US1-AS3"], tokens: { input: 7000, output: 1400 } },
  eventCount: demoEvents.length,
  ...over,
});

const clause = (id: string, given: string): Clause => ({
  id,
  kind: "acceptance",
  text: "",
  story: "US1",
  gwt: { given, when: "slugify is called", then: "it works" },
  clarifications: [],
  hash: "h",
  source: { file: "spec.md", line: 1 },
});
const clauses = new Map([["US1-AS2", clause("US1-AS2", 'text such as "a  --  b!"')]]);
const upTo = (pred: (e: StoredEvent) => boolean) => demoEvents.slice(0, demoEvents.findIndex(pred) + 1);

describe("live view", () => {
  it("shows the builder at work, with the feedback it got and the refused calls", () => {
    const events = upTo((e) => e.type === "agent-start" && e.agent === "builder" && e.iteration === 2);
    const html = text(
      renderToStaticMarkup(<LiveView meta={meta({ state: "running", endedAt: undefined, result: undefined })} events={events} clauses={clauses} title="Slugify" connection="live" />),
    );
    expect(html).toContain("Slugify Running · builder attempt 2");
    expect(html).toContain("Stop run");
    expect(html).toContain("2 / 3 passing");
    expect(html).toContain("4 · Build #1 ✗ 2 / 3 passed");
    expect(html).toContain("5 · Build #2 ● thinking…");
    expect(html).toContain("US1-AS2 · failed in build #1 AssertionError: expected 'a------b!' to be 'a-b'");
    expect(html).toContain("test-agent · write_file src/index.ts");
    expect(html).toContain("builder · read_file tests/US1-AS1.test.ts");
    expect(html).toContain('Given text such as "a -- b!", when slugify is called, then it works'); // spaces collapsed by text()
    expect(html).toContain("Build 2 of 4");
    expect(html).not.toContain("Reconnecting");
  });

  it("says when the stream is reconnecting", () => {
    const html = text(renderToStaticMarkup(<LiveView meta={meta({ state: "running" })} events={demoEvents.slice(0, 5)} clauses={clauses} title="Slugify" connection="reconnecting" />));
    expect(html).toContain("Reconnecting");
    expect(html).toContain("picks up after event 5");
  });

  it("says when a queued run waits for the Claude plan's limit, and offers to start it now", () => {
    const until = Date.UTC(2026, 11, 14, 14, 41);
    const queued = meta({ state: "queued", backend: "claude-code", waitingUntil: until, startedAt: undefined, endedAt: undefined, result: undefined });
    const html = text(renderToStaticMarkup(<LiveView meta={queued} events={[]} clauses={clauses} title="Slugify" connection="live" />));
    expect(html).toContain(`Queued · waits for the Claude plan's limit, until ${timeOfDay(until)}`);
    expect(html).toContain(`This one starts at ${timeOfDay(until)}`);
    expect(html).toContain("Start now");
  });
});

describe("replay view", () => {
  it("opens at the end of a finished run", () => {
    const html = text(renderToStaticMarkup(<ReplayView meta={meta()} events={demoEvents} clauses={clauses} title="Slugify" at={null} setAt={() => {}} />));
    expect(html).toContain("✓ Passed in 2 builds");
    expect(html).toContain("All 3 clauses pass after 2 builds");
    expect(text(html)).toContain("The test for US1-AS3 passed before any code existed, so it doesn't check anything. Worth tightening");
    const steps = demoEvents.filter(isStep).length;
    expect(html).toContain(`event ${steps} / ${steps}`);
    expect(html).toContain("8,400");
  });

  it("shows the run as it was at a chosen event", () => {
    const verify1 = demoEvents.find((e) => e.type === "verify")!.seq;
    const html = text(renderToStaticMarkup(<ReplayView meta={meta()} events={demoEvents} clauses={clauses} title="Slugify" at={verify1} setAt={() => {}} />));
    expect(html).toMatch(/event \d+ \/ \d+/);
    expect(html).toContain("4 · Build #1 ✗ 2 / 3 passed");
    expect(html).not.toContain("Build #2 ✓");
  });
});

describe("outcomes", () => {
  const view = deriveRun(demoEvents);
  const outcome = (over: Partial<RunMeta>, v = view) => text(renderToStaticMarkup(<Outcome meta={meta(over)} view={v} />));

  it("explains each way a run can end", () => {
    expect(outcome({ state: "failed" })).toContain("kept failing");
    expect(outcome({ state: "budget-exceeded" })).toContain("Stopped at the 3,000,000 token budget");
    expect(outcome({ state: "stopped" })).toContain("You stopped this run during build #2");
    expect(outcome({ state: "interrupted" })).toContain("The server stopped during this run");
    expect(outcome({ state: "crashed", error: "Error: spawn docker ENOENT" })).toContain("Error: spawn docker ENOENT");
    expect(outcome({ state: "agent-stopped" })).toContain("stopped with a refusal");
    const resetsAt = Date.UTC(2026, 11, 14, 14, 40);
    const limited = outcome({ state: "rate-limited", backend: "claude-code", resetsAt });
    expect(limited).toContain(`The limit resets at ${timeOfDay(resetsAt)}`);
    expect(limited).toContain("Queued claude-code runs wait until then");
    const blocked = deriveRun([
      { seq: 1, at: 1, type: "blocked", issues: [{ level: "error", code: "needs-clarification", message: "expiry period not specified", ref: "FR-003" }] },
    ]);
    expect(outcome({ state: "blocked" }, blocked)).toContain("FR-003 expiry period not specified");
  });

  it("marks every pipeline step of a finished run", () => {
    expect(pipelineSteps(view, true).map((s) => `${s.label}: ${s.text}`)).toEqual([
      "Validate: ✓ Ready",
      "Hidden tests: ✓ 3 files, 2 turns",
      "Red check: ! 1 test passes without code",
      "Build #1: ✗ 2 / 3 passed",
      "Build #2: ✓ 3 / 3 passed",
    ]);
  });
});

describe("runs list", () => {
  it("summarizes runs and fills in the running one from its events", () => {
    const running = meta({ id: "run-b", state: "running", endedAt: undefined, result: undefined });
    const until = Date.UTC(2026, 11, 14, 14, 41);
    const runs = [
      running,
      meta({ id: "run-c", state: "queued", startedAt: undefined, endedAt: undefined, result: undefined }),
      meta({ id: "run-d", state: "queued", backend: "claude-code", waitingUntil: until, startedAt: undefined, endedAt: undefined, result: undefined }),
      meta({ id: "run-a" }),
    ];
    const live = { id: "run-b", view: deriveRun(upTo((e) => e.type === "verify")) };
    const html = text(renderToStaticMarkup(<RunsView runs={runs} features={[{ id: "002-slugify", title: "Slugify", stories: 1, clauses: 7, tasks: 2, blocked: false }]} live={live} />));
    expect(html).toContain("Running 1 2 queued behind it");
    expect(html).toContain("Passed 1 of 1 finished run");
    expect(html).toContain("All 4");
    expect(html).toContain("Active 3");
    expect(html).toContain(`waits for the plan's limit, until ${timeOfDay(until)}`);
    expect(html).toContain("2 / 3"); // the running run, from its events
    expect(text(html)).toContain("3 / 3 1 test passes without code");
    expect(html).toContain("waiting");
  });
});

describe("files", () => {
  const snaps = [
    { stage: "tests" as const, iteration: 1, files: ["tests/US1-AS1.test.ts", "tests/US1-AS10.test.ts"] },
    { stage: "src" as const, iteration: 1, files: ["src/index.ts"] },
    { stage: "src" as const, iteration: 2, files: ["src/index.ts", "src/util.ts"] },
  ];

  it("offers each build of a file and the diff between builds", () => {
    expect(versionsFor(snaps, "src/index.ts").map((v) => v.label)).toEqual(["Diff #1 → #2", "Build #1", "Build #2"]);
    expect(versionsFor(snaps, "src/util.ts").map((v) => v.label)).toEqual(["Build #2"]);
    expect(versionsFor(snaps, "tests/US1-AS1.test.ts").map((v) => v.label)).toEqual(["Tests"]);
  });

  it("finds a clause's test file without matching a longer id", () => {
    expect(testFileFor(snaps[0]!.files, "US1-AS1")).toBe("tests/US1-AS1.test.ts");
    expect(testFileFor(snaps[0]!.files, "US1-AS2")).toBeUndefined();
  });
});

describe("error cards", () => {
  it("tells you how to start the server, or how to sign in for Claude runs", () => {
    const offline = text(renderToStaticMarkup(<ErrorCard error={new OfflineError()} retry={() => {}} />));
    expect(offline).toContain("Server offline");
    expect(offline).toContain("pnpm -r build && pnpm --filter @specloop/server start");
    expect(offline).toContain("Retry");

    const creds = new ApiError("No Claude credentials found. Run `ant auth login`, or set ANTHROPIC_API_KEY.", 400);
    const unavailable = text(renderToStaticMarkup(<ErrorCard error={creds} />));
    expect(unavailable).toContain("Claude unavailable");
    expect(unavailable).toContain("ant auth login");

    expect(text(renderToStaticMarkup(<ErrorCard error={new ApiError("Run not found", 404)} />))).toContain("Not found Run not found");
  });
});

describe("project settings", () => {
  it("says where each setting came from", () => {
    const p = {
      id: "shop",
      name: "Shop",
      specsDir: "specs",
      settings: { toolchain: "typescript-vitest", backend: "claude-code", model: "claude-opus-5-5", effort: "xhigh", maxIterations: 6, tokenBudget: 500_000 },
      sources: { toolchain: "default", backend: "env", model: "default", effort: "project", maxIterations: "project", tokenBudget: "env" },
      constitution: null,
      features: 2,
    } satisfies ProjectDetail;
    const html = text(renderToStaticMarkup(<SettingsList p={p} />));
    expect(html).toContain("Model default claude-opus-5-5");
    expect(html).toContain("Effort set for this project xhigh");
    expect(html).toContain("Token budget from SPECLOOP_MAX_TOKENS 500,000");
    expect(html).toContain("Runs on from SPECLOOP_BACKEND Claude Code · subscription");
    // A server without `sources` still shows the values.
    const { sources: _s, ...old } = p;
    expect(text(renderToStaticMarkup(<SettingsList p={old} />))).toContain("Effort xhigh");
  });
});

describe("runs on a project's existing code", () => {
  // The events of a project run: built on a commit, a regression in build 1, fixed in build 2.
  const results = (status: "passed" | "failed") => [{ id: "US1-AS1", status, tests: [], failures: status === "failed" ? ["expected 5 to be 3"] : [] }];
  const summary = (status: "passed" | "failed") => ({ results: results(status), passed: status === "passed" ? 1 : 0, total: 1, allPassed: status === "passed" });
  const events: StoredEvent[] = [
    { seq: 1, at: 1000, type: "prepare", step: "snapshot", commit: "4fcd2701e3b", files: 42, seconds: 0 },
    { seq: 2, at: 2000, type: "prepare", step: "dependencies", cached: false, seconds: 31 },
    { seq: 3, at: 2100, type: "run-start", targets: ["US1-AS1"], model: "claude-opus-5-5", sandbox: "docker", limits: { iterations: 4, tokens: 3_000_000 } },
    { seq: 4, at: 2200, type: "baseline", passed: 12, failed: 1, failing: ["src/db.test.ts > connects"], typecheck: true, seconds: 4 },
    { seq: 5, at: 2300, type: "agent-start", agent: "test-agent", iteration: 1 },
    { seq: 6, at: 2400, type: "agent-end", agent: "test-agent", iteration: 1, stop: "finished", turns: 2, summary: "" },
    { seq: 7, at: 2500, type: "agent-start", agent: "builder", iteration: 1 },
    { seq: 8, at: 2600, type: "agent-end", agent: "builder", iteration: 1, stop: "finished", turns: 3, summary: "" },
    {
      seq: 9,
      at: 2700,
      type: "verify",
      iteration: 1,
      summary: summary("passed"),
      regressions: [{ name: "src/math.test.ts > adds", message: "expected -1 to be 5" }],
      typecheck: true,
    },
  ];

  it("shows where the run started, the project's suite there, and regressions", () => {
    const view = deriveRun(events);
    expect(view.project).toMatchObject({ commit: "4fcd2701e3b", files: 42, depsCached: false, baseline: { passed: 12, failed: 1 } });
    const lines = view.timeline.map((t) => t.text);
    expect(lines).toContain("project at 4fcd270 · 42 files");
    expect(lines).toContain("dependencies installed in 31 s");
    expect(lines).toContain("project's tests before the feature · 12 pass, 1 fail");
    expect(lines).toContain("verify #1 · 1/1 passed · 1 regression");
    expect(view.timeline.find((t) => t.text.startsWith("verify #1"))?.tone).toBe("bad");
    expect(view.feedback).toMatchObject({ iteration: 1, regressions: [{ name: "src/math.test.ts > adds" }] });
    expect(pipelineSteps(view, false).find((s) => s.label === "Build #1")).toMatchObject({ text: "✗ 1 / 1 passed, 1 regression", tone: "bad" });
  });

  it("offers the patch when the run passed, and explains a run that only broke the project's tests", () => {
    const project = { code: "project" as const, baseCommit: "4fcd2701e3b", mode: "claude" as const };
    const passed = text(
      renderToStaticMarkup(
        <Outcome meta={meta({ ...project, result: { iterations: 2, passed: 1, total: 1, vacuous: [], tokens: { input: 1, output: 1 }, regressions: 0, changed: 2 } })} view={deriveRun(events)} />,
      ),
    );
    expect(passed).toContain("Every test of the project that passed at 4fcd270 still passes.");
    expect(passed).toContain("Download patch");
    expect(passed).toContain("Patch with acceptance tests");
    const failed = text(
      renderToStaticMarkup(
        <Outcome
          meta={meta({ ...project, state: "failed", result: { iterations: 4, passed: 1, total: 1, vacuous: [], tokens: { input: 1, output: 1 }, regressions: 1, changed: 1 } })}
          view={deriveRun(events)}
        />,
      ),
    );
    expect(failed).toContain("Every clause passes, but 1 test of the project that passed at 4fcd270 fails now.");
  });

  it("says in the run's header which commit it built on", () => {
    const html = text(
      renderToStaticMarkup(
        <LiveView meta={meta({ code: "project", baseCommit: "4fcd2701e3b", toolchain: "typescript-vitest", dirty: true, state: "running" })} events={events} clauses={clauses} title="Clamp" connection="live" />,
      ),
    );
    expect(html).toContain("builds on 4fcd270 · uncommitted changes left out");
    expect(html).toContain("toolchain typescript-vitest");
    expect(html).toContain("regression · src/math.test.ts > adds");
    expect(html).toContain("Builder Attempt 1 done · 3 turns · changes the project, not its tests");
    expect(html).not.toContain("writes src/ only");
    expect(html).toContain("At 4fcd270 : 12 pass, 1 fail.");
    expect(html).toContain("Failing before the feature, so not checked (often tests that need a network or a database): src/db.test.ts > connects");
    expect(html).toContain("Broken by build #1: src/math.test.ts > adds expected -1 to be 5");
  });

  it("lists the project settings for runs on existing code", () => {
    const p = {
      id: "shop",
      name: "Shop",
      specsDir: "specs",
      settings: { toolchain: "auto", model: "claude-opus-5-5", effort: "high", maxIterations: 4, tokenBudget: 3_000_000, code: "project", acceptanceDir: "tests/acceptance" },
      constitution: null,
      features: 1,
    } satisfies ProjectDetail;
    const html = text(renderToStaticMarkup(<SettingsList p={p} />));
    expect(html).toContain("Builds on the project's code at HEAD");
    expect(html).toContain("Toolchain auto · found by Claude, or picked from the project's files");
    expect(html).toContain("Acceptance tests tests/acceptance/<feature>/");
  });
});

describe("toolchain panel", () => {
  const description = {
    name: "python-pytest",
    image: "python:3.12-slim-bookworm",
    install: { command: "uv sync --frozen", inputs: ["uv.lock"], folders: [".venv"] },
    suite: { run: "pytest", report: "a.xml" },
    acceptance: { run: "pytest {dir}", report: "a.xml" },
    testFiles: ["test_*.py"],
  };
  const done: ToolchainTry = { state: "passed", toolchain: "python-pytest", commit: "0123456789", sandbox: "docker", createdAt: 1, endedAt: 2, checks: [{ id: "install", title: "The install works", ok: true, detail: "It left .venv." }], suite: { passed: 3, failed: 0, failing: [] }, samples: true };
  const nothing = () => {};
  const view = (over: Partial<ProjectToolchain>, error?: Error) => {
    const t: ProjectToolchain = { toolchain: "auto", source: "none", name: null, description: null, found: null, try: null, search: null, cannotFind: null, tokenLimit: 500_000, ...over };
    return renderToStaticMarkup(<ToolchainView t={t} actions={{ try: nothing, find: nothing, approve: nothing, stop: nothing }} error={error} />);
  };
  const show = (last: ToolchainTry | null, error?: Error) => {
    return view({ source: "settings", toolchain: "python-pytest", description, try: last }, error);
  };

  it("shows what will run before the first try", () => {
    const html = text(show(null));
    for (const s of ["Toolchain · python-pytest", "python:3.12-slim-bookworm", "uv sync --frozen", "pytest {dir}", "Not tried since the server started", "no model calls"]) expect(html).toContain(s);
  });

  it("shows a try that runs, passed or failed", () => {
    expect(show({ ...done, state: "running", checks: [] })).toMatch(/<button[^>]* disabled=""[^>]*>Trying…/);
    const passed = text(show(done));
    expect(passed).toContain("Every check passed 01234567");
    expect(passed).toContain("✓ The install works It left .venv.");
    expect(passed).not.toMatch(/no samples|without Docker|already fail/);

    const failed = text(show({ ...done, state: "failed", checks: [...done.checks, { id: "fails", title: "A test that fails counts as failed", ok: false, detail: "came back as passed" }], suite: { passed: 1, failed: 7, failing: ["a", "b", "c", "d", "e", "f", "g"] } }));
    expect(failed).toContain("1 of 2 checks failed");
    expect(failed).toContain("✗ A test that fails counts as failed · failed came back as passed");
    expect(failed).toContain("already fail, so runs don't count them as broken: a, b, c, d, e and 2 more.");
  });

  it("says what a try didn't prove", () => {
    expect(text(show({ ...done, samples: false }))).toContain("nothing shows yet that a failing test is seen as failing");
    expect(text(show({ ...done, sandbox: "local" }))).toContain("not in python:3.12-slim-bookworm");
    expect(text(show({ ...done, state: "failed", checks: [], error: "bad object" }))).toContain("Stopped 01234567");
    expect(text(show(null, new OfflineError()))).toContain(new OfflineError().message);
  });

  const search: ToolchainSearch = {
    id: "s",
    state: "approval",
    commit: "0123456789",
    model: "claude-opus-5-5",
    backend: "api",
    createdAt: 1,
    round: 1,
    proposal: { id: "p1", description, pinnedBy: "uv.lock", basedOn: [{ file: "uv.lock", shows: "the versions" }, { file: ".github/workflows/ci.yml", shows: "CI runs uv sync" }], officialImage: true },
    checks: [],
    tokens: { input: 90_000, output: 4_000 },
    log: [
      { at: 1, type: "reading", round: 1 },
      { at: 2, type: "tool", name: "read_file", target: "pyproject.toml", ok: true },
      { at: 3, type: "tool", name: "list_files", target: "", ok: true },
      { at: 4, type: "proposed", round: 1, image: description.image, install: description.install.command },
    ],
  };
  const approved = { at: 5, type: "approved", image: description.image, install: "pip install ." } as const;

  it("offers to find one, says what that uses, and why it can't", () => {
    const html = view({});
    expect(html).toContain(">Find the toolchain</button>");
    expect(text(html)).toContain("up to 500,000 tokens");
    const cannot = view({ cannotFind: "Finding a toolchain needs Docker." });
    expect(text(cannot)).toContain("Finding a toolchain needs Docker.");
    expect(cannot).not.toContain("<button");
    // A built-in toolchain that fits needs none of this.
    expect(view({ source: "built-in", name: "typescript-vitest", cannotFind: "It fits." })).toBe("");
  });

  it("asks for approval with the exact image and install, and what they're based on", () => {
    const html = text(view({ search }));
    for (const s of [
      "Waiting for your approval",
      "Claude Opus 5.5 · 94,000 tokens",
      "Nothing of this has run yet",
      "official · python:3.12-slim-bookworm",
      "Install, with network access uv sync --frozen",
      "uv.lock : the versions (pins the versions)",
      ".github/workflows/ci.yml : CI runs uv sync",
      "The project's tests pytest",
      "Approve and check",
      "Don't use it",
    ])
      expect(html).toContain(s);
    expect(html).not.toContain("changed what you approved");

    const other = text(
      view({
        search: {
          ...search,
          notice: "Docker isn't available.",
          proposal: { ...search.proposal!, officialImage: false },
          log: [...search.log, approved, { at: 6, type: "tried", round: 1, passed: 0, failed: ["The install works"], why: "No module named wheel" }],
        },
      }),
    );
    expect(other).toContain("not one of Docker's official images");
    expect(other).toContain("Claude changed what you approved before, because this check failed: The install works. No module named wheel");
    expect(other).toContain("Docker isn't available. Approve to try it again.");
    // It was approved before, so it may have run.
    expect(other).not.toContain("Nothing of this has run yet");

    const { install: _, ...noInstall } = description;
    const ready = text(view({ search: { ...search, proposal: { ...search.proposal!, description: noInstall } } }));
    expect(ready).toContain("Nothing in this runs with network access. The tests run in a container");
    expect(ready).toContain("There's nothing to install");
  });

  it("shows what a search is doing, and how it failed", () => {
    const reading = view({ search: { ...search, state: "reading" } });
    expect(text(reading)).toContain("Claude started reading the project read pyproject.toml listed the project proposal 1 on python:3.12-slim-bookworm");
    expect(reading).toContain(">Stop</button>");
    expect(text(view({ search: { ...search, state: "trying", checks: done.checks } }))).toContain("✓ The install works");

    const failed = view({ search: { ...search, state: "failed", error: "None of Claude's 4 proposals passed.", checks: [{ id: "suite", title: "The project's tests run", ok: false, detail: "no report" }] } });
    expect(text(failed)).toContain("None of Claude's 4 proposals passed.");
    expect(text(failed)).toContain("The project's tests run · failed no report");
    expect(text(failed)).toContain('"toolchain": {');
    expect(failed).toContain(">Search again</button>");
  });

  it("shows a found toolchain, and a new search next to it", () => {
    const found = { image: `${description.image}@sha256:abc`, basedOn: search.proposal!.basedOn, pinnedBy: "uv.lock", commit: "0123456789", savedAt: Date.now(), model: "claude-opus-5-5" };
    const t = { source: "found", name: description.name, description, found, try: done } as const;
    const html = view({ ...t, search: { ...search, state: "found" } });
    expect(text(html)).toContain("Found by Claude Opus 5.5 at 01234567 , just now.");
    expect(html).toContain("python:3.12-slim-bookworm@sha256:abc");
    expect(html).toContain(">Find again</button>");
    expect(text(html)).not.toContain("Finding the toolchain again");
    const again = view({ ...t, search });
    expect(text(again)).toContain("Finding the toolchain again Waiting for your approval");
    expect(again).not.toContain(">Find again</button>");
  });

  it("points a run whose project stopped working to its toolchain", () => {
    const blocked: StoredEvent[] = [{ seq: 1, at: 1, type: "blocked", issues: [{ level: "error", code: "project-suite", message: "The report .specloop/suite.xml isn't there." }] }];
    const run = { code: "project" as const, state: "blocked" as const, baseCommit: "4fcd2701e3b", toolchain: "python-pytest" };
    const html = text(renderToStaticMarkup(<Outcome meta={meta({ ...run, toolchainFound: true })} view={deriveRun(blocked)} />));
    expect(html).toContain("The project's tests didn't run The report .specloop/suite.xml isn't there.");
    expect(html).toContain("let Claude find its toolchain again. Open the project");
    expect(text(renderToStaticMarkup(<Outcome meta={meta(run)} view={deriveRun(blocked)} />))).not.toContain("let Claude find");
    expect(text(renderToStaticMarkup(<Outcome meta={meta({ ...run, state: "crashed", error: "Installing failed", toolchainFound: true })} view={deriveRun([])} />))).toContain("Installing failed");
  });
});
