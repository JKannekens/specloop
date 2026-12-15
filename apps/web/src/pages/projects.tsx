import { useState } from "react";
import { api, type ProjectDetail, type ProjectSummary, type ProjectToolchain, type RunSettings, type SettingSource } from "../api.js";
import { Layout, lastProject } from "../components/layout.js";
import { ErrorCard, Loading, StateChip } from "../components/ui.js";
import { ago, num } from "../format.js";
import { useLoad } from "../hooks.js";
import { Link } from "../router.js";

export function ProjectsPage() {
  const projects = useLoad("projects", api.projects, { pollMs: 5000 });
  const list = projects.data;
  const current = list?.find((p) => p.id === lastProject()) ?? list?.[0];

  return (
    <Layout {...(current ? { project: current.id } : {})} section="projects">
      <section>
        <h1 className="title" style={{ marginTop: 0 }}>
          Projects
        </h1>
        <p className="lede">
          Each project is a folder of Spec Kit features with its own settings. Projects are listed in{" "}
          <span className="mono">.specloop/projects.json</span> on the server: add one there and restart it.
        </p>
      </section>
      {projects.error && !list ? (
        <ErrorCard error={projects.error} retry={projects.reload} />
      ) : !list ? (
        <Loading what="projects" />
      ) : (
        <>
          <ProjectTable projects={list} />
          {current && <ProjectSettings id={current.id} />}
          {current && <ToolchainPanel key={current.id} id={current.id} />}
        </>
      )}
    </Layout>
  );
}

