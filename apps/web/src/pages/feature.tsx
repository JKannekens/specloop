import type { Clause, Story } from "@specloop/core";
import { useState } from "react";
import { api, type Feature, type FeatureSummary, type RunMode } from "../api.js";
import { Layout } from "../components/layout.js";
import { ErrorCard, Loading } from "../components/ui.js";
import { modelName, plural } from "../format.js";
import { useLoad } from "../hooks.js";
import { Link, navigate } from "../router.js";
import { ProjectSettings } from "./projects.js";
import { DEMO_FEATURE } from "./runs.js";

export function FeaturePage({ project, id }: { project: string; id?: string | undefined }) {
  const list = useLoad(`features:${project}`, () => api.features(project));
  const selected = id ?? list.data?.[0]?.id;
  const feature = useLoad(selected ? `feature:${project}/${selected}` : null, () => api.feature(project, selected!));
  const detail = useLoad(`project:${project}`, () => api.project(project));

  return (
    <Layout project={project} section="features">
      {list.error && !list.data ? (
        <ErrorCard error={list.error} retry={list.reload} />
      ) : !list.data ? (
        <Loading what="features" />
      ) : list.data.length === 0 ? (
        <div className="card">
          <div className="headline">No features in this project</div>
          <div className="body">Features are folders with a spec.md, found in the project's specs folder on the server.</div>
        </div>
      ) : (
        <div className="row">
          <FeatureNav project={project} features={list.data} selected={selected} />
          <div className="grow">
            {feature.error && !feature.data ? (
              <ErrorCard error={feature.error} retry={feature.reload} />
            ) : feature.data ? (
              <FeatureView project={project} feature={feature.data} model={detail.data?.settings.model} />
            ) : (
              <Loading what="the feature" />
            )}
          </div>
        </div>
      )}
    </Layout>
  );
}

function FeatureNav({ project, features, selected }: { project: string; features: FeatureSummary[]; selected: string | undefined }) {
  return (
    <nav aria-label="Features" className="feature-nav">
      <div className="k" style={{ padding: "0 4px 4px" }}>
        Features
      </div>
      {features.map((f) => (
        <Link key={f.id} to={`/p/${project}/features/${f.id}`} className="panel feature-link" aria-current={f.id === selected ? "page" : undefined}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "center" }}>
            <span style={{ fontWeight: 500 }}>{f.title}</span>
            {f.blocked ? <span className="tone-bad" style={{ fontSize: 12 }}>⊘ blocked</span> : <span className="tone-ok" style={{ fontSize: 12 }}>✓ ready</span>}
          </div>
          <div className="mono dim" style={{ fontSize: 12 }}>
            {f.id} · {plural(f.clauses, "clause")}
          </div>
        </Link>
      ))}
    </nav>
  );
}

/** The spec's one-line description, from `**Input**: User description: "…"`. */
function description(f: Feature): string | undefined {
  const input = f.spec.meta.Input;
  if (!input) return undefined;
  return /"(.+)"/.exec(input)?.[1] ?? input;
}

