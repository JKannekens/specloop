import { useMemo } from "react";
import { api, isFinal, type SnapshotInfo } from "../api.js";
import { Layout } from "../components/layout.js";
import { ErrorCard, Loading } from "../components/ui.js";
import { type DiffLine, diffLines, diffStats, splitLines } from "../diff.js";
import { plural, shortId } from "../format.js";
import { useLoad } from "../hooks.js";
import { Link, setQuery, useLocation } from "../router.js";
import { deriveRun, type RunView } from "../run-model.js";

interface Version {
  /** "b2" = build 2's file; "d2" = diff from the previous version to build 2; "t1" = tests attempt 1. */
  key: string;
  label: string;
  stage: "src" | "tests";
  iteration: number;
  /** For diffs: the iteration compared against. */
  from?: number;
}

/** The tabs for one file: each saved version, plus a diff between consecutive builds. */
export function versionsFor(snapshots: SnapshotInfo[], path: string): Version[] {
  const stage = path.startsWith("tests/") ? "tests" : "src";
  const its = snapshots.filter((s) => s.stage === stage && s.files.includes(path)).map((s) => s.iteration);
  if (stage === "tests") return its.map((i) => ({ key: `t${i}`, label: its.length > 1 ? `Tests #${i}` : "Tests", stage, iteration: i }));
  const out: Version[] = [];
  its.forEach((i, n) => {
    const prev = its[n - 1];
    if (prev !== undefined) out.push({ key: `d${i}`, label: `Diff #${prev} → #${i}`, stage, iteration: i, from: prev });
  });
  for (const i of its) out.push({ key: `b${i}`, label: `Build #${i}`, stage, iteration: i });
  return out;
}

export function CodePage({ id }: { id: string }) {
  const { query } = useLocation();
  const meta = useLoad(`run:${id}`, () => api.run(id));
  const files = useLoad(`files:${id}`, () => api.files(id));
  const events = useLoad(`events:${id}`, () => api.events(id));
  const view = useMemo(() => (events.data ? deriveRun(events.data) : undefined), [events.data]);
  const m = meta.data;
  const snaps = files.data ?? [];
  const ended = m ? isFinal(m.state) : false;

  const srcFiles = [...new Set(snaps.filter((s) => s.stage === "src").flatMap((s) => s.files))].sort();
  const lastTests = snaps.filter((s) => s.stage === "tests").at(-1);
  const testFiles = ended ? (lastTests?.files ?? []) : [];
  const path = [...srcFiles, ...testFiles].find((p) => p === query.get("file")) ?? srcFiles[0] ?? testFiles[0];
  const versions = path ? versionsFor(snaps, path) : [];
  // Default: the latest diff between builds, else the latest version.
  const version = versions.find((v) => v.key === query.get("v")) ?? versions.filter((v) => v.from !== undefined).at(-1) ?? versions.at(-1);

  const a = useLoad(version?.from !== undefined && path ? `file:${id}/${version.stage}/${version.from}/${path}` : null, () =>
    api.file(id, version!.stage, version!.from!, path!),
  );
  const b = useLoad(version && path ? `file:${id}/${version.stage}/${version.iteration}/${path}` : null, () => api.file(id, version!.stage, version!.iteration, path!));

  if (!m) return <Layout>{meta.error ? <ErrorCard error={meta.error} retry={meta.reload} /> : <Loading what="the run" />}</Layout>;

  const lines: DiffLine[] | undefined =
    b.data === undefined ? undefined : version?.from !== undefined ? (a.data === undefined ? undefined : diffLines(a.data, b.data)) : splitLines(b.data).map((text, i) => ({ kind: "same", a: i + 1, text }));

  return (
    <Layout project={m.project} section="runs">
      <section className="head">
        <div>
          <div className="crumbs">
            <Link to="/projects">{m.project}</Link> / <Link to={`/p/${m.project}/runs`}>runs</Link> / <Link to={`/runs/${m.id}`}>{shortId(m.id)}</Link> / code
          </div>
          <h1 className="title">What the agents wrote</h1>
        </div>
        <Link to={`/runs/${m.id}`} className="btn">
          Back to the run
        </Link>
      </section>

      {files.error && !files.data ? (
        <ErrorCard error={files.error} retry={files.reload} />
      ) : !files.data ? (
        <Loading what="files" />
      ) : snaps.length === 0 ? (
        <div className="card">
          <div className="headline">No files saved for this run</div>
          <div className="body">Files are saved after each test-agent attempt and each build. Runs from before the dashboard didn't save them.</div>
        </div>
      ) : (
        <div className="row">
          <nav aria-label="Files" className="panel files">
            <div className="k" style={{ padding: "0 10px 6px" }}>
              src · builder
            </div>
            {srcFiles.map((p) => (
              <FileLink key={p} path={p} current={p === path} />
            ))}
            {srcFiles.length === 0 && <div className="f dim">no builds yet</div>}
            <div className="k" style={{ padding: "16px 10px 6px" }}>
              tests · hidden during the run
            </div>
            {ended ? (
              testFiles.map((p) => <FileLink key={p} path={p} current={p === path} vacuous={view?.clauses.some((c) => c.vacuous && p.includes(`${c.id}.`))} />)
            ) : (
              <div className="f dim" style={{ cursor: "default" }}>
                shown when the run ends
              </div>
            )}
          </nav>

          <section className="panel clip" style={{ flex: "999 1 560px", minWidth: 0 }}>
            <div className="toolbar">
              <span className="mono" style={{ fontSize: 13 }}>
                {path}
              </span>
              <div className="spacer" />
              <div role="tablist" aria-label="Version" className="btns" style={{ gap: 4 }}>
                {versions.map((v) => (
                  <button key={v.key} type="button" role="tab" className="seg" aria-selected={v.key === version?.key} onClick={() => setQuery("v", v.key, { replace: true })}>
                    {v.label}
                  </button>
                ))}
              </div>
            </div>
            {version && <div className="toolbar muted" style={{ fontSize: 12 }}>{versionSummary(version, view, lines)}</div>}
            <div className="scroll-x" style={{ padding: "8px 0" }}>
              {a.error || b.error ? (
                <div style={{ padding: 16 }}>
                  <ErrorCard error={(a.error ?? b.error)!} />
                </div>
              ) : lines ? (
                lines.map((l, i) => (
                  <div key={i} className={`ln ${l.kind}`}>
                    <span className="no">{l.a ?? ""}</span>
                    <span className="no">{version?.from !== undefined ? (l.b ?? "") : ""}</span>
                    <span className="sign">{l.kind === "add" ? "+" : l.kind === "del" ? "−" : ""}</span>
                    <span className="src">{l.text}</span>
                  </div>
                ))
              ) : (
                <div style={{ padding: 16 }}>
                  <Loading what="the file" />
                </div>
              )}
            </div>
          </section>

          {view && version?.stage === "src" && <WhyPanel view={view} iteration={version.iteration} />}
        </div>
      )}
    </Layout>
  );
}

