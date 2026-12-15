import type { Clause } from "@specloop/core";
import { useEffect, useMemo, useRef, useState } from "react";
import { api, isFinal, type RunMeta, type StoredEvent } from "../api.js";
import { Layout } from "../components/layout.js";
import { Bar, ErrorCard, Loading, Stat, StateChip } from "../components/ui.js";
import { clock, modelName, num, plural, timeOfDay, tokenSum } from "../format.js";
import { type Connection, useLoad, useNow, useRunEvents } from "../hooks.js";
import { Link, navigate, useLocation } from "../router.js";
import { deriveRun, isStep, latestVerify, type RunView } from "../run-model.js";
import { ClauseDrawer } from "./clause-drawer.js";
import { ClausesTable, Crumbs, fmtT, Outcome, Pipeline, ProjectSuitePanel, type TimelineFilter, TimelineFilters, TimelineRow, tokensText } from "./run-parts.js";

export function RunPage({ id }: { id: string }) {
  const { query } = useLocation();
  const loaded = useLoad(`run:${id}`, () => api.run(id));
  const { events, meta: streamed, connection, error } = useRunEvents(loaded.data);
  const meta = streamed ?? loaded.data;
  const feature = useLoad(meta ? `feature:${meta.project}/${meta.feature}` : null, () => api.feature(meta!.project, meta!.feature));
  // Replay position as an event seq; null means the end.
  const [at, setAt] = useState<number | null>(null);
  useEffect(() => setAt(null), [id]);

  if (!meta) {
    return <Layout>{loaded.error ? <ErrorCard error={loaded.error} retry={loaded.reload} /> : <Loading what="the run" />}</Layout>;
  }
  const clauses = new Map((feature.data?.spec.clauses ?? []).map((c) => [c.id, c]));
  const final = isFinal(meta.state);
  const clauseId = query.get("clause");

  return (
    <Layout project={meta.project} section="runs">
      {error && <ErrorCard error={error} />}
      {final ? (
        connection === "loading" ? (
          <Loading what="events" />
        ) : (
          <ReplayView meta={meta} events={events} clauses={clauses} title={feature.data?.spec.title} at={at} setAt={setAt} />
        )
      ) : (
        <LiveView meta={meta} events={events} clauses={clauses} title={feature.data?.spec.title} connection={connection} />
      )}
      {clauseId && (
        <ClauseDrawer
          meta={meta}
          clauseId={clauseId}
          clause={clauses.get(clauseId)}
          feature={feature.data}
          view={deriveRun(events)}
          onJump={final ? (seq) => setAt(seq) : undefined}
        />
      )}
    </Layout>
  );
}

function liveStatus(meta: RunMeta, v: RunView): string {
  if (meta.state === "queued" && meta.waitingUntil) return `Queued · waits for the Claude plan's limit, until ${timeOfDay(meta.waitingUntil)}`;
  if (meta.state === "queued") return "Queued · waits for the run ahead";
  if (v.active?.agent === "builder") return `Running · builder attempt ${v.active.iteration}`;
  if (v.active?.agent === "test-agent") return v.active.iteration > 1 ? "Running · test agent repairing tests" : "Running · test agent";
  const b = v.builds.at(-1);
  if (b && !b.verify) return `Running · verifying build #${b.iteration}`;
  if (v.red.state === "running") return "Running · red check";
  return "Running";
}

/** A queued claude-code run held back until the plan's limit resets, with a way to start it now. */
export function WaitingBanner({ until }: { until: number }) {
  const [state, setState] = useState<"idle" | "busy" | Error>("idle");
  const resume = () => {
    setState("busy");
    api.resumeQueue().then(
      () => setState("idle"),
      (e: Error) => setState(e),
    );
  };
  return (
    <>
      <div className="banner" role="status">
        <span className="chip yellow">Waiting</span>
        <span>
          An earlier run hit your Claude plan's usage limit, so claude-code runs wait until it resets. This one starts at {timeOfDay(until)}.
          Starting it sooner will likely stop again at the limit.
        </span>
        <button type="button" className="btn" onClick={resume} disabled={state === "busy"}>
          {state === "busy" ? "Starting…" : "Start now"}
        </button>
      </div>
      {state instanceof Error && <ErrorCard error={state} />}
    </>
  );
}