export function FeatureView({ project, feature: f, model }: { project: string; feature: Feature; model?: string | undefined }) {
  const [starting, setStarting] = useState<RunMode>();
  const [error, setError] = useState<Error>();
  const errors = f.issues.filter((i) => i.level === "error");
  const warnings = f.issues.length - errors.length;
  const acceptance = f.spec.clauses.filter((c) => c.kind === "acceptance");
  const others = f.spec.clauses.filter((c) => c.kind !== "acceptance");
  const tasks = f.tasks?.tasks ?? [];
  const desc = description(f);

  const start = (mode: RunMode) => {
    setStarting(mode);
    setError(undefined);
    api.startRun(project, f.id, mode).then(
      (m) => navigate(`/runs/${m.id}`),
      (e: Error) => {
        setError(e);
        setStarting(undefined);
      },
    );
  };

  return (
    <>
      <section className="head">
        <div style={{ minWidth: 0 }}>
          <div className="crumbs">
            <Link to={`/p/${project}/runs`}>{project}</Link> / {f.id} · spec.md{f.plan ? " · plan.md" : ""}
            {f.tasks ? " · tasks.md" : ""}
          </div>
          <h1 className="title">
            {f.spec.title}
            {errors.length ? (
              <span className="chip orange">⊘ Blocked · {plural(errors.length, "error")}</span>
            ) : (
              <span className="chip green">✓ Ready to build{warnings ? ` · ${plural(warnings, "warning")}` : " · 0 errors"}</span>
            )}
          </h1>
          {desc && <p className="lede">{desc}</p>}
        </div>
        <div className="btns">
          {f.id === DEMO_FEATURE && (
            <button type="button" className="btn" disabled={!!starting} onClick={() => start("demo")}>
              {starting === "demo" ? "Starting…" : "Run demo"}
            </button>
          )}
          <button type="button" className="btn primary" disabled={!!starting || errors.length > 0} onClick={() => start("claude")}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M7 4v16l13-8z" />
            </svg>
            {starting === "claude" ? "Starting…" : `Run with ${modelName(model)}`}
          </button>
        </div>
      </section>
      {error && <ErrorCard error={error} />}

      {f.issues.length > 0 && (
        <section className="panel pad-lg" aria-label="Spec issues">
          <h2 className="panel-title" style={{ marginBottom: 12 }}>
            {errors.length ? "Fix these before a run" : "Warnings"}
          </h2>
          <div className="stack" style={{ fontSize: 13 }}>
            {f.issues.map((i, n) => (
              <div key={n} style={{ display: "flex", gap: 12, alignItems: "baseline" }}>
                <span className={i.level === "error" ? "tone-bad" : "tone-warn"}>{i.level === "error" ? "⊘" : "!"}</span>
                <span style={{ minWidth: 0 }}>
                  {i.ref && <span className="mono">{i.ref}: </span>}
                  {i.message}
                  {i.source && (
                    <span className="mono dim" style={{ fontSize: 12 }}>
                      {" "}
                      · {i.source.file}:{i.source.line}
                    </span>
                  )}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      {f.spec.stories.map((s) => (
        <StoryPanel key={s.id} story={s} clauses={acceptance.filter((c) => c.story === s.id)} />
      ))}
      {acceptance.some((c) => !c.story) && <StoryPanel clauses={acceptance.filter((c) => !c.story)} />}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))", gap: 24 }}>
        <section className="panel pad-lg">
          <h2 className="panel-title" style={{ marginBottom: 12 }}>
            Requirements and criteria
          </h2>
          <div className="stack" style={{ fontSize: 13 }}>
            {others.map((c) => (
              <div key={c.id} style={{ display: "flex", gap: 12 }}>
                <span className="mono" style={{ flex: "none", width: 64, color: c.kind === "edge" ? "var(--muted)" : "var(--blue)" }}>
                  {c.id}
                </span>
                <span className="spec-text" style={{ color: "var(--text-2)" }}>
                  {c.text}
                </span>
              </div>
            ))}
            {others.length === 0 && <span className="dim">None in this spec.</span>}
          </div>
          <p className="dim" style={{ margin: "14px 0 0", fontSize: 12 }}>
            Context for both agents. Only acceptance clauses become hidden tests.
          </p>
        </section>

        <section className="panel pad-lg">
          <h2 className="panel-title" style={{ marginBottom: 12 }}>
            Tasks
          </h2>
          <div className="stack" style={{ fontSize: 13, gap: 12 }}>
            {tasks.map((t) => (
              <div key={t.id} style={{ display: "flex", gap: 12, alignItems: "flex-start" }}>
                <span className="mono muted" style={{ flex: "none" }}>
                  {t.id}
                </span>
                <div style={{ minWidth: 0 }}>
                  <div>
                    {t.description}{" "}
                    {t.parallel && <span className="chip small">parallel</span>}
                  </div>
                  <div className="mono dim" style={{ fontSize: 12 }}>
                    {[t.story, ...t.files, t.dependsOn.length ? `after ${t.dependsOn.join(", ")}` : ""].filter(Boolean).join(" · ")}
                  </div>
                </div>
              </div>
            ))}
            {tasks.length === 0 && <span className="dim">{f.tasks ? "tasks.md has no tasks." : "No tasks.md."}</span>}
          </div>
        </section>

        <ProjectSettings id={project} compact />
      </div>
    </>
  );
}

function StoryPanel({ story, clauses }: { story?: Story; clauses: Clause[] }) {
  return (
    <section className="panel pad-lg">
      <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", gap: 8, alignItems: "baseline" }}>
        <h2 style={{ fontSize: 17, fontWeight: 600 }}>
          {story ? (
            <>
              <span className="mono" style={{ color: "var(--blue)" }}>
                {story.id}
              </span>{" "}
              {story.title}
            </>
          ) : (
            "Other acceptance clauses"
          )}
        </h2>
        {story?.priority && <span className="chip">Priority {story.priority}</span>}
      </div>
      {story?.description && <p style={{ margin: "8px 0 0", color: "var(--text-2)" }}>{story.description}</p>}
      {story?.independentTest && (
        <p className="dim" style={{ margin: "4px 0 0", fontSize: 13 }}>
          Independent test: {story.independentTest}
        </p>
      )}
      <div className="k" style={{ marginTop: 20 }}>
        Acceptance clauses · become hidden tests
      </div>
      <div className="stack" style={{ marginTop: 10 }}>
        {clauses.map((c) => (
          <div key={c.id} className="clause">
            <span className="id">{c.id}</span>
            <div style={{ flex: "1 1 320px", minWidth: 0 }}>
              <Gwt clause={c} />
              {c.clarifications.map((q, i) => (
                <div key={i} className="tone-bad" style={{ marginTop: 6, fontSize: 12 }}>
                  Needs clarification: {q}
                </div>
              ))}
            </div>
          </div>
        ))}
        {clauses.length === 0 && <span className="tone-warn" style={{ fontSize: 13 }}>No acceptance scenarios, so nothing to test.</span>}
      </div>
    </section>
  );
}

export function Gwt({ clause: c }: { clause: Clause }) {
  if (!c.gwt) return <div className="spec-text" style={{ fontSize: 13 }}>{c.text}</div>;
  return (
    <div className="gwt">
      <span className="w">Given</span>
      <span>{c.gwt.given}</span>
      <span className="w">When</span>
      <span>{c.gwt.when}</span>
      <span className="w">Then</span>
      <span>{c.gwt.then}</span>
    </div>
  );
}
