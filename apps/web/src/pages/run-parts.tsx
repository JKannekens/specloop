import type { Clause } from "@specloop/core";
import { type ReactNode, useState } from "react";
import { api, patchUrl, type RunMeta } from "../api.js";
import { clauseSentence, num, plural, shortId, timeOfDay, tokenSum } from "../format.js";
import { Link, setQuery } from "../router.js";
import { type ClauseRow, latestVerify, type RunView, type TimelineEntry, type Tone } from "../run-model.js";

/** Pieces shared by the live view and replay. */

const toneClass = (t: Tone) => `tone-${t}`;

interface Step {
  label: string;
  text: string;
  tone: Tone | "live" | "dim";
  now?: boolean;
}

function lastToolText(tool: { name: string; path?: string } | undefined): string {
  if (!tool) return "thinking…";
  if (tool.name === "write_file" && tool.path) return `writing ${tool.path}`;
  if (tool.name === "read_file" && tool.path) return `reading ${tool.path}`;
  if (tool.name === "run_check") return "running a check";
  return tool.path ? `${tool.name} ${tool.path}` : tool.name;
}

export function pipelineSteps(v: RunView, ended: boolean): Step[] {
  const steps: Step[] = [];
  steps.push(
    v.blocked
      ? { label: "Validate", text: `⊘ Blocked, ${plural(v.blocked.length, "issue")}`, tone: "bad" }
      : v.started
        ? { label: "Validate", text: "✓ Ready", tone: "ok" }
        : { label: "Validate", text: ended ? "–" : "waiting", tone: "dim" },
  );
  if (v.blocked) return steps;

  const t = v.tests.at(-1);
  const turns = v.tests.reduce((n, r) => n + (r.turns ?? 0), 0);
  steps.push(
    v.missing.length
      ? { label: "Hidden tests", text: `✗ ${v.missing.length} missing`, tone: "bad" }
      : !t
        ? { label: "Hidden tests", text: ended ? "–" : "waiting", tone: "dim" }
        : t.state === "working" && !ended
          ? { label: "Hidden tests", text: `● ${lastToolText(t.lastTool)}`, tone: "live", now: true }
          : { label: "Hidden tests", text: `✓ ${plural(t.files?.length ?? 0, "file")}, ${plural(turns, "turn")}`, tone: "ok" },
  );

  const red = v.red;
  steps.push(
    red.state === "done"
      ? red.vacuous.length
        ? {
            label: "Red check",
            text: v.project
              ? `! ${plural(red.vacuous.length, "test")} already ${red.vacuous.length === 1 ? "passes" : "pass"} before the feature`
              : `! ${plural(red.vacuous.length, "test")} ${red.vacuous.length === 1 ? "passes" : "pass"} without code`,
            tone: "warn",
          }
        : { label: "Red check", text: v.project ? "✓ all fail before the feature" : "✓ all fail with no code", tone: "ok" }
      : red.state === "broken"
        ? { label: "Red check", text: `✗ ${plural(red.clauses.length, "test")} won't load`, tone: "bad" }
        : red.state === "running" && !ended
          ? { label: "Red check", text: "● running tests with no code", tone: "live", now: true }
          : { label: "Red check", text: "–", tone: "dim" },
  );

  for (const b of v.builds) {
    const label = `Build #${b.iteration}`;
    if (b.verify) {
      const broke = b.regressions?.length ?? 0;
      const ok = b.verify.allPassed && !broke && b.typecheck !== false;
      const extra = broke ? `, ${plural(broke, "regression")}` : b.typecheck === false ? ", doesn't typecheck" : "";
      steps.push({ label, text: `${ok ? "✓" : "✗"} ${b.verify.passed} / ${b.verify.total} passed${extra}`, tone: ok ? "ok" : "bad" });
    } else if (ended) {
      steps.push({ label, text: b.stop === "refusal" ? "! Claude declined" : "– not verified", tone: b.stop === "refusal" ? "warn" : "dim" });
    } else if (b.state === "working") {
      steps.push({ label, text: `● ${lastToolText(b.lastTool)}`, tone: "live", now: true });
    } else {
      steps.push({ label, text: "● verifying", tone: "live", now: true });
    }
  }
  if (!v.builds.length && red.state !== "broken" && !v.missing.length && !ended) {
    steps.push({ label: "Build #1", text: "waiting", tone: "dim" });
  }
  return steps;
}

