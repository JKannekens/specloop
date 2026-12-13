import { useEffect } from "react";
import { api } from "./api.js";
import { Layout, lastProject } from "./components/layout.js";
import { ErrorCard, Loading } from "./components/ui.js";
import { useLoad } from "./hooks.js";
import { match, navigate, useLocation } from "./router.js";
import { CodePage } from "./pages/code.js";
import { FeaturePage } from "./pages/feature.js";
import { ProjectsPage } from "./pages/projects.js";
import { RunPage } from "./pages/run.js";
import { RunsPage } from "./pages/runs.js";

export function App() {
  const { path } = useLocation();
  let p: Record<string, string> | null;
  if ((p = match("/projects", path))) return <ProjectsPage />;
  if ((p = match("/p/:project/runs", path))) return <RunsPage key={p.project} project={p.project!} />;
  if ((p = match("/p/:project/features", path))) return <FeaturePage key={p.project} project={p.project!} />;
  if ((p = match("/p/:project/features/:id", path))) return <FeaturePage key={p.project} project={p.project!} id={p.id} />;
  if ((p = match("/p/:project", path))) return <Redirect to={`/p/${p.project}/runs`} />;
  if ((p = match("/runs/:id", path))) return <RunPage key={p.id} id={p.id!} />;
  if ((p = match("/runs/:id/code", path))) return <CodePage key={p.id} id={p.id!} />;
  if (path === "/") return <Home />;
  return (
    <Layout>
      <div className="card">
        <div className="headline">Page not found</div>
        <div className="body">
          Nothing lives at <span className="mono">{path}</span>.
        </div>
        <div>
          <a href="/" className="btn">
            Go to the dashboard
          </a>
        </div>
      </div>
    </Layout>
  );
}

function Redirect({ to }: { to: string }) {
  useEffect(() => navigate(to, { replace: true }), [to]);
  return null;
}

/** Open the project used last, else the first one. */
function Home() {
  const projects = useLoad("projects", api.projects);
  const list = projects.data;
  const target = list?.find((p) => p.id === lastProject()) ?? list?.[0];
  if (target) return <Redirect to={`/p/${target.id}/runs`} />;
  return (
    <Layout>
      {projects.error ? (
        <ErrorCard error={projects.error} retry={projects.reload} />
      ) : list ? (
        <div className="card">
          <div className="headline">No projects</div>
          <div className="body">The server has no projects. Add one to .specloop/projects.json and restart it.</div>
        </div>
      ) : (
        <Loading what="projects" />
      )}
    </Layout>
  );
}
