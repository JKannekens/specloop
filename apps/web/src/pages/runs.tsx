import { useMemo, useState } from "react";
import { api, type FeatureSummary, isFinal, type RunMeta } from "../api.js";
import { Layout } from "../components/layout.js";
import { Bar, ErrorCard, Loading, Logo, Stat, StateChip } from "../components/ui.js";
import { clock, modelName, num, plural, shortId, timeOfDay, tokenSum } from "../format.js";
import { useLoad, useNow } from "../hooks.js";
import { Link, navigate } from "../router.js";
import { deriveRun, latestVerify, type RunView } from "../run-model.js";

type Filter = "all" | "active" | "passed" | "attention";

/** Ended in a way someone should look at. A run the user stopped isn't one. */
export const needsAttention = (m: RunMeta) => isFinal(m.state) && m.state !== "passed" && m.state !== "stopped";
const isActive = (m: RunMeta) => !isFinal(m.state);

export const DEMO_FEATURE = "002-slugify";

export function RunsPage({ project }: { project: string }) {
  const runs = useLoad(`runs:${project}`, () => api.runs(project), { pollMs: 2000 });
  const features = useLoad(`features:${project}`, () => api.features(project));
  const running = runs.data?.find((r) => r.state === "running");
  const live = useLoad(running ? `events:${running.id}` : null, () => api.events(running!.id), { pollMs: 1500 });
  const liveView = useMemo(() => (live.data ? deriveRun(live.data) : undefined), [live.data]);

  return (
    <Layout project={project} section="runs">
      <section className="head">
        <div>
          <h1 className="title" style={{ marginTop: 0 }}>
            Runs
          </h1>
          <p className="lede">Runs in the {project} project. Every run is recorded event by event and can be replayed.</p>
        </div>
        <Link to={`/p/${project}/features`} className="btn primary">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true">
            <path d="M12 5v14M5 12h14" />
          </svg>
          New run
        </Link>
      </section>
      {runs.error && !runs.data ? (
        <ErrorCard error={runs.error} retry={runs.reload} />
      ) : !runs.data ? (
        <Loading what="runs" />
      ) : runs.data.length === 0 ? (
        <NoRuns project={project} features={features.data} />
      ) : (
        <RunsView runs={runs.data} features={features.data ?? []} live={running && liveView ? { id: running.id, view: liveView } : undefined} />
      )}
    </Layout>
  );
}

