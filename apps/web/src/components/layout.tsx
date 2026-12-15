import { type ReactNode, useEffect } from "react";
import { api } from "../api.js";
import { useLoad } from "../hooks.js";
import { Link } from "../router.js";
import { Logo } from "./ui.js";

const LAST_PROJECT = "specloop.project";

export const lastProject = () => {
  try {
    return localStorage.getItem(LAST_PROJECT);
  } catch {
    return null;
  }
};

export type Section = "runs" | "features" | "projects";

/** Header and page frame. `project` scopes the nav; it's remembered for the next visit. */
export function Layout({ project, section, children }: { project?: string; section?: Section; children: ReactNode }) {
  const detail = useLoad(project ? `project:${project}` : null, () => api.project(project!));
  const settings = detail.data?.settings;

  useEffect(() => {
    if (!project) return;
    try {
      localStorage.setItem(LAST_PROJECT, project);
    } catch {
      // Private mode: nothing to remember.
    }
  }, [project]);

  return (
    <>
      <header className="top">
        <Link to={project ? `/p/${project}/runs` : "/"} className="logo">
          <Logo />
          specloop
        </Link>
        <Link to="/projects" className="switcher" aria-label={project ? `Project ${project}. Switch project` : "Projects"} aria-current={section === "projects" ? "page" : undefined}>
          <span className="dim">project</span>
          <span className="mono">{project ?? "all"}</span>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="M6 9l6 6 6-6" />
          </svg>
        </Link>
        {project && (
          <nav className="nav" aria-label="Sections">
            <Link to={`/p/${project}/runs`} aria-current={section === "runs" ? "page" : undefined}>
              Runs
            </Link>
            <Link to={`/p/${project}/features`} aria-current={section === "features" ? "page" : undefined}>
              Features
            </Link>
          </nav>
        )}
        <div className="spacer" />
        {settings && (
          <span className="mono dim" style={{ fontSize: 12 }}>
            {settings.toolchain === "auto" ? "auto toolchain" : settings.toolchain} · {settings.model}
          </span>
        )}
      </header>
      <main className="page">{children}</main>
    </>
  );
}