export function LiveView({
  meta,
  events,
  clauses,
  title,
  connection,
}: {
  meta: RunMeta;
  events: StoredEvent[];
  clauses: Map<string, Clause>;
  title: string | undefined;
  connection: Connection;
}) {
  const view = useMemo(() => deriveRun(events), [events]);
  const now = useNow(meta.state === "running");
  const [filter, setFilter] = useState<TimelineFilter>("all");
  const [stopping, setStopping] = useState(false);
  const [stopError, setStopError] = useState<Error>();
  const verify = latestVerify(view);
  const start = meta.startedAt ?? view.firstAt;
  const limits = view.limits ?? meta.limits;
  const timeline = filter === "all" ? view.timeline : view.timeline.filter((e) => e.kind === filter);

  const stop = () => {
    setStopping(true);
    api.stopRun(meta.id).catch((e: Error) => {
      setStopError(e);
      setStopping(false);
    });
  };

  return (
    <>
      <section className="head">
        <div style={{ flex: "1 1 480px", minWidth: 0 }}>
          <Crumbs meta={meta} />
          <h1 className="title">
            {title ?? meta.feature}
            <StateChip state={meta.state}>{liveStatus(meta, view)}</StateChip>
          </h1>
        </div>
        <dl className="stats">
          <div>
            <dt>elapsed</dt>
            <dd>{start ? clock(now - start, true) : "–"}</dd>
          </div>
          <div>
            <dt>clauses</dt>
            <dd>{verify ? `${verify.passed} / ${verify.total} passing` : view.targets.length ? `– / ${view.targets.length}` : "–"}</dd>
          </div>
          <div>
            <dt>tokens</dt>
            <dd>{tokensText(view.tokens)}</dd>
          </div>
          <div>
            <dt>mode</dt>
            <dd>{meta.mode === "demo" ? "demo · scripted" : `${modelName(meta.model)}${meta.backend === "claude-code" ? " · Claude Code" : ""}`}</dd>
          </div>
          {view.sandbox && (
            <div>
              <dt>sandbox</dt>
              <dd>{view.sandbox}</dd>
            </div>
          )}
          {meta.code === "project" && meta.baseCommit && (
            <div>
              <dt>builds on</dt>
              <dd title={meta.dirty ? "The project had uncommitted changes when the run started. They aren't part of the run." : meta.baseCommit}>
                <span className="mono">{meta.baseCommit.slice(0, 7)}</span>
                {meta.dirty ? " · uncommitted changes left out" : ""}
              </dd>
            </div>
          )}
          {meta.code === "project" && meta.toolchain && (
            <div>
              <dt>toolchain</dt>
              <dd className="mono">{meta.toolchain}</dd>
            </div>
          )}
        </dl>
        <div className="btns">
          <button type="button" className="btn" onClick={stop} disabled={stopping}>
            {stopping ? "Stopping…" : "Stop run"}
          </button>
        </div>
      </section>
      {stopError && <ErrorCard error={stopError} />}
      {meta.state === "queued" && meta.waitingUntil && <WaitingBanner until={meta.waitingUntil} />}
      {connection === "reconnecting" && (
        <div className="banner" role="status">
          <span className="chip yellow">Reconnecting</span>
          <span>
            Live updates paused. The run keeps going on the server, and the stream picks up after event {events.at(-1)?.seq ?? 0} when it reconnects.
          </span>
        </div>
      )}

      <Pipeline view={view} ended={false} />

      <div className="row">
        <div className="grow">
          <section className="panel clip">
            <div className="panel-head">
              <h2 className="panel-title">Clauses</h2>
              <span className="panel-note">Each hidden test maps back to one acceptance clause</span>
            </div>
            <ClausesTable view={view} clauses={clauses} ended={false} />
          </section>
          <section className="panel clip">
            <div className="panel-head">
              <h2 className="panel-title">Timeline</h2>
              <TimelineFilters entries={view.timeline} filter={filter} onChange={setFilter} />
            </div>
            <div className="events" aria-live="polite">
              {timeline.map((e) => (
                <TimelineRow key={e.seq} e={e} />
              ))}
              {meta.state === "running" && view.active && (
                <div className="ev">
                  <span className="seq" />
                  <span className="t">{start ? fmtT(now - start) : ""}</span>
                  <span className={`actor actor-${view.active.agent}`}>{view.active.agent}</span>
                  <span className="msg" style={{ color: "var(--blue-text)" }}>
                    ● working…
                  </span>
                </div>
              )}
              {timeline.length === 0 && <div className="ev dim">{meta.state === "queued" ? "Nothing yet: the run is queued." : "No events yet."}</div>}
            </div>
          </section>
        </div>

        <aside className="side">
          <AgentsPanel view={view} />
          <FeedbackPanel view={view} />
          <ProjectSuitePanel view={view} />
          <IsolationPanel view={view} />
          <section className="panel pad">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8 }}>
              <h2 className="panel-title">Token budget</h2>
              <span className="mono muted" style={{ fontSize: 12 }}>
                {num(tokenSum(view.tokens))}
                {limits ? ` / ${num(limits.tokens)}` : ""}
              </span>
            </div>
            {limits && <Bar value={tokenSum(view.tokens) / limits.tokens} thick />}
            <div className="dim" style={{ marginTop: 8, fontSize: 12 }}>
              {view.builds.length ? `Build ${view.builds.length}` : "No builds yet"}
              {limits ? ` of ${limits.iterations}` : ""}
            </div>
          </section>
        </aside>
      </div>
    </>
  );
}

