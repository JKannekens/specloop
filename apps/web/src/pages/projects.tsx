import { api, type ProjectDetail, type ProjectSummary, type RunSettings, type SettingSource } from "../api.js";
import { Layout, lastProject } from "../components/layout.js";
import { ErrorCard, Loading, StateChip } from "../components/ui.js";
import { ago, num } from "../format.js";
import { useLoad } from "../hooks.js";
import { Link } from "../router.js";
import { ToolchainPanel } from "./toolchain.js";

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
        : source === "toolchain"
          ? ["from the toolchain", "The toolchain Claude found needs it"]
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
      {row("Toolchain", "toolchain", s.toolchain === "auto" ? "auto · found by Claude, or picked from the project's files" : s.toolchain)}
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
