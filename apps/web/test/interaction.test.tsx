// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { API, type RunMeta, type StoredEvent } from "../src/api.js";
import { useRunEvents } from "../src/hooks.js";
import { ClauseDrawer } from "../src/pages/clause-drawer.js";
import { LiveView, ReplayView } from "../src/pages/run.js";
import { Outcome } from "../src/pages/run-parts.js";
import { ToolchainPanel } from "../src/pages/toolchain.js";
import { RunsView } from "../src/pages/runs.js";
import { deriveRun, isStep } from "../src/run-model.js";
import { demoEvents } from "./demo-run.js";

const meta = (over: Partial<RunMeta> = {}): RunMeta => ({
  id: "run-1",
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
const steps = demoEvents.filter(isStep).length;
const pipeline = () => screen.getByLabelText("Pipeline").textContent ?? "";

beforeEach(() => history.replaceState(null, "", "/runs/run-1"));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function Replay() {
  const [at, setAt] = useState<number | null>(null);
  return <ReplayView meta={meta()} events={demoEvents} clauses={new Map()} title="Slugify" at={at} setAt={setAt} />;
}

describe("replay controls", () => {
  it("plays from the start, pauses, scrubs and jumps to an event", () => {
    vi.useFakeTimers();
    render(<Replay />);
    expect(screen.getByText(/^event/).textContent).toContain(`${steps} / ${steps}`);

    fireEvent.click(screen.getByRole("button", { name: "Play replay" }));
    expect(screen.getByText(/^event/).textContent).toContain(`1 / ${steps}`);
    expect(pipeline()).toContain("Validate✓ Ready");
    act(() => void vi.advanceTimersByTime(2500));
    const playing = Number(/event (\d+)/.exec(screen.getByText(/^event/).textContent!)![1]);
    expect(playing).toBeGreaterThan(1);

    fireEvent.click(screen.getByRole("button", { name: "Pause replay" }));
    act(() => void vi.advanceTimersByTime(10_000));
    expect(screen.getByText(/^event/).textContent).toContain(`${playing} / ${steps}`);

    fireEvent.change(screen.getByLabelText("Replay position"), { target: { value: "1" } });
    expect(screen.getByText(/^event/).textContent).toContain(`1 / ${steps}`);
    expect(pipeline()).toContain("Hidden testswaiting");
    expect(pipeline()).toContain("Build #1waiting");

    fireEvent.click(screen.getByRole("button", { name: /verify #1 · 2\/3 passed/ }));
    expect(pipeline()).toContain("Build #1✗ 2 / 3 passed");
    expect(pipeline()).not.toContain("Build #2");
    const table = within(screen.getByText("Clauses at this point").closest("section")!);
    expect(table.getAllByText("✗ failed")).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "4×" }));
    expect(screen.getByRole("button", { name: "4×" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("opens the clause drawer from the clause table", () => {
    render(<Replay />);
    fireEvent.click(screen.getByRole("button", { name: "US1-AS2" }));
    expect(new URLSearchParams(location.search).get("clause")).toBe("US1-AS2");
  });
});

describe("live view", () => {
  it("stops the run through the API", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify(meta({ state: "running" })), { status: 202 }));
    vi.stubGlobal("fetch", fetch);
    render(<LiveView meta={meta({ state: "running", result: undefined })} events={demoEvents.slice(0, 12)} clauses={new Map()} title="Slugify" connection="live" />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Stop run" })));
    expect(fetch).toHaveBeenCalledWith(`${API}/runs/run-1/stop`, { method: "POST" });
    expect(screen.getByRole("button", { name: "Stopping…" })).toHaveProperty("disabled", true);
  });

  it("filters the timeline", () => {
    render(<LiveView meta={meta({ state: "running", result: undefined })} events={demoEvents.slice(0, 20)} clauses={new Map()} title="Slugify" connection="live" />);
    fireEvent.click(screen.getByRole("button", { name: /^Refused/ }));
    const timeline = within(screen.getByText("Timeline").closest("section")!);
    const rows = timeline.getAllByText(/· refused$/);
    expect(rows.map((r) => r.textContent)).toEqual(["⊘ write_file src/index.ts · refused", "⊘ read_file tests/US1-AS1.test.ts · refused"]);
    expect(timeline.queryByText("run started · 3 target clauses")).toBeNull();
  });
});

describe("applying a run on existing code", () => {
  const project = { code: "project" as const, baseCommit: "4fcd2701e3b", mode: "claude" as const };
  const passed = meta({ ...project, result: { iterations: 1, passed: 3, total: 3, vacuous: [], tokens: { input: 1, output: 1 }, regressions: 0, changed: 1 } });

  it("commits it to a new branch through the API and says where it went", async () => {
    const applied = { branch: "specloop/002-slugify-run-1", commit: "9f8e7d6c5b4a39281706f5e4d3c2b1a098765432", at: 2 };
    const fetch = vi.fn(async () => new Response(JSON.stringify({ ...passed, applied }), { status: 201 }));
    vi.stubGlobal("fetch", fetch);
    render(<Outcome meta={passed} view={deriveRun(demoEvents)} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Apply to a branch" })));
    expect(fetch).toHaveBeenCalledWith(`${API}/runs/run-1/apply`, { method: "POST" });
    const outcome = screen.getByLabelText("Outcome").textContent ?? "";
    expect(outcome).toContain("on the new branch specloop/002-slugify-run-1 (commit 9f8e7d6)");
    expect(outcome).toContain("git switch specloop/002-slugify-run-1");
    expect(screen.queryByRole("button", { name: "Apply to a branch" })).toBeNull();
  });

  it("shows why the server refused", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "The branch specloop/002-slugify-run-1 already exists" }), { status: 409 })));
    render(<Outcome meta={passed} view={deriveRun(demoEvents)} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Apply to a branch" })));
    expect(screen.getByRole("alert").textContent).toBe("The branch specloop/002-slugify-run-1 already exists");
    expect(screen.getByRole("button", { name: "Apply to a branch" })).toHaveProperty("disabled", false);
  });

  it("only offers it on passed runs that built on the project's code", () => {
    render(<Outcome meta={meta({ result: passed.result })} view={deriveRun(demoEvents)} />);
    expect(screen.queryByRole("button", { name: "Apply to a branch" })).toBeNull();
    cleanup();
    render(<Outcome meta={{ ...passed, state: "failed" }} view={deriveRun(demoEvents)} />);
    expect(screen.queryByRole("button", { name: "Apply to a branch" })).toBeNull();
    cleanup();
    render(<Outcome meta={{ ...passed, applied: { branch: "specloop/x", commit: "abcdef0123", at: 1 } }} view={deriveRun(demoEvents)} />);
    expect(screen.getByLabelText("Outcome").textContent).toContain("git switch specloop/x");
  });
});

describe("clause drawer", () => {
  it("closes on Escape and jumps to the clause's failing verify", () => {
    history.replaceState(null, "", "/runs/run-1?clause=US1-AS2");
    const onJump = vi.fn();
    render(<ClauseDrawer meta={meta({ state: "running" })} clauseId="US1-AS2" clause={undefined} feature={undefined} view={deriveRun(demoEvents)} onJump={onJump} />);
    const dialog = screen.getByRole("dialog", { name: "Clause US1-AS2" });
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Close" }));
    expect(dialog.textContent).toContain("Hidden while the run is going");
    expect(dialog.textContent).toContain("Sent to the builder as feedback");

    fireEvent.click(within(dialog).getByRole("button", { name: "Jump to verify #1" }));
    const verify1 = demoEvents.find((e) => e.type === "verify")!.seq;
    expect(onJump).toHaveBeenCalledWith(verify1);
    expect(location.search).toBe("");

    history.replaceState(null, "", "/runs/run-1?clause=US1-AS2&x=1");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(location.search).toBe("?x=1");
  });
});

describe("runs list", () => {
  it("filters by state and searches by feature or id", () => {
    const runs = [meta({ id: "aaaa1111" }), meta({ id: "bbbb2222", state: "failed" }), meta({ id: "cccc3333", feature: "001-other", state: "running", result: undefined })];
    render(<RunsView runs={runs} features={[{ id: "002-slugify", title: "Slugify", stories: 1, clauses: 3, tasks: 0, blocked: false }]} />);
    const rows = () => screen.getAllByRole("row").slice(1).map((r) => r.querySelector("td.mono")?.textContent);
    expect(rows()).toEqual(["aaaa1111", "bbbb2222", "cccc3333"]);
    fireEvent.click(screen.getByRole("button", { name: "Needs attention 1" }));
    expect(rows()).toEqual(["bbbb2222"]);
    fireEvent.click(screen.getByRole("button", { name: "All 3" }));
    fireEvent.change(screen.getByLabelText("Search runs"), { target: { value: "slugify" } });
    expect(rows()).toEqual(["aaaa1111", "bbbb2222"]);
    fireEvent.change(screen.getByLabelText("Search runs"), { target: { value: "CCCC" } });
    expect(rows()).toEqual(["cccc3333"]);
  });
});

/** Just enough of EventSource to drive useRunEvents. */
class FakeEventSource {
  static last: FakeEventSource;
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 2;
  readyState = FakeEventSource.CONNECTING;
  private listeners = new Map<string, ((e: MessageEvent) => void)[]>();
  constructor(readonly url: string) {
    FakeEventSource.last = this;
  }
  addEventListener(type: string, fn: (e: MessageEvent) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  close() {
    this.readyState = FakeEventSource.CLOSED;
  }
  emit(type: string, data?: unknown) {
    if (type === "open") this.readyState = FakeEventSource.OPEN;
    for (const fn of this.listeners.get(type) ?? []) fn(new MessageEvent(type, { data: JSON.stringify(data) }));
  }
}

function Stream({ initial }: { initial: RunMeta }) {
  const { events, meta: m, connection } = useRunEvents(initial);
  return (
    <div>
      {connection} · {events.map((e) => e.seq).join(",")} · {m?.state}
    </div>
  );
}

describe("useRunEvents", () => {
  it("streams events, skips repeats, reconnects and stops at the end", () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    render(<Stream initial={meta({ state: "queued", startedAt: undefined })} />);
    const es = FakeEventSource.last;
    expect(es.url).toBe(`${API}/runs/run-1/events`);
    const send = (e: StoredEvent) => act(() => es.emit("run-event", e));

    act(() => es.emit("open"));
    expect(document.body.textContent).toBe("live ·  · queued");
    send(demoEvents[0]!);
    send(demoEvents[1]!);
    send(demoEvents[1]!); // a resent event after a reconnect
    expect(document.body.textContent).toBe("live · 1,2 · running");

    act(() => {
      es.readyState = FakeEventSource.CONNECTING;
      es.emit("error");
    });
    expect(document.body.textContent).toContain("reconnecting");

    send(demoEvents[2]!);
    act(() => es.emit("end", meta({ state: "passed" })));
    expect(document.body.textContent).toBe("done · 1,2,3 · passed");
    expect(es.readyState).toBe(FakeEventSource.CLOSED);
  });
});

describe("finding a toolchain", () => {
  it("starts a search, approves exactly the proposal on the screen, and shows a refusal", async () => {
    const description = { name: "python-pytest", image: "python:3.12", suite: { run: "pytest", report: "a" }, acceptance: { run: "pytest {dir}", report: "a" }, testFiles: ["test_*.py"] };
    const base = { toolchain: "auto", source: "none", name: null, description: null, found: null, try: null, cannotFind: null, tokenLimit: 500_000 };
    const waiting = { id: "s", state: "approval", commit: "0123456789", model: "m", backend: "api", createdAt: 1, round: 1, checks: [], tokens: { input: 1, output: 1 }, log: [], proposal: { id: "p1", description, basedOn: [], officialImage: true } };
    let status: object = { ...base, search: null };
    const posts: [string, unknown][] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const path = url.slice(API.length);
      if (init?.method !== "POST") return Response.json(status);
      posts.push([path, init.body && JSON.parse(init.body as string)]);
      if (path.endsWith("/approve")) return Response.json({ error: "This isn't the last proposal any more." }, { status: 409 });
      status = { ...base, search: waiting };
      return Response.json(waiting, { status: 202 });
    });
    render(<ToolchainPanel id="shop" />);
    fireEvent.click(await screen.findByRole("button", { name: "Find the toolchain" }));
    fireEvent.click(await screen.findByRole("button", { name: "Approve and check" }));
    expect((await screen.findByRole("alert")).textContent).toContain("isn't the last proposal");
    fireEvent.click(screen.getByRole("button", { name: "Don't use it" }));
    await vi.waitFor(() =>
      expect(posts).toEqual([
        ["/projects/shop/toolchain/find", undefined],
        ["/projects/shop/toolchain/approve", { proposal: "p1" }],
        ["/projects/shop/toolchain/stop", undefined],
      ]),
    );
  });
});