function AgentsPanel({ view }: { view: RunView }) {
  const t = view.tests.at(-1);
  const b = view.builds.at(-1);
  const testTurns = view.tests.reduce((n, r) => n + (r.turns ?? 0), 0);
  // On existing code the test agent writes only the feature's acceptance tests, and the builder changes the project.
  const writesTests = view.project ? "writes acceptance tests only" : "writes tests/ only";
  const writesCode = view.project ? "changes the project, not its tests" : "writes src/ only";
  const testText = !t ? `Waiting · ${writesTests}` : t.state === "working" ? `Working · ${writesTests}` : `Done · ${plural(testTurns, "turn")} · ${writesTests}`;
  const buildText = !b
    ? `Waits for the hidden tests · ${writesCode}`
    : b.state === "working"
      ? `Attempt ${b.iteration} · working · ${writesCode}`
      : `Attempt ${b.iteration} done · ${plural(b.turns ?? 0, "turn")} · ${writesCode}`;
  return (
    <section className="panel pad">
      <h2 className="panel-title" style={{ marginBottom: 14 }}>
        Agents
      </h2>
      <div className="stack" style={{ gap: 12 }}>
        <div className={`agent${t?.state === "working" ? " working" : ""}`}>
          <span className="avatar test-agent">T</span>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontWeight: 500 }}>Test agent</div>
            <div className="muted" style={{ fontSize: 12 }}>
              {testText}
            </div>
          </div>
        </div>
        <div className={`agent${b?.state === "working" ? " working" : ""}`}>
          <span className="avatar builder">B</span>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontWeight: 500 }}>Builder</div>
            <div style={{ fontSize: 12, color: b?.state === "working" ? "var(--blue-text)" : "var(--muted)" }}>{buildText}</div>
          </div>
        </div>
      </div>
    </section>
  );
}

function FeedbackPanel({ view }: { view: RunView }) {
  const fb = view.feedback;
  return (
    <section className="panel pad">
      <h2 className="panel-title" style={{ marginBottom: 6 }}>
        Feedback for the builder
      </h2>
      <p className="dim" style={{ margin: "0 0 12px", fontSize: 12 }}>
        Clause results and failure messages only. Test source is never shared.
      </p>
      {fb ? (
        <div className="code">
          {fb.results.map((r) => (
            <div key={r.id}>
              <span className="tone-bad">
                {r.id} · {r.status} in build #{fb.iteration}
              </span>
              {r.failures.length > 0 && `\n${r.failures.join("\n")}`}
            </div>
          ))}
          {(fb.regressions ?? []).map((r) => (
            <div key={r.name}>
              <span className="tone-bad">regression · {r.name}</span>
              {`\n${r.message}`}
            </div>
          ))}
          {fb.typecheck === false && (
            <div>
              <span className="tone-bad">the project doesn't typecheck</span>
            </div>
          )}
        </div>
      ) : (
        <div className="dim" style={{ fontSize: 13 }}>
          None yet: feedback goes out after a build fails verify.
        </div>
      )}
    </section>
  );
}