export function Pipeline({ view, ended }: { view: RunView; ended: boolean }) {
  return (
    <section className="panel pipeline" aria-label="Pipeline">
      {pipelineSteps(view, ended).map((s, i) => (
        <div key={i} className={s.now ? "now" : undefined}>
          <div className="step">
            {i + 1} · {s.label}
          </div>
          <div className="state" style={{ color: s.tone === "live" ? "var(--blue-text)" : s.tone === "dim" ? "var(--dim)" : undefined }}>
            <span className={s.tone === "live" || s.tone === "dim" ? undefined : toneClass(s.tone)}>{s.text}</span>
          </div>
        </div>
      ))}
    </section>
  );
}

function resultCell(r: ClauseRow, iteration: number, pending: boolean): ReactNode {
  const res = r.byBuild.get(iteration);
  if (!res) return <span className="dim">{pending ? "pending" : "–"}</span>;
  if (res.status === "passed") return <span className="tone-ok">✓ passed</span>;
  if (res.status === "untested") return <span className="tone-warn">no test ran</span>;
  return <span className="tone-bad">✗ {res.status}</span>;
}

export function testCell(r: ClauseRow): ReactNode {
  if (r.missing) return <span className="chip orange">missing</span>;
  if (r.broken) return <span className="chip orange">won't load</span>;
  if (r.vacuous) return <span className="chip yellow" title="This test passed before any code existed, so it doesn't check anything">passes without code</span>;
  const n = r.latest?.tests.length;
  return <span className="mono muted" style={{ fontSize: 12 }}>{n === undefined ? "hidden" : plural(n, "test")}</span>;
}

