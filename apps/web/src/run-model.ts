import type { AgentName, AgentStop, SuiteFailure } from "@specloop/agents";
import type { ClauseResult, Issue, VerificationSummary } from "@specloop/core";
import type { StoredEvent } from "./api.js";
import { num, percent, plural, timeOfDay, tokenSum } from "./format.js";

/**
 * Everything the run screens show, worked out from a run's events alone. The same function
 * drives the live view (events so far) and replay (events up to the scrub position).
 */

export type Tone = "" | "bad" | "warn" | "ok";
export type Actor = AgentName | "system";

export interface TimelineEntry {
  seq: number;
  /** Milliseconds since the run's first event. */
  t: number;
  actor: Actor;
  text: string;
  tone: Tone;
  /** For the timeline filters. */
  kind: "refused" | "verify" | "other";
}

export interface AgentRound {
  iteration: number;
  /** "working" until agent-end, then "done". */
  state: "working" | "done";
  turns?: number;
  stop?: AgentStop;
  summary?: string;
  /** The last tool call, for "writing src/index.ts". */
  lastTool?: { name: string; path?: string };
  files?: string[];
}

export interface BuildRound extends AgentRound {
  checks: { check: string; passed: boolean }[];
  verify?: VerificationSummary;
  /** A run on existing code: the project's tests that passed at the base commit and failed in this verify. */
  regressions?: SuiteFailure[];
  /** A run on existing code: whether the project still typechecked, when it did at the base commit. */
  typecheck?: boolean;
  /** The verify event's seq, to jump to it in replay. */
  verifySeq?: number;
}

export type RedCheck =
  | { state: "pending" | "running" }
  | { state: "done"; vacuous: string[] }
  | { state: "broken"; clauses: string[] };

export interface ClauseRow {
  id: string;
  /** Result per build iteration. */
  byBuild: Map<number, ClauseResult>;
  latest?: ClauseResult;
  vacuous: boolean;
  missing: boolean;
  broken: boolean;
}

export interface RunView {
  started: boolean;
  firstAt?: number;
  lastAt?: number;
  targets: string[];
  model?: string;
  /** Which agent loop ran the agents. Missing on runs from before the choice existed. */
  backend?: "api" | "claude-code";
  sandbox?: string;
  /** The latest Claude subscription usage Claude Code reported (claude-code backend). */
  planUsage?: { status: "allowed" | "allowed_warning" | "rejected"; resetsAt?: number; utilization?: number };
  limits?: { iterations: number; tokens: number };
  blocked?: Issue[];
  /** Test agent rounds: the first attempt, then repairs. */
  tests: AgentRound[];
  missing: string[];
  red: RedCheck;
  builds: BuildRound[];
  /** The agent working right now, if any. */
  active?: { agent: AgentName; iteration: number };
  tokens: { input: number; output: number };
  /** Tool calls that returned an error: denied by the agent's sandbox rules, or failed. */
  /** Calls that broke the agent's rules. `unsure`: recorded before events said refused or failed. */
  refused: { seq: number; agent: AgentName; name: string; path?: string; unsure?: boolean }[];
  end?: { status: string; iterations: number; tokens: { input: number; output: number } };
  clauses: ClauseRow[];
  /** What the builder was told after the latest failing verify: clause results only, never test source. */
  feedback?: { iteration: number; results: ClauseResult[]; regressions?: SuiteFailure[]; typecheck?: boolean };
  /** A run on the project's existing code: where it started, and the project's suite there. */
  project?: {
    commit?: string;
    files?: number;
    depsCached?: boolean;
    baseline?: { passed: number; failed: number; failing: string[]; typecheck?: boolean };
  };
  timeline: TimelineEntry[];
}

const last = <T>(xs: T[]): T | undefined => xs[xs.length - 1];

function toolText(e: Extract<StoredEvent, { type: "tool" }>): string {
  const target = e.path ? ` ${e.path}` : "";
  if (!e.ok && e.refused === false) return `✗ ${e.name}${target} · failed`;
  if (!e.ok) return `⊘ ${e.name}${target} · ${e.refused ? "refused" : "refused or failed"}`;
  if (e.name === "run_check" && e.check) return `run_check ${e.check} · ${e.passed ? "passed" : "failed"}`;
  return `${e.name}${target}`;
}

function stopText(stop: AgentStop): string {
  switch (stop) {
    case "finished":
    case "end_turn":
      return "";
    case "max_turns":
      return " · hit the turn limit";
    case "budget":
      return " · hit the token budget";
    case "refusal":
      return " · Claude declined";
    case "max_tokens":
      return " · reply cut off";
    case "stopped":
      return " · stopped";
    case "rate-limited":
      return " · hit the Claude plan's usage limit";
  }
}