function IsolationPanel({ view }: { view: RunView }) {
  return (
    <section className="panel pad">
      <h2 className="panel-title" style={{ marginBottom: 6 }}>
        Isolation
      </h2>
      <p className="dim" style={{ margin: "0 0 12px", fontSize: 12 }}>
        {view.project
          ? "The test agent writes only the feature's acceptance tests. The builder can't read them, and can't change the project's tests, its package and test config, or the specs. Tool calls that were refused:"
          : "The test agent writes only tests/, the builder only src/, and the builder can't read tests/. Tool calls that were refused:"}
      </p>
      <div className="stack" style={{ fontSize: 13 }}>
        {view.refused.map((r) => (
          <div key={r.seq} style={{ display: "flex", gap: 10, alignItems: "baseline" }}>
            <span className="tone-bad">⊘</span>
            <span>
              <span className="mono">{r.agent}</span> · <span className="mono">{r.name}</span>
              {r.path && (
                <>
                  {" "}
                  <span className="mono">{r.path}</span>
                </>
              )}
              {r.unsure && <span className="dim"> · refused or failed</span>}
            </span>
          </div>
        ))}
        {view.refused.length === 0 && <span className="dim">None so far.</span>}
      </div>
    </section>
  );
}

const SPEEDS = [0.5, 1, 2, 4];
/** Long waits (a model thinking for a minute) are shortened so replay keeps moving. */
const MAX_GAP_MS = 2000;