/** One row per target clause, one column per build. Clause ids open the clause drawer. */
export function ClausesTable({ view, clauses, ended, compact }: { view: RunView; clauses: Map<string, Clause>; ended: boolean; compact?: boolean }) {
  const iterations = view.builds.map((b) => b.iteration);
  if (!iterations.length) iterations.push(1);
  const building = !ended;
  return (
    <div className="scroll-x">
      <table className="t">
        <thead>
          <tr>
            <th scope="col" style={{ width: compact ? "28%" : "12%" }}>Clause</th>
            {!compact && <th scope="col">Given / When / Then</th>}
            {iterations.map((i) => (
              <th key={i} scope="col" className="nowrap" style={{ width: "12%" }}>
                Build #{i}
              </th>
            ))}
            <th scope="col" style={{ width: "12%" }}>Test</th>
          </tr>
        </thead>
        <tbody>
          {view.clauses.map((r) => {
            const c = clauses.get(r.id);
            return (
              <tr key={r.id}>
                <th scope="row" className="mono">
                  <button type="button" className="link-btn mono" onClick={() => setQuery("clause", r.id)}>
                    {r.id}
                  </button>
                </th>
                {!compact && (
                  <td className="spec-text" style={{ color: "var(--text-2)" }}>
                    {c ? clauseSentence(c) : <span className="dim">not in the current spec</span>}
                  </td>
                )}
                {iterations.map((i) => (
                  <td key={i} className="nowrap">
                    {resultCell(r, i, building)}
                  </td>
                ))}
                <td>{testCell(r)}</td>
              </tr>
            );
          })}
          {view.clauses.length === 0 && (
            <tr>
              <td colSpan={iterations.length + 3} className="dim">
                {view.blocked ? "The spec is blocked, so no clauses were targeted." : "Waiting for the run to start."}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

export type TimelineFilter = "all" | "refused" | "verify";

export function TimelineFilters({ entries, filter, onChange }: { entries: TimelineEntry[]; filter: TimelineFilter; onChange: (f: TimelineFilter) => void }) {
  const count = (k: TimelineFilter) => (k === "all" ? entries.length : entries.filter((e) => e.kind === k).length);
  const items: [TimelineFilter, string][] = [
    ["all", "All"],
    ["refused", "Refused"],
    ["verify", "Verify"],
  ];
  return (
    <div className="btns" style={{ gap: 6 }}>
      {items.map(([k, label]) => (
        <button key={k} type="button" className="seg" aria-pressed={filter === k} onClick={() => onChange(k)}>
          {label} {count(k)}
        </button>
      ))}
    </div>
  );
}

export function TimelineRow({ e, here, dimmed, onClick }: { e: TimelineEntry; here?: boolean; dimmed?: boolean; onClick?: () => void }) {
  const cls = `ev${here ? " here" : e.tone === "bad" ? " bad" : e.tone === "warn" ? " warn" : ""}`;
  const body = (
    <>
      <span className="seq">{e.seq}</span>
      <span className="t">{fmtT(e.t)}</span>
      <span className={`actor actor-${e.actor}`}>{e.actor}</span>
      <span className={`msg ${toneClass(e.tone)}`}>{e.text}</span>
    </>
  );
  const style = dimmed ? { opacity: 0.35 } : undefined;
  return onClick ? (
    <button type="button" className={cls} style={style} onClick={onClick} aria-current={here ? "step" : undefined}>
      {body}
    </button>
  ) : (
    <div className={cls} style={style}>
      {body}
    </div>
  );
}

export const fmtT = (ms: number) => {
  const s = ms / 1000;
  const m = Math.floor(s / 60);
  return `${String(m).padStart(2, "0")}:${(s % 60).toFixed(1).padStart(4, "0")}`;
};

/** What happened, for a run that has ended, with the next thing to do. */
/**
 * A passed run on existing code: commit it to a new branch of the project's repository, or say
 * which branch it went to.
 */
export function ApplyToBranch({ meta }: { meta: RunMeta }) {
  const [applied, setApplied] = useState(meta.applied);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error>();
  if (applied) {
    return (
      <div className="stack" style={{ gap: 8, fontSize: 13 }}>
        <div>
          <span className="chip green">Applied</span> The change and the acceptance tests are on the new branch{" "}
          <span className="mono">{applied.branch}</span> (commit <span className="mono">{applied.commit.slice(0, 7)}</span>). Merge it, or open a pull
          request from it.
        </div>
        <div className="cmd">git switch {applied.branch}</div>
      </div>
    );
  }
  const apply = async () => {
    setBusy(true);
    setError(undefined);
    try {
      setApplied((await api.applyRun(meta.id)).applied);
    } catch (e) {
      setError(e as Error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="stack" style={{ gap: 8, fontSize: 13 }}>
      <div className="btns" style={{ alignItems: "center" }}>
        <button type="button" className="btn primary" onClick={apply} disabled={busy}>
          {busy ? "Applying…" : "Apply to a branch"}
        </button>
        <span className="dim">
          Commits the change and the acceptance tests to a new branch, <span className="mono">specloop/{meta.feature}-{meta.id.slice(0, 8)}</span>, at{" "}
          <span className="mono">{meta.baseCommit?.slice(0, 7)}</span>. Your checkout and current branch aren't touched.
        </span>
      </div>
      {error && (
        <div className="tone-bad" role="alert">
          {error.message}
        </div>
      )}
    </div>
  );
}

/**
 * A run on existing code: the project's own tests at the base commit, the ones that already
 * failed there (and so aren't checked), and what the latest build broke.
 */
export function ProjectSuitePanel({ view }: { view: RunView }) {
  const p = view.project;
  if (!p) return null;
  const b = p.baseline;
  const latest = [...view.builds].reverse().find((x) => x.verify);
  const commit = p.commit ? <span className="mono">{p.commit.slice(0, 7)}</span> : "the base commit";
  return (
    <section className="panel pad" aria-label="The project's tests">
      <h2 className="panel-title" style={{ marginBottom: 6 }}>
        The project's tests
      </h2>
      <div className="stack" style={{ fontSize: 13, gap: 8 }}>
        {b ? (
          <div>
            At {commit}: {b.passed} pass, {b.failed} fail{b.typecheck === false ? ", and the project doesn't typecheck" : ""}. Every
            build has to keep the passing ones passing.
          </div>
        ) : (
          <div className="dim">They run at {commit} before the test agent starts.</div>
        )}
        {b && b.failing.length > 0 && (
          <div>
            <div className="dim" style={{ fontSize: 12 }}>
              Failing before the feature, so not checked (often tests that need a network or a database):
            </div>
            <div className="code" style={{ marginTop: 4 }}>
              {b.failing.join("\n")}
              {b.failed > b.failing.length ? `\n… and ${b.failed - b.failing.length} more` : ""}
            </div>
          </div>
        )}
        {latest &&
          (latest.regressions?.length ? (
            <div>
              <div className="tone-bad" style={{ fontSize: 12 }}>
                Broken by build #{latest.iteration}:
              </div>
              <div className="code" style={{ marginTop: 4 }}>
                {latest.regressions.map((r) => `${r.name}\n  ${r.message}`).join("\n")}
              </div>
            </div>
          ) : (
            <div className="tone-ok">No regressions in build #{latest.iteration}.</div>
          ))}
      </div>
    </section>
  );
}

const FIND_AGAIN = "If the way the project installs or tests has changed, let Claude find its toolchain again.";

export function Outcome({ meta, view }: { meta: RunMeta; view: RunView }) {
  const verify = latestVerify(view);
  const passed = meta.result?.passed ?? verify?.passed ?? 0;
  const total = meta.result?.total ?? verify?.total ?? view.targets.length;
  const builds = meta.result?.iterations ?? view.builds.length;
  const limit = meta.limits?.iterations ?? view.limits?.iterations;
  const vacuous = meta.result?.vacuous ?? (view.red.state === "done" ? view.red.vacuous : []);
  const failing = view.clauses.filter((c) => c.latest && c.latest.status !== "passed").map((c) => c.id);
  const onProject = meta.code === "project";
  const regressions = meta.result?.regressions ?? view.builds.at(-1)?.regressions?.length ?? 0;
  const commit = meta.baseCommit?.slice(0, 7);
  const patchLinks =
    onProject && (meta.result?.changed ?? 0) > 0 ? (
      <>
        <a href={patchUrl(meta.id, false)} className="btn" download>
          Download patch
        </a>
        <a href={patchUrl(meta.id, true)} className="btn" download title="The change plus the feature's acceptance tests, so later runs check them too">
          Patch with acceptance tests
        </a>
      </>
    ) : null;
  const codeLink = (
    <>
      <Link to={`/runs/${meta.id}/code`} className="btn">
        View code
      </Link>
      {patchLinks}
    </>
  );

  const projectLink = (
    <Link to="/projects" className="btn">
      Open the project
    </Link>
  );

  let headline: ReactNode;
  let body: ReactNode = null;
  let extra: ReactNode = null;
  let actions: ReactNode = null;
  let after: ReactNode = null;
  switch (meta.state) {
    case "passed":
      headline = `All ${total} clauses pass after ${plural(builds, "build")}`;
      body = onProject
        ? [
            `Every test of the project that passed at ${commit ?? "the base commit"} still passes.`,
            vacuous.length
              ? `${vacuous.join(", ")} already passed before the feature, so ${vacuous.length === 1 ? "its test" : "their tests"} may not check the new behaviour.`
              : "",
            `Apply it to a new branch, or download the patch for git apply at ${commit ?? "the base commit"}.`,
          ]
            .filter(Boolean)
            .join(" ")
        : vacuous.length
        ? vacuous.length === 1
          ? `The test for ${vacuous[0]} passed before any code existed, so it doesn't check anything. Worth tightening before you trust that clause.`
          : `The tests for ${vacuous.join(", ")} passed before any code existed, so they don't check anything. Worth tightening before you trust those clauses.`
        : "Every hidden test failed before any code existed, so each pass means something.";
      actions = codeLink;
      if (onProject && meta.baseCommit) after = <ApplyToBranch meta={meta} />;
      break;
    case "failed":
      headline = `${passed} / ${total} clauses after ${builds}${limit ? ` of ${limit}` : ""} builds`;
      body =
        regressions && !failing.length
          ? `Every clause passes, but ${plural(regressions, "test")} of the project that passed at ${commit ?? "the base commit"} ${regressions === 1 ? "fails" : "fail"} now. If the feature changes that behaviour on purpose, update the test, commit, and run again.`
          : `${failing.join(", ") || "Some clauses"} kept failing${regressions ? `, and ${plural(regressions, "test")} of the project broke` : ""}. The spec may be ambiguous, or the builder needs more attempts.`;
      actions = (
        <>
          {failing[0] && (
            <button type="button" className="btn" onClick={() => setQuery("clause", failing[0]!)}>
              Open {failing[0]}
            </button>
          )}
          {codeLink}
          <Link to="/projects" className="btn">
            Project settings
          </Link>
        </>
      );
      break;
    case "blocked":
      if (view.blocked?.some((i) => i.code === "project-suite")) {
        headline = "The project's tests didn't run";
        extra = <div className="cmd" style={{ whiteSpace: "pre-wrap" }}>{view.blocked.map((i) => i.message).join("\n")}</div>;
        body = `specloop runs them before it starts, to know what the feature breaks. No tokens were used.${meta.toolchainFound ? ` ${FIND_AGAIN}` : ""}`;
        actions = projectLink;
        break;
      }
      headline = `The spec isn't ready: ${plural(view.blocked?.length ?? 0, "open issue")}`;
      extra = (
        <div className="stack" style={{ fontSize: 13, gap: 6 }}>
          {(view.blocked ?? []).map((i, n) => (
            <div key={n}>
              {i.ref && <span className="mono">{i.ref} </span>}
              {i.message}
              {i.source && (
                <span className="mono dim">
                  {" "}
                  · {i.source.file}:{i.source.line}
                </span>
              )}
            </div>
          ))}
          <div className="mono dim">no tokens used</div>
        </div>
      );
      actions = (
        <Link to={`/p/${meta.project}/features/${meta.feature}`} className="btn">
          Open spec
        </Link>
      );
      break;
    case "tests-incomplete":
      headline = "The test agent couldn't write loadable tests";
      body = view.missing.length
        ? `No test file for ${view.missing.join(", ")}. The builder never started.`
        : view.red.state === "broken"
          ? `${view.red.clauses.join(", ")} still ${view.red.clauses.length === 1 ? "fails" : "fail"} to load after repair. The builder never started.`
          : "The builder never started.";
      break;
    case "budget-exceeded":
      headline = `Stopped at the ${num(meta.limits?.tokens ?? view.limits?.tokens ?? 0)} token budget`;
      body = "Results from the last verify are kept. Raise the project's token budget, or lower its effort, in projects.json.";
      actions = view.builds.length ? codeLink : null;
      break;
    case "rate-limited": {
      const resets = meta.resetsAt ?? view.planUsage?.resetsAt;
      headline = "Stopped at your Claude plan's usage limit";
      body =
        `${resets ? `The limit resets at ${timeOfDay(resets)}.` : "The limit resets after a while."} ` +
        "specloop stops instead of waiting or spending usage credits. Results from the last verify are kept. " +
        `${resets ? "Queued claude-code runs wait until then and start by themselves. " : ""}` +
        "Start this run again after the reset, or run the project on the api backend in projects.json.";
      actions = view.builds.some((x) => x.files) ? codeLink : null;
      break;
    }
    case "agent-stopped": {
      const round = [...view.builds].reverse().find((b) => b.stop === "refusal");
      headline = `The builder stopped with a refusal${round ? ` in build #${round.iteration}` : ""}`;
      body = "Claude declined to continue, so no further builds ran. Read its last message in the timeline, then check the spec's wording.";
      break;
    }
    case "stopped": {
      const b = view.builds.at(-1);
      headline = `You stopped this run${b ? ` during build #${b.iteration}` : view.tests.length ? " while the tests were being written" : " before it started"}`;
      body = "Any model call in progress was cancelled. The events and the files saved up to then are kept.";
      actions = view.builds.some((x) => x.files) ? codeLink : null;
      break;
    }
    case "interrupted":
      headline = "The server stopped during this run";
      body = "Events up to the stop are saved and can be replayed. Start a new run to finish.";
      break;
    case "crashed":
      headline = "The server hit an error during this run";
      extra = meta.error ? <div className="cmd">{meta.error}</div> : null;
      body = `Events up to the error are saved. Fix the cause on the server, then start a new run.${meta.toolchainFound ? ` ${FIND_AGAIN}` : ""}`;
      if (meta.toolchainFound) actions = projectLink;
      break;
    default:
      return null;
  }
  return (
    <section className="card" aria-label="Outcome">
      <div className="headline">{headline}</div>
      {extra}
      {body && <div className="body">{body}</div>}
      {actions && <div className="btns">{actions}</div>}
      {after}
    </section>
  );
}

export function Crumbs({ meta, extra }: { meta: RunMeta; extra?: string }) {
  return (
    <div className="crumbs">
      <Link to="/projects">{meta.project}</Link> / <Link to={`/p/${meta.project}/runs`}>runs</Link> / {shortId(meta.id)} ·{" "}
      <Link to={`/p/${meta.project}/features/${meta.feature}`}>{meta.feature}</Link>
      {extra ? ` · ${extra}` : ""}
    </div>
  );
}

export const tokensText = (t: { input: number; output: number }) => `${num(t.input)} in · ${num(t.output)} out`;
export { tokenSum };
