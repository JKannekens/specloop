import type { Clause } from "@specloop/core";
import { useEffect, useRef } from "react";
import { api, type Feature, isFinal, type RunMeta } from "../api.js";
import { ErrorCard, Loading } from "../components/ui.js";
import { shortId } from "../format.js";
import { useLoad } from "../hooks.js";
import { Link, setQuery } from "../router.js";
import type { RunView } from "../run-model.js";
import { Gwt } from "./feature.js";

/** The latest tests snapshot's file for a clause, e.g. tests/US1-AS2.test.ts. */
export function testFileFor(files: string[], clauseId: string): string | undefined {
  return files.find((p) => (p.split("/").pop() ?? "").startsWith(`${clauseId}.`));
}

export function ClauseDrawer({
  meta,
  clauseId,
  clause,
  feature,
  view,
  onJump,
}: {
  meta: RunMeta;
  clauseId: string;
  clause: Clause | undefined;
  feature: Feature | undefined;
  view: RunView;
  onJump: ((seq: number) => void) | undefined;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const close = () => setQuery("clause", null);
  const row = view.clauses.find((c) => c.id === clauseId);
  const builds = view.builds.filter((b) => row?.byBuild.has(b.iteration));
  const lastBuild = builds.at(-1);
  const latest = row?.latest;
  const story = feature?.spec.stories.find((s) => s.id === clause?.story);
  const tasks = feature?.tasks?.tasks.filter((t) => t.clauseIds.includes(clauseId)) ?? [];
  const firstFail = builds.find((b) => row?.byBuild.get(b.iteration)?.status !== "passed");
  const ended = isFinal(meta.state);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      previous?.focus();
    };
  }, []);

  return (
    <>
      <div className="scrim" onClick={close} aria-hidden="true" />
      <aside className="drawer" role="dialog" aria-modal="true" aria-label={`Clause ${clauseId}`}>
        <div className="drawer-head">
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="mono dim" style={{ fontSize: 12 }}>
              run {shortId(meta.id)} · acceptance clause
            </div>
            <h2 className="mono" style={{ marginTop: 4, fontSize: 20, fontWeight: 500, display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
              {clauseId}
              {latest && lastBuild ? (
                latest.status === "passed" ? (
                  <span className="chip green">✓ Passed in build #{lastBuild.iteration}</span>
                ) : (
                  <span className="chip orange">
                    ✗ {latest.status} in build #{lastBuild.iteration}
                  </span>
                )
              ) : (
                <span className="chip">Not verified yet</span>
              )}
            </h2>
          </div>
          <button ref={closeRef} type="button" className="icon-btn" aria-label="Close" onClick={close}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>

        <div className="drawer-body">
          <section>
            {clause ? <Gwt clause={clause} /> : <div className="dim">This clause isn't in the feature's current spec.</div>}
            {clause && (
              <div className="mono dim" style={{ marginTop: 10, fontSize: 12 }}>
                {clause.source.file}:{clause.source.line} · hash {clause.hash}
                {story ? ` · ${story.id} ${story.title}${story.priority ? ` (${story.priority})` : ""}` : ""}
              </div>
            )}
          </section>

          <section>
            <div className="k">Results by build</div>
            {builds.length ? (
              <ol style={{ listStyle: "none", margin: "10px 0 0", padding: 0, display: "flex", flexDirection: "column", gap: 10 }}>
                {builds.map((b) => {
                  const r = row!.byBuild.get(b.iteration)!;
                  const ok = r.status === "passed";
                  const later = view.builds.some((x) => x.iteration > b.iteration);
                  return (
                    <li key={b.iteration} className={`result ${ok ? "passed" : "failed"}`}>
                      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                        <span style={{ fontWeight: 500 }}>Build #{b.iteration}</span>
                        <span className={ok ? "tone-ok" : "tone-bad"}>{ok ? "✓ passed" : `✗ ${r.status}`}</span>
                      </div>
                      {r.failures.map((f, i) => (
                        <div key={i} className="failure">
                          {f}
                        </div>
                      ))}
                      {!ok && later && (
                        <div className="muted" style={{ marginTop: 6, fontSize: 12 }}>
                          Sent to the builder as feedback: clause text and this message only.
                        </div>
                      )}
                    </li>
                  );
                })}
              </ol>
            ) : (
              <p className="dim" style={{ margin: "8px 0 0", fontSize: 13 }}>
                {row?.vacuous ? "Its test passed before any code existed, so it doesn't check anything. " : ""}No build has been verified yet.
              </p>
            )}
          </section>

          <section>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
              <div className="k">Hidden test</div>
            </div>
            {ended ? <HiddenTest runId={meta.id} clauseId={clauseId} /> : (
              <p className="muted" style={{ margin: "6px 0 0", fontSize: 12 }}>
                Hidden while the run is going. It shows here once the run ends.
              </p>
            )}
          </section>

          <section>
            <div className="k">Linked tasks</div>
            <div className="stack" style={{ marginTop: 10, gap: 8, fontSize: 13 }}>
              {tasks.map((t) => (
                <div key={t.id} style={{ display: "flex", gap: 12 }}>
                  <span className="mono muted">{t.id}</span>
                  <span>
                    {t.description}
                    {t.files.length > 0 && <span className="mono dim"> · {t.files.join(", ")}</span>}
                  </span>
                </div>
              ))}
              {tasks.length === 0 && <span className="dim">No tasks in tasks.md for this clause's user story.</span>}
            </div>
          </section>

          <div className="btns">
            {onJump && (firstFail ?? lastBuild)?.verifySeq !== undefined && (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  onJump((firstFail ?? lastBuild)!.verifySeq!);
                  close();
                }}
              >
                Jump to verify #{(firstFail ?? lastBuild)!.iteration}
              </button>
            )}
            {view.builds.some((b) => b.files) && (
              <Link to={`/runs/${meta.id}/code`} className="btn">
                See the code
              </Link>
            )}
          </div>
        </div>
      </aside>
    </>
  );
}

function HiddenTest({ runId, clauseId }: { runId: string; clauseId: string }) {
  const files = useLoad(`files:${runId}`, () => api.files(runId));
  const tests = files.data?.filter((s) => s.stage === "tests").at(-1);
  const path = tests ? testFileFor(tests.files, clauseId) : undefined;
  const src = useLoad(tests && path ? `file:${runId}/tests/${tests.iteration}/${path}` : null, () => api.file(runId, "tests", tests!.iteration, path!));

  if (files.error) return <ErrorCard error={files.error} />;
  if (!files.data) return <Loading what="the test" />;
  if (!tests || !path) return <p className="dim" style={{ fontSize: 13 }}>No test file was saved for this clause.</p>;
  return (
    <>
      <p className="muted" style={{ margin: "6px 0 10px", fontSize: 12 }}>
        <span className="mono">{path}</span>. The builder never saw this file. It's shown here because the run has ended.
      </p>
      {src.error ? <ErrorCard error={src.error} /> : src.data === undefined ? <Loading what="the test" /> : <pre className="code pre" style={{ margin: 0 }}>{src.data}</pre>}
    </>
  );
}