export function ProjectTable({ projects }: { projects: ProjectSummary[] }) {
  return (
    <section className="panel clip">
      <div className="scroll-x">
        <table className="t">
          <thead>
            <tr>
              <th scope="col" style={{ width: "28%" }}>Project</th>
              <th scope="col" style={{ width: "20%" }}>Toolchain</th>
              <th scope="col" style={{ width: "12%" }}>Features</th>
              <th scope="col">Last run</th>
            </tr>
          </thead>
          <tbody>
            {projects.map((p) => (
              <tr key={p.id}>
                <th scope="row">
                  <Link to={`/p/${p.id}/runs`} style={{ color: "var(--text)" }}>
                    {p.name}
                  </Link>
                  <div className="mono dim" style={{ fontSize: 12, fontWeight: 400 }}>
                    {p.id}
                  </div>
                </th>
                <td className="mono">{p.toolchain}</td>
                <td className="mono">
                  <Link to={`/p/${p.id}/features`}>{num(p.features)}</Link>
                </td>
                <td>
                  {p.lastRun ? (
                    <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                      <StateChip state={p.lastRun.state} />
                      <Link to={`/runs/${p.lastRun.id}`} className="mono" style={{ fontSize: 12 }}>
                        {p.lastRun.feature} · {ago(p.lastRun.createdAt)}
                      </Link>
                    </div>
                  ) : (
                    <span className="dim">No runs yet</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function ProjectSettings({ id, compact }: { id: string; compact?: boolean }) {
  const detail = useLoad(`project:${id}`, () => api.project(id));
  const p = detail.data;
  return (
    <section className="panel pad-lg" aria-label={`Settings of the ${id} project`}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", marginBottom: 12 }}>
        <h2 className="panel-title">{compact ? "Project settings" : `${p?.name ?? id} · settings`}</h2>
        {!compact && <Link to={`/p/${id}/features`}>Open features</Link>}
      </div>
      {detail.error && !p ? <ErrorCard error={detail.error} retry={detail.reload} /> : p ? <SettingsList p={p} compact={compact} /> : <Loading what="settings" />}
    </section>
  );
}

const ENV_VARS: Partial<Record<keyof RunSettings, string>> = {
  backend: "SPECLOOP_BACKEND",
  maxIterations: "SPECLOOP_MAX_ITERATIONS",
  tokenBudget: "SPECLOOP_MAX_TOKENS",
};

/** Says where a setting's value came from, next to the value. */
function SourceTag({ setting, source }: { setting: keyof RunSettings; source: SettingSource | undefined }) {
  if (!source) return null;
  const [label, title] =
    source === "project"
      ? ["set for this project", "Set in .specloop/projects.json"]
      : source === "env"
        ? [`from ${ENV_VARS[setting] ?? "an env var"}`, "Set by an environment variable on the server"]
        : ["default", "Not set for this project or by the server's environment, so the package default"];
  return (
    <span className="dim" style={{ fontSize: 12, marginRight: 10 }} title={title}>
      {label}
    </span>
  );
}

export function SettingsList({ p, compact }: { p: ProjectDetail; compact?: boolean | undefined }) {
  const s = p.settings;
  const row = (label: string, setting: keyof RunSettings, value: string) => (
    <div className="kv">
      <span>{label}</span>
      <span>
        <SourceTag setting={setting} source={p.sources?.[setting]} />
        <span className="mono">{value}</span>
      </span>
    </div>
  );
  return (
    <div className="stack" style={{ fontSize: 13 }}>
      {s.backend && row("Runs on", "backend", s.backend === "claude-code" ? "Claude Code · subscription" : "API credit")}
      {row("Model", "model", s.model)}
      {row("Effort", "effort", s.effort)}
      {row("Max builds", "maxIterations", num(s.maxIterations))}
      {row("Token budget", "tokenBudget", num(s.tokenBudget))}
      {row("Toolchain", "toolchain", s.toolchain === "auto" ? "auto · picked from the project's files" : s.toolchain)}
      {s.code && row("Builds on", "code", s.code === "project" ? "the project's code at HEAD" : "an empty src/")}
      {s.code === "project" && s.acceptanceDir && row("Acceptance tests", "acceptanceDir", `${s.acceptanceDir}/<feature>/`)}
      {!compact && (
        <>
          <div className="kv"><span>Specs folder</span><span className="mono">{p.specsDir}</span></div>
          <div className="kv"><span>Constitution</span>{p.constitution ? <span className="mono">{p.constitution}</span> : <span className="dim">none found</span>}</div>
        </>
      )}
      <p className="dim" style={{ margin: "4px 0 0", fontSize: 12 }}>
        Set for the whole project in <span className="mono">.specloop/projects.json</span> on the server. A setting left out comes from the
        server's environment, then the package default. The dashboard can't change settings.
        {compact && (
          <>
            {" "}
            <Link to="/projects" style={{ color: "var(--blue-text)" }}>
              All projects
            </Link>
          </>
        )}
      </p>
    </div>
  );
}

/** The toolchain a project describes itself, with a button that checks it. Nothing for built-in toolchains. */
export function ToolchainPanel({ id }: { id: string }) {
  const [polling, setPolling] = useState(false);
  const [error, setError] = useState<Error>();
  const loaded = useLoad(`toolchain:${id}`, () => api.toolchain(id).then((t) => (setPolling(isTrying(t)), t)), polling ? { pollMs: 1500 } : {});
  const start = () => {
    setError(undefined);
    api.tryToolchain(id).then(() => (setPolling(true), loaded.reload()), setError);
  };
  const t = loaded.data;
  if (!t?.description) return null;
  return <ToolchainView t={t} start={start} error={error ?? loaded.error} />;
}

const isTrying = (t: ProjectToolchain) => t.try?.state === "queued" || t.try?.state === "running";

export function ToolchainView({ t, start, error }: { t: ProjectToolchain; start: () => void; error?: Error | undefined }) {
  const d = t.description!;
  const last = t.try;
  const trying = isTrying(t);
  const failed = last?.checks.filter((c) => !c.ok).length ?? 0;
  const command = (label: string, text: string) => (
    <div>
      <div className="dim" style={{ fontSize: 12, marginBottom: 4 }}>{label}</div>
      <div className="cmd">{text}</div>
    </div>
  );
  return (
    <section className="panel pad-lg" aria-label={`Toolchain ${d.name}`}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap", marginBottom: 12 }}>
        <h2 className="panel-title">Toolchain · {d.name}</h2>
        <button type="button" className="btn" onClick={start} disabled={trying}>
          {trying ? "Trying…" : last ? "Try again" : "Try"}
        </button>
      </div>
      <div className="stack" style={{ fontSize: 13 }}>
        <div className="kv"><span>Docker image</span><span className="mono">{d.image}</span></div>
        <div className="kv"><span>Test files</span><span className="mono">{d.testFiles.join(", ")}</span></div>
        {d.install && command("Install, with network access", d.install.command)}
        {command("The project's tests, without network access", d.suite.run)}
        {command("A feature's acceptance tests, without network access", d.acceptance.run)}
        {error && <p className="error-text" role="alert">{error.message}</p>}
        <div aria-live="polite" className="stack">
          {!last && (
            <p className="dim" style={{ margin: 0 }}>
              Not tried since the server started. Try installs the project, runs its tests and runs sample tests with known results. It makes no
              model calls.
            </p>
          )}
          {last && (
            <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
              <span className={`chip ${last.state === "passed" ? "green" : last.state === "failed" ? "orange" : "blue"}`}>
                {last.state === "queued" ? "Waiting for the current run" : last.state === "running" ? "Running" : last.state === "passed" ? "Every check passed" : failed ? `${failed} of ${last.checks.length} checks failed` : "Stopped"}
              </span>
              <span className="dim mono" style={{ fontSize: 12 }}>
                {last.commit.slice(0, 8)} · {ago(last.endedAt ?? last.createdAt)}
              </span>
            </div>
          )}
          {last?.checks.map((c) => (
            <div key={c.id} style={{ display: "flex", gap: 10 }}>
              <span aria-hidden="true" style={{ color: c.ok ? "var(--green)" : "var(--orange)" }}>{c.ok ? "✓" : "✗"}</span>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div>{c.title}{!c.ok && <span className="error-text"> · failed</span>}</div>
                <div className={c.ok ? "dim" : "cmd"} style={{ fontSize: 12, whiteSpace: "pre-wrap", ...(c.ok ? {} : { marginTop: 4 }) }}>{c.detail}</div>
              </div>
            </div>
          ))}
          {last?.error && <p className="error-text" style={{ margin: 0 }}>{last.error}</p>}
          {last?.suite && last.suite.failed > 0 && (
            <p className="dim" style={{ margin: 0 }}>
              These tests of the project already fail, so runs don't count them as broken: {last.suite.failing.slice(0, 5).join(", ")}
              {last.suite.failed > 5 && ` and ${last.suite.failed - 5} more`}.
            </p>
          )}
          {last && !last.samples && (
            <p className="error-text" style={{ margin: 0 }}>
              This toolchain has no samples, so nothing shows yet that a failing test is seen as failing. Add <span className="mono">samples</span> to it.
            </p>
          )}
          {last?.sandbox === "local" && (
            <p className="error-text" style={{ margin: 0 }}>
              The server runs without Docker, so this was checked on the server's own machine and not in {d.image}.
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