function FileLink({ path, current, vacuous }: { path: string; current: boolean; vacuous?: boolean | undefined }) {
  return (
    <button type="button" className="f" aria-current={current} onClick={() => setQuery("file", path)}>
      <span>{path.replace(/^(src|tests)\//, "")}</span>
      {vacuous && (
        <span className="tone-warn" title="Passes without code: this test passed before any code existed">
          !
        </span>
      )}
    </button>
  );
}

function versionSummary(v: { stage: string; iteration: number; from?: number }, view: RunView | undefined, lines: DiffLine[] | undefined): string {
  if (v.stage === "tests") return `Written by the test agent${v.iteration > 1 ? ` in repair attempt ${v.iteration - 1}` : ""}. The builder never saw it.`;
  const build = view?.builds.find((b) => b.iteration === v.iteration);
  const verify = build?.verify ? `verify ${build.verify.passed} / ${build.verify.total}` : "not verified";
  if (v.from !== undefined) {
    const s = lines ? diffStats(lines) : undefined;
    const prev = view?.builds.find((b) => b.iteration === v.from);
    const failing = prev?.verify?.results.filter((r) => r.status !== "passed").map((r) => r.id) ?? [];
    return `${s ? `${plural(s.removed, "line")} removed, ${s.added} added · ` : ""}written in builder attempt ${v.iteration}${failing.length ? ` after feedback on ${failing.join(", ")}` : ""} · ${verify}`;
  }
  const checks = build?.checks.map((c) => `${c.check} ${c.passed ? "passed" : "failed"}`).join(", ");
  return `Attempt ${v.iteration}${checks ? ` · ${checks}` : ""} · ${verify}`;
}

function WhyPanel({ view, iteration }: { view: RunView; iteration: number }) {
  const build = view.builds.find((b) => b.iteration === iteration);
  const prev = view.builds.find((b) => b.iteration === iteration - 1);
  const feedback = prev?.verify?.results.filter((r) => r.status !== "passed") ?? [];
  return (
    <aside className="panel pad" style={{ flex: "1 1 280px", maxWidth: 360, minWidth: 0, display: "flex", flexDirection: "column", gap: 16 }}>
      <div>
        <div className="k">The builder's note</div>
        <p style={{ margin: "8px 0 0", fontSize: 13, color: "var(--text-2)" }}>{build?.summary || <span className="dim">No summary.</span>}</p>
      </div>
      {feedback.length > 0 && (
        <div>
          <div className="k" style={{ marginBottom: 8 }}>
            Feedback it got
          </div>
          {feedback.map((r) => (
            <div key={r.id} className="result failed" style={{ marginBottom: 8 }}>
              <div className="mono tone-bad" style={{ fontSize: 12 }}>
                {r.id} · build #{iteration - 1}
              </div>
              {r.failures.map((f, i) => (
                <div key={i} className="failure">
                  {f}
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
      <div className="stack" style={{ fontSize: 13, gap: 8 }}>
        {view.builds.map((b) => (
          <div key={b.iteration} className="kv">
            <span>Build #{b.iteration}</span>
            <span className={`mono ${b.verify ? (b.verify.allPassed ? "tone-ok" : "tone-bad") : "dim"}`}>{b.verify ? `${b.verify.passed} / ${b.verify.total}` : "–"}</span>
          </div>
        ))}
      </div>
    </aside>
  );
}