export function RunsView({ runs, features, live }: { runs: RunMeta[]; features: FeatureSummary[]; live?: { id: string; view: RunView } | undefined }) {
  const [filter, setFilter] = useState<Filter>("all");
  const [q, setQ] = useState("");
  const titles = new Map(features.map((f) => [f.id, f.title]));
  const now = useNow(runs.some((r) => r.state === "running"), 1000);

  const counts = {
    all: runs.length,
    active: runs.filter(isActive).length,
    passed: runs.filter((r) => r.state === "passed").length,
    attention: runs.filter(needsAttention).length,
  };
  const finished = runs.filter((r) => isFinal(r.state)).length;
  const queued = runs.filter((r) => r.state === "queued").length;
  const tokens = runs.reduce((n, r) => n + (r.result ? tokenSum(r.result.tokens) : 0), 0) + (live ? tokenSum(live.view.tokens) : 0);

  const needle = q.trim().toLowerCase();
  const shown = runs.filter((r) => {
    if (filter === "active" && !isActive(r)) return false;
    if (filter === "passed" && r.state !== "passed") return false;
    if (filter === "attention" && !needsAttention(r)) return false;
    if (!needle) return true;
    return [r.id, r.feature, titles.get(r.feature) ?? ""].some((s) => s.toLowerCase().includes(needle));
  });

  const filters: [Filter, string][] = [
    ["all", "All"],
    ["active", "Active"],
    ["passed", "Passed"],
    ["attention", "Needs attention"],
  ];

  return (
    <>
      <section className="cards">
        <Stat label="Running" value={counts.active - queued} color="var(--blue-text)" note={queued ? `${queued} queued behind it` : "nothing queued"} />
        <Stat label="Passed" value={counts.passed} color="var(--green)" note={`of ${finished} finished ${finished === 1 ? "run" : "runs"}`} />
        <Stat label="Needs attention" value={counts.attention} color={counts.attention ? "var(--orange)" : undefined} note="failed, blocked or cut short" />
        <Stat label="Tokens used" value={num(tokens)} note="across this project's runs" />
      </section>
      <section className="panel clip">
        <div className="toolbar">
          {filters.map(([id, label]) => (
            <button key={id} type="button" className="seg" aria-pressed={filter === id} onClick={() => setFilter(id)}>
              {label} {counts[id]}
            </button>
          ))}
          <div className="spacer" />
          <label htmlFor="run-search" className="sr-only">
            Search runs
          </label>
          <input id="run-search" type="search" className="search" placeholder="Search feature or run id" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="scroll-x">
          <table className="t">
            <thead>
              <tr>
                <th scope="col" style={{ width: "15%" }}>Status</th>
                <th scope="col" style={{ width: "20%" }}>Feature</th>
                <th scope="col" style={{ width: "11%" }}>Run</th>
                <th scope="col" style={{ width: "11%" }}>Mode</th>
                <th scope="col" style={{ width: "14%" }}>Clauses</th>
                <th scope="col" style={{ width: "9%" }}>Builds</th>
                <th scope="col" style={{ width: "10%" }}>Tokens</th>
                <th scope="col" style={{ width: "10%" }}>Duration</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <RunRow key={r.id} run={r} title={titles.get(r.feature)} view={live?.id === r.id ? live.view : undefined} now={now} />
              ))}
              {shown.length === 0 && (
                <tr>
                  <td colSpan={8} className="dim">
                    No runs match.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

function RunRow({ run: r, title, view, now }: { run: RunMeta; title: string | undefined; view: RunView | undefined; now: number }) {
  const dash = <span className="dim">–</span>;
  const verify = view ? latestVerify(view) : undefined;
  const passed = r.result?.passed ?? verify?.passed;
  const total = r.result?.total ?? verify?.total ?? view?.targets.length;
  const builds = r.result?.iterations ?? view?.builds.length;
  const tokens = r.result ? tokenSum(r.result.tokens) : view ? tokenSum(view.tokens) : undefined;
  const end = r.endedAt ?? (r.state === "running" ? now : undefined);
  const vacuous = r.result?.vacuous.length ?? 0;

  let clauses = dash;
  if (r.state === "queued" && r.waitingUntil) clauses = <span className="dim">waits for the plan's limit, until {timeOfDay(r.waitingUntil)}</span>;
  else if (r.state === "queued") clauses = <span className="dim">waiting</span>;
  else if (r.state === "blocked") clauses = <span className="tone-bad" style={{ fontSize: 12 }}>spec not ready</span>;
  else if (total) {
    const color = r.state === "passed" ? "var(--green)" : isFinal(r.state) ? "var(--orange)" : undefined;
    clauses = (
      <>
        <div className="mono" style={{ fontSize: 12, color: "var(--text-2)" }}>
          {passed ?? "–"} / {total}
        </div>
        <Bar value={(passed ?? 0) / total} {...(color ? { color } : {})} />
        {vacuous > 0 && (
          <div className="tone-warn" style={{ fontSize: 12, marginTop: 6 }} title="Tests that passed before any code existed, so they don't check anything">
            {plural(vacuous, "test")} {vacuous === 1 ? "passes" : "pass"} without code
          </div>
        )}
      </>
    );
  }

  return (
    <tr>
      <td>
        <StateChip state={r.state} />
      </td>
      <th scope="row">
        <Link to={`/runs/${r.id}`} style={{ color: "var(--text)" }}>
          {title ?? r.feature}
        </Link>
        <div className="mono dim" style={{ fontSize: 12, fontWeight: 400 }}>
          {r.feature}
        </div>
      </th>
      <td className="mono muted">{shortId(r.id)}</td>
      <td style={{ color: "var(--text-2)" }}>{r.mode === "demo" ? "Demo" : modelName(r.model)}</td>
      <td>{clauses}</td>
      <td className="mono">{builds !== undefined && r.state !== "queued" ? `${builds}${r.limits ? ` of ${r.limits.iterations}` : ""}` : dash}</td>
      <td className="mono">{tokens !== undefined ? num(tokens) : dash}</td>
      <td className="mono">{r.startedAt && end ? clock(end - r.startedAt) : dash}</td>
    </tr>
  );
}

function NoRuns({ project, features }: { project: string; features: FeatureSummary[] | undefined }) {
  const [error, setError] = useState<Error>();
  const hasDemo = features?.some((f) => f.id === DEMO_FEATURE);
  const startDemo = () =>
    api.startRun(project, DEMO_FEATURE, "demo").then(
      (m) => navigate(`/runs/${m.id}`),
      (e: Error) => setError(e),
    );
  return (
    <div className="card empty">
      <Logo size={40} />
      <div className="headline">No runs yet</div>
      {hasDemo ? (
        <>
          <div className="body">Watch the demo: hidden tests, a failed build, feedback and a fix in about 20 seconds. No API key needed.</div>
          <button type="button" className="btn primary" onClick={startDemo}>
            Run the demo
          </button>
        </>
      ) : (
        <>
          <div className="body">Pick a feature and start a run. Each run is saved here and can be replayed.</div>
          <Link to={`/p/${project}/features`} className="btn primary">
            Open features
          </Link>
        </>
      )}
      {error && <ErrorCard error={error} />}
    </div>
  );
}