export function ReplayView({
  meta,
  events,
  clauses,
  title,
  at,
  setAt,
}: {
  meta: RunMeta;
  events: StoredEvent[];
  clauses: Map<string, Clause>;
  title: string | undefined;
  at: number | null;
  setAt: (seq: number | null) => void;
}) {
  const steps = useMemo(() => events.filter(isStep), [events]);
  const full = useMemo(() => deriveRun(events), [events]);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  // Position: the index of the current step, 1-based. At the end by default.
  const pos = at === null ? steps.length : Math.max(1, steps.findIndex((e) => e.seq >= at) + 1 || steps.length);
  const cutoff = steps[pos - 1]?.seq ?? 0;
  const view = useMemo(() => (pos >= steps.length ? full : deriveRun(events.filter((e) => e.seq <= cutoff))), [events, cutoff, pos, steps.length, full]);
  const goto = (p: number) => setAt(p >= steps.length ? null : (steps[p - 1]?.seq ?? null));

  useEffect(() => {
    clearTimeout(timer.current);
    if (!playing) return;
    if (pos >= steps.length) {
      setPlaying(false);
      return;
    }
    const gap = (steps[pos]!.at - steps[pos - 1]!.at) / speed;
    timer.current = setTimeout(() => goto(pos + 1), Math.min(MAX_GAP_MS, Math.max(120, gap)));
    return () => clearTimeout(timer.current);
    // goto is recreated each render; pos, speed and playing are what matter.
  }, [playing, pos, speed, steps]);

  const toggle = () => {
    if (playing) return setPlaying(false);
    if (pos >= steps.length) goto(1);
    setPlaying(true);
  };

  const verify = latestVerify(full);
  const duration = meta.startedAt && meta.endedAt ? meta.endedAt - meta.startedAt : full.firstAt && full.lastAt ? full.lastAt - full.firstAt : 0;
  const passed = meta.result?.passed ?? verify?.passed;
  const total = meta.result?.total ?? verify?.total ?? full.targets.length;
  const vacuous = meta.result?.vacuous.length ?? (full.red.state === "done" ? full.red.vacuous.length : 0);
  const builds = meta.result?.iterations ?? full.builds.length;
  const firstAt = steps[0]?.at ?? 0;
  const markColor = (e: StoredEvent) => {
    const entry = full.timeline.find((t) => t.seq === e.seq);
    if (entry?.tone === "bad") return "var(--orange)";
    if (entry?.tone === "warn") return "var(--yellow)";
    if (entry?.tone === "ok") return "var(--green)";
    if (entry?.actor === "test-agent") return "var(--purple)";
    if (entry?.actor === "builder") return "var(--blue-text)";
    return "var(--muted)";
  };

  const chipText = meta.state === "passed" ? `✓ Passed in ${plural(builds, "build")}` : undefined;
  const runAgain = () =>
    api.startRun(meta.project, meta.feature, meta.mode).then(
      (m) => navigate(`/runs/${m.id}`),
      () => navigate(`/p/${meta.project}/features/${meta.feature}`),
    );

  return (
    <>
      <section className="head">
        <div style={{ flex: "1 1 480px", minWidth: 0 }}>
          <Crumbs meta={meta} extra={(meta.mode === "demo" ? "demo" : modelName(meta.model)) + (meta.code === "project" && meta.toolchain ? ` · ${meta.toolchain}` : "")} />
          <h1 className="title">
            {title ?? meta.feature}
            <StateChip state={meta.state}>{chipText}</StateChip>
          </h1>
        </div>
        <div className="btns">
          <Link to={`/runs/${meta.id}/code`} className="btn">
            View code
          </Link>
          <button type="button" className="btn" onClick={runAgain}>
            Run again
          </button>
        </div>
      </section>

      <section className="cards" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))" }}>
        <Stat label="Clauses" value={total ? `${passed ?? 0} / ${total}` : "–"} color={meta.state === "passed" ? "var(--green)" : total ? "var(--orange)" : undefined} />
        <Stat label="Duration" value={clock(duration, true)} />
        <Stat label="Tokens" value={num(tokenSum(meta.result?.tokens ?? full.tokens))} />
        <Stat label={full.project ? "Tests that already pass" : "Tests passing without code"} value={vacuous} color={vacuous ? "var(--yellow)" : undefined} />
        <Stat label="Refused calls" value={full.refused.length} color={full.refused.length ? "var(--orange)" : undefined} />
      </section>

      <Outcome meta={meta} view={full} />
      <ProjectSuitePanel view={full} />

      {steps.length > 0 && (
        <section className="panel pad" aria-label="Replay controls" style={{ display: "flex", flexDirection: "column", gap: 12, padding: "16px 18px" }}>
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "12px 20px" }}>
            <button type="button" className="play" onClick={toggle} aria-label={playing ? "Pause replay" : "Play replay"}>
              {playing ? (
                <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <rect x="5" y="4" width="5" height="16" rx="1" />
                  <rect x="14" y="4" width="5" height="16" rx="1" />
                </svg>
              ) : (
                <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M7 4v16l13-8z" />
                </svg>
              )}
            </button>
            <div className="mono" style={{ fontSize: 13, color: "var(--text-2)" }}>
              event <span style={{ color: "var(--text)" }}>{pos}</span> / {steps.length} ·{" "}
              <span style={{ color: "var(--text)" }}>{fmtT((steps[pos - 1]?.at ?? firstAt) - firstAt)}</span>
            </div>
            <div className="spacer" />
            <div role="group" aria-label="Playback speed" className="btns" style={{ gap: 4 }}>
              {SPEEDS.map((s) => (
                <button key={s} type="button" className="seg" style={{ minWidth: 44 }} aria-pressed={s === speed} onClick={() => setSpeed(s)}>
                  {s}×
                </button>
              ))}
            </div>
          </div>
          <div className="marks" aria-hidden="true">
            {steps.map((e, i) => (
              <div key={e.seq} style={{ background: markColor(e), opacity: i < pos ? 1 : 0.25 }} />
            ))}
          </div>
          <label htmlFor="scrub" className="sr-only">
            Replay position
          </label>
          <input
            id="scrub"
            className="scrub"
            type="range"
            min={1}
            max={steps.length}
            step={1}
            value={pos}
            onChange={(e) => {
              setPlaying(false);
              goto(Number(e.target.value));
            }}
          />
          <div className="legend">
            <span><span style={{ color: "var(--purple)" }}>■</span> test agent</span>
            <span><span style={{ color: "var(--blue-text)" }}>■</span> builder</span>
            <span><span style={{ color: "var(--orange)" }}>■</span> refused</span>
            <span><span style={{ color: "var(--yellow)" }}>■</span> warning</span>
            <span><span style={{ color: "var(--green)" }}>■</span> passed</span>
          </div>
        </section>
      )}

      <Pipeline view={view} ended={pos >= steps.length} />

      <div className="row">
        <section className="panel clip" style={{ flex: "1 1 420px", minWidth: 0 }}>
          <div className="panel-head">
            <h2 className="panel-title">Clauses at this point</h2>
          </div>
          <ClausesTable view={view} clauses={clauses} ended compact />
        </section>
        <section className="panel clip" style={{ flex: "999 1 560px", minWidth: 0 }}>
          <div className="panel-head">
            <h2 className="panel-title">Timeline</h2>
            <span className="panel-note">Click an event to jump to it</span>
          </div>
          <div className="events">
            {full.timeline.map((e) => (
              <TimelineRow
                key={e.seq}
                e={e}
                here={e.seq === cutoff}
                dimmed={e.seq > cutoff}
                onClick={() => {
                  setPlaying(false);
                  setAt(e.seq);
                }}
              />
            ))}
          </div>
        </section>
      </div>
    </>
  );
}