/** "plan limit reached · resets 15:00" or "plan usage 85% · resets 15:00". */
function planText(u: NonNullable<RunView["planUsage"]>): string {
  const head = u.status === "rejected" ? "plan limit reached" : `plan usage ${u.utilization !== undefined ? percent(u.utilization) : "high"}`;
  return u.resetsAt ? `${head} · resets ${timeOfDay(u.resetsAt)}` : head;
}

export function deriveRun(events: readonly StoredEvent[]): RunView {
  const v: RunView = {
    started: false,
    targets: [],
    tests: [],
    missing: [],
    red: { state: "pending" },
    builds: [],
    tokens: { input: 0, output: 0 },
    refused: [],
    clauses: [],
    timeline: [],
  };
  let vacuous: string[] = [];
  let broken: string[] = [];
  const firstAt = events[0]?.at;
  const add = (e: StoredEvent, actor: Actor, text: string, tone: Tone = "", kind: TimelineEntry["kind"] = "other") =>
    v.timeline.push({ seq: e.seq, t: e.at - (firstAt ?? e.at), actor, text, tone, kind });

  for (const e of events) {
    v.firstAt ??= e.at;
    v.lastAt = e.at;
    switch (e.type) {
      case "run-start":
        v.started = true;
        v.targets = e.targets;
        v.model = e.model;
        if (e.backend) v.backend = e.backend;
        v.sandbox = e.sandbox;
        v.limits = e.limits;
        add(e, "system", `run started · ${plural(e.targets.length, "target clause")}`);
        break;
      case "prepare":
        v.project ??= {};
        if (e.step === "snapshot") {
          if (e.commit) v.project.commit = e.commit;
          if (e.files !== undefined) v.project.files = e.files;
          add(e, "system", `project at ${e.commit?.slice(0, 7) ?? "its commit"}${e.files !== undefined ? ` · ${plural(e.files, "file")}` : ""}`);
        } else {
          if (e.cached !== undefined) v.project.depsCached = e.cached;
          add(e, "system", `dependencies ${e.cached ? "from the cache" : `installed in ${e.seconds} s`}`);
        }
        break;
      case "baseline": {
        v.project ??= {};
        const { type: _t, at: _at, seq: _s, seconds: _sec, ...baseline } = e;
        v.project.baseline = baseline;
        const tc = e.typecheck === false ? " · doesn't typecheck" : "";
        add(e, "system", `project's tests before the feature · ${e.passed} pass, ${e.failed} fail${tc}`, e.failed || e.typecheck === false ? "warn" : "");
        break;
      }
      case "blocked":
        v.blocked = e.issues;
        add(e, "system", `⊘ blocked · ${plural(e.issues.length, "open issue")}`, "bad");
        break;
      case "agent-start": {
        const round = { iteration: e.iteration, state: "working" as const };
        if (e.agent === "test-agent") {
          v.tests.push(round);
          if (e.iteration > 1) v.red = { state: "running" };
          add(e, e.agent, e.iteration === 1 ? "started" : `repair attempt ${e.iteration - 1} started`);
        } else {
          v.builds.push({ ...round, checks: [] });
          if (v.red.state !== "done") v.red = { state: "done", vacuous };
          add(e, e.agent, e.iteration === 1 ? "attempt 1 started" : `attempt ${e.iteration} started with feedback`);
        }
        v.active = { agent: e.agent, iteration: e.iteration };
        break;
      }
      case "tool": {
        const round = e.agent === "test-agent" ? last(v.tests) : last(v.builds);
        if (round) round.lastTool = { name: e.name, ...(e.path ? { path: e.path } : {}) };
        // Old runs don't say whether a failed call was refused, so those count as refused.
        const refused = !e.ok && e.refused !== false;
        if (refused) v.refused.push({ seq: e.seq, agent: e.agent, name: e.name, ...(e.path ? { path: e.path } : {}), ...(e.refused ? {} : { unsure: true }) });
        if (e.name === "run_check" && e.check && e.passed !== undefined) last(v.builds)?.checks.push({ check: e.check, passed: e.passed });
        const failed = (!e.ok && !refused) || (e.name === "run_check" && e.passed === false);
        if (isStep(e)) add(e, e.agent, toolText(e), refused ? "bad" : failed ? "warn" : "", refused ? "refused" : "other");
        break;
      }
      case "usage":
        v.tokens = e.tokens;
        break;
      case "retry":
        add(e, e.agent, `retrying a model call · ${e.error.replace(/_/g, " ")} · attempt ${e.attempt} of ${e.maxRetries}`, "warn");
        break;
      case "plan-usage": {
        const { type: _t, agent: _a, at: _at, seq: _s, ...usage } = e;
        v.planUsage = usage;
        // An ordinary "allowed" report would only add noise.
        if (e.status !== "allowed") add(e, e.agent, planText(usage), e.status === "rejected" ? "bad" : "warn");
        break;
      }
      case "files": {
        const round = (e.stage === "tests" ? v.tests : v.builds).find((r) => r.iteration === e.iteration);
        if (round) round.files = e.paths;
        break;
      }
      case "agent-end": {
        const round = (e.agent === "test-agent" ? v.tests : v.builds).find((r) => r.iteration === e.iteration);
        if (round) Object.assign(round, { state: "done", turns: e.turns, stop: e.stop, summary: e.summary });
        if (v.active?.agent === e.agent) delete v.active;
        if (e.agent === "test-agent" && v.red.state === "pending") v.red = { state: "running" };
        const summary = e.summary ? ` · ${e.summary}` : "";
        add(e, e.agent, `done · ${plural(e.turns, "turn")}${stopText(e.stop)}${summary}`, e.stop === "refusal" || e.stop === "rate-limited" ? "warn" : "");
        break;
      }
      case "tests-missing":
        v.missing = e.clauses;
        add(e, "system", `✗ no test written for ${e.clauses.join(", ")}`, "bad");
        break;
      case "vacuous-tests":
        vacuous = e.clauses;
        v.red = { state: "done", vacuous };
        add(
          e,
          "system",
          v.project
            ? `! red check: ${e.clauses.join(", ")} already ${e.clauses.length === 1 ? "passes" : "pass"} before the feature`
            : `! red check: ${e.clauses.join(", ")} ${e.clauses.length === 1 ? "passes" : "pass"} without code`,
          "warn",
        );
        break;
      case "tests-broken":
        broken = e.clauses;
        v.red = { state: "broken", clauses: e.clauses };
        add(e, "system", `✗ tests still don't load: ${e.clauses.join(", ")}`, "bad");
        break;
      case "verify": {
        const build = v.builds.find((b) => b.iteration === e.iteration);
        const regressions = e.regressions ?? [];
        if (build) {
          Object.assign(build, { verify: e.summary, verifySeq: e.seq });
          if (e.regressions) build.regressions = e.regressions;
          if (e.typecheck !== undefined) build.typecheck = e.typecheck;
        }
        const failing = e.summary.results.filter((r) => r.status !== "passed");
        if (failing.length || regressions.length || e.typecheck === false) {
          v.feedback = { iteration: e.iteration, results: failing, ...(regressions.length ? { regressions } : {}), ...(e.typecheck === false ? { typecheck: false } : {}) };
        }
        const failed = failing.length ? ` · ${failing.map((r) => r.id).join(", ")} failed` : "";
        const broke = regressions.length ? ` · ${plural(regressions.length, "regression")}` : "";
        const tc = e.typecheck === false ? " · doesn't typecheck" : "";
        const ok = e.summary.allPassed && !regressions.length && e.typecheck !== false;
        add(e, "system", `verify #${e.iteration} · ${e.summary.passed}/${e.summary.total} passed${failed}${broke}${tc}`, ok ? "ok" : "bad", "verify");
        break;
      }
      case "run-end":
        v.end = { status: e.status, iterations: e.iterations, tokens: e.tokens };
        v.tokens = e.tokens;
        delete v.active;
        add(
          e,
          "system",
          `run ${e.status.replace("-", " ")} · ${plural(e.iterations, "build")} · ${num(tokenSum(e.tokens))} tokens`,
          e.status === "passed" ? "ok" : e.status === "stopped" ? "" : "bad",
        );
        break;
    }
  }

  // A feedback block only matters once it was sent, or while it's the latest result.
  if (v.feedback && v.end?.status === "passed") delete v.feedback;

  v.clauses = v.targets.map((id) => {
    const byBuild = new Map<number, ClauseResult>();
    for (const b of v.builds) {
      const r = b.verify?.results.find((x) => x.id === id);
      if (r) byBuild.set(b.iteration, r);
    }
    const latest = [...byBuild.values()].pop();
    return {
      id,
      byBuild,
      ...(latest ? { latest } : {}),
      vacuous: vacuous.includes(id),
      missing: v.missing.includes(id),
      broken: broken.includes(id),
    };
  });
  return v;
}

/** The latest verify result, for "2 / 3 passing". */
export function latestVerify(v: RunView): VerificationSummary | undefined {
  return [...v.builds].reverse().find((b) => b.verify)?.verify;
}

/**
 * Events worth a step in replay and a line in the timeline. Token and file bookkeeping are left
 * out, and so is the `finish` tool call: the agent-end line after it carries the same summary.
 */
export const isStep = (e: StoredEvent) => e.type !== "usage" && e.type !== "files" && !(e.type === "tool" && e.name === "finish" && e.ok);
