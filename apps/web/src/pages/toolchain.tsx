import { useState, type ReactNode } from "react";
import { api, type ProjectToolchain, type ToolchainCheck, type ToolchainSearch, type ToolchainSearchEvent, type ToolchainSource } from "../api.js";
import { ago, modelName, num, plural, shortId, tokenSum } from "../format.js";
import { useLoad } from "../hooks.js";

/** What the buttons do. Each one starts something on the server and returns at once. */
export interface ToolchainActions {
  try: () => void;
  find: () => void;
  approve: (proposal: string) => void;
  stop: () => void;
}

const isTrying = (t: ProjectToolchain) => t.try?.state === "queued" || t.try?.state === "running";
const isWorking = (s: ToolchainSearch | null) => s?.state === "queued" || s?.state === "reading" || s?.state === "trying";

/** A project's toolchain: the one it has, with Try, or Claude finding one. Nothing for built-in ones. */
export function ToolchainPanel({ id }: { id: string }) {
  const [polling, setPolling] = useState(false);
  const [error, setError] = useState<Error>();
  const loaded = useLoad(`toolchain:${id}`, () => api.toolchain(id).then((t) => (setPolling(isTrying(t) || isWorking(t.search)), t)), polling ? { pollMs: 1500 } : {});
  const act = (request: Promise<unknown>) => {
    setError(undefined);
    request.then(() => loaded.reload(), (e: Error) => (setError(e), loaded.reload()));
  };
  const actions: ToolchainActions = {
    try: () => act(api.tryToolchain(id)),
    find: () => act(api.findToolchain(id)),
    approve: (proposal) => act(api.approveToolchain(id, proposal)),
    stop: () => act(api.stopToolchain(id)),
  };
  const t = loaded.data;
  if (!t) return null;
  return <ToolchainView t={t} actions={actions} error={error ?? loaded.error} />;
}

export function ToolchainView({ t, actions, error }: { t: ProjectToolchain; actions: ToolchainActions; error?: Error | undefined }) {
  const problem = error && <p className="error-text" role="alert" style={{ margin: 0 }}>{error.message}</p>;
  // A finished search is only of interest while there's no newer toolchain from it.
  const search = t.search && (t.source === "none" || t.source === "found") && t.search.state !== "found" ? t.search : null;
  if (!t.description && t.source !== "none") return null;
  return (
    <>
      {t.description && <Current t={t} actions={actions} problem={search ? undefined : problem} searching={search !== null && (isWorking(search) || search.state === "approval")} />}
      {(search || t.source === "none") && <Find t={t} search={search} actions={actions} problem={problem} />}
    </>
  );
}

function Panel({ title, button, children }: { title: string; button?: ReactNode; children: ReactNode }) {
  return (
    <section className="panel pad-lg" aria-label={title}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap", marginBottom: 12 }}>
        <h2 className="panel-title">{title}</h2>
        {button}
      </div>
      <div className="stack" style={{ fontSize: 13 }}>{children}</div>
    </section>
  );
}

function Command({ label, text }: { label: string; text: string }) {
  return (
    <div>
      <div className="dim" style={{ fontSize: 12, marginBottom: 4 }}>{label}</div>
      <div className="cmd">{text}</div>
    </div>
  );
}

function Checks({ checks }: { checks: ToolchainCheck[] }) {
  return checks.map((c) => (
    <div key={c.id} style={{ display: "flex", gap: 10 }}>
      <span aria-hidden="true" style={{ color: c.ok ? "var(--green)" : "var(--orange)" }}>{c.ok ? "✓" : "✗"}</span>
      <div style={{ minWidth: 0, flex: 1 }}>
        <div>{c.title}{!c.ok && <span className="error-text"> · failed</span>}</div>
        <div className={c.ok ? "dim" : "cmd"} style={{ fontSize: 12, whiteSpace: "pre-wrap", ...(c.ok ? {} : { marginTop: 4 }) }}>{c.detail}</div>
      </div>
    </div>
  ));
}

/** The files Claude went by. Reading them shows whether the install is what the project does itself. */
function BasedOn({ source }: { source: ToolchainSource }) {
  return (
    <div>
      <div className="dim" style={{ fontSize: 12, marginBottom: 4 }}>Based on</div>
      {source.basedOn.map((b, i) => (
        <div key={i}>
          <span className="mono">{b.file}</span>: {b.shows}
          {b.file === source.pinnedBy && <span className="dim"> (pins the versions)</span>}
        </div>
      ))}
    </div>
  );
}

/** The toolchain the project has: described in its settings, or found by Claude. */
function Current({ t, actions, problem, searching }: { t: ProjectToolchain; actions: ToolchainActions; problem: ReactNode; searching: boolean }) {
  const d = t.description!;
  const last = t.try;
  const trying = isTrying(t);
  const failed = last?.checks.filter((c) => !c.ok).length ?? 0;
  const title = `Toolchain · ${d.name}`;
  const buttons = (
    <div className="btns">
      <button type="button" className="btn" onClick={actions.try} disabled={trying}>
        {trying ? "Trying…" : last ? "Try again" : "Try"}
      </button>
      {t.found && !t.cannotFind && !searching && (
        <button type="button" className="btn" onClick={actions.find}>
          Find again
        </button>
      )}
    </div>
  );
  return (
    <Panel title={title} button={buttons}>
      {t.found && (
        <div className="dim">
          Found by {modelName(t.found.model)} at <span className="mono">{shortId(t.found.commit)}</span>, {ago(t.found.savedAt)}. Every run uses it, without
          looking again. If the project changes how it installs or tests, find it again.
        </div>
      )}
      <div className="kv"><span>Docker image</span><span className="mono" title={t.found?.image}>{d.image}</span></div>
      <div className="kv"><span>Test files</span><span className="mono">{d.testFiles.join(", ")}</span></div>
      {d.install && <Command label="Install, with network access" text={d.install.command} />}
      <Command label="The project's tests, without network access" text={d.suite.run} />
      <Command label="A feature's acceptance tests, without network access" text={d.acceptance.run} />
      {t.found && <BasedOn source={t.found} />}
      {problem}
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
              {shortId(last.commit)} · {ago(last.endedAt ?? last.createdAt)}
            </span>
          </div>
        )}
        {last && <Checks checks={last.checks} />}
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
    </Panel>
  );
}

const SEARCH_CHIP: Record<ToolchainSearch["state"], [label: string, color: string]> = {
  queued: ["Waiting for the current run", "blue"],
  reading: ["Claude is reading the project", "blue"],
  approval: ["Waiting for your approval", "yellow"],
  trying: ["Checking the proposal", "blue"],
  found: ["Found", "green"],
  failed: ["Not found", "orange"],
  stopped: ["Stopped", ""],
  interrupted: ["Interrupted", ""],
};

/** Claude finding a toolchain: the start, its progress, your approval and how it ended. */
function Find({ t, search, actions, problem }: { t: ProjectToolchain; search: ToolchainSearch | null; actions: ToolchainActions; problem: ReactNode }) {
  const working = search !== null && isWorking(search);
  const approval = search?.state === "approval";
  const ended = search && !working && !approval;
  // With a toolchain already there, "Find again" is in its own panel.
  const start = t.source === "none" && !working && !approval && !t.cannotFind && (
    <button type="button" className="btn primary" onClick={actions.find}>
      {search ? "Search again" : "Find the toolchain"}
    </button>
  );
  const stop = working && (
    <button type="button" className="btn" onClick={actions.stop}>
      Stop
    </button>
  );
  return (
    <Panel title={t.source === "none" ? "Toolchain" : "Finding the toolchain again"} button={start || stop}>
      {!search && (
        <>
          <p style={{ margin: 0 }}>
            specloop doesn't know yet how to install this project and run its tests, so it can't build features here. Claude can work it out from the
            project's files. You approve the install before it runs. After that, specloop checks the result with sample tests.
          </p>
          {t.cannotFind ? (
            <p className="error-text" style={{ margin: 0 }}>{t.cannotFind}</p>
          ) : (
            <p className="dim" style={{ margin: 0 }}>
              This uses Claude like a run does, on the project's model and backend, up to {num(t.tokenLimit)} tokens. It's needed once per project.
            </p>
          )}
        </>
      )}
      {search && (
        <div aria-live="polite" style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <span className={`chip ${SEARCH_CHIP[search.state][1]}`}>{SEARCH_CHIP[search.state][0]}</span>
          <span className="dim mono" style={{ fontSize: 12 }}>
            {shortId(search.commit)} · {modelName(search.model)} · {num(tokenSum(search.tokens))} tokens · {ago(search.endedAt ?? search.createdAt)}
          </span>
        </div>
      )}
      {problem}
      {search && approval && <Approve search={search} actions={actions} />}
      {working && <Progress search={search} />}
      {ended && (
        <>
          {search.error && <p className="error-text" style={{ margin: 0, whiteSpace: "pre-wrap" }}>{search.error}</p>}
          {search.state === "interrupted" && <p style={{ margin: 0 }}>The server stopped while Claude was reading the project.</p>}
          <Checks checks={search.checks} />
          {search.state === "failed" && search.proposal && <ByHand search={search} />}
        </>
      )}
    </Panel>
  );
}

function Approve({ search, actions }: { search: ToolchainSearch; actions: ToolchainActions }) {
  const { proposal } = search;
  if (!proposal) return null;
  const { description: d } = proposal;
  const before = search.log.findLast((e) => e.type === "approved");
  const tried = search.log.findLast((e) => e.type === "tried");
  const changed = before?.type === "approved" && (before.image !== d.image || before.install !== (d.install?.command ?? null));
  return (
    <>
      {search.notice && <p className="error-text" style={{ margin: 0 }}>{search.notice} Approve to try it again.</p>}
      {changed && (
        <div>
          Claude changed what you approved before{tried?.type === "tried" && tried.failed.length ? `, because this check failed: ${tried.failed[0]}` : ""}.
          {tried?.type === "tried" && tried.why && <div className="cmd" style={{ marginTop: 4, whiteSpace: "pre-wrap" }}>{tried.why}</div>}
        </div>
      )}
      <p style={{ margin: 0 }}>
        {!search.notice && "Nothing of this has run yet. "}
        {d.install ? "The install is the only step with network access. It runs" : "Nothing in this runs with network access. The tests run"} in a container that has the
        project's files at <span className="mono">{shortId(search.commit)}</span> and nothing else from your machine.
      </p>
      <div className="kv">
        <span>Docker image</span>
        <span>
          {proposal.officialImage ? <span className="dim">official · </span> : <span className="error-text">not one of Docker's official images · </span>}
          <span className="mono">{d.image}</span>
        </span>
      </div>
      {d.install ? <Command label="Install, with network access" text={d.install.command} /> : <p style={{ margin: 0 }}>There's nothing to install: the image has everything.</p>}
      {proposal.pinnedBy && <div className="kv"><span>Versions pinned by</span><span className="mono">{proposal.pinnedBy}</span></div>}
      <BasedOn source={proposal} />
      <details>
        <summary>What runs without network access</summary>
        <div className="stack" style={{ marginTop: 10 }}>
          <Command label="The project's tests" text={d.suite.run} />
          <Command label="A feature's acceptance tests" text={d.acceptance.run} />
          <div className="kv"><span>Test files the builder can't change</span><span className="mono">{d.testFiles.join(", ")}</span></div>
          {Boolean(d.protect?.length) && <div className="kv"><span>Other files it can't change</span><span className="mono">{d.protect!.join(", ")}</span></div>}
          <p className="dim" style={{ margin: 0 }}>
            Manifests, lockfiles and test config with well-known names are always protected. If this project has others that decide whether a test passes, add
            them to <span className="mono">protect</span> in its settings.
          </p>
        </div>
      </details>
      <div className="btns">
        <button type="button" className="btn primary" onClick={() => actions.approve(proposal.id)}>
          Approve and check
        </button>
        <button type="button" className="btn" onClick={actions.stop}>
          Don't use it
        </button>
      </div>
    </>
  );
}

const VERB: Record<string, string> = { read_file: "read", list_files: "listed", search: "searched for", propose_toolchain: "wrote a proposal", cannot_propose: "gave up" };

function eventText(e: ToolchainSearchEvent): string {
  switch (e.type) {
    case "reading":
      return e.round === 1 ? "Claude started reading the project" : "Claude is repairing the proposal";
    case "tool":
      return `${VERB[e.name] ?? e.name} ${e.target || (e.name === "list_files" ? "the project" : "")}`.trim() + (e.ok ? "" : " · refused");
    case "proposed":
      return `proposal ${e.round} on ${e.image}`;
    case "approved":
      return "you approved the install";
    case "tried":
      return e.failed.length ? `checked: ${plural(e.failed.length, "check")} failed` : "checked: every check passed";
  }
}

const LAST_EVENTS = 8;

function Progress({ search }: { search: ToolchainSearch }) {
  if (search.state === "trying") return <Checks checks={search.checks} />;
  return (
    <div className="mono dim" style={{ fontSize: 12 }}>
      {search.log.slice(-LAST_EVENTS).map((e, i) => (
        <div key={`${e.at}-${i}`}>{eventText(e)}</div>
      ))}
    </div>
  );
}

/** The last proposal of a search that failed, to finish in the projects file. */
function ByHand({ search }: { search: ToolchainSearch }) {
  return (
    <details>
      <summary>The last proposal, as settings</summary>
      <p className="dim">
        Put this in the project's <span className="mono">settings</span> in <span className="mono">.specloop/projects.json</span>, correct it, restart the server
        and press Try. <span className="mono">docs/toolchains.md</span> explains every field.
      </p>
      <div className="code" style={{ maxHeight: 320, overflow: "auto" }}>{`"toolchain": ${JSON.stringify(search.proposal!.description, null, 2)}`}</div>
    </details>
  );
}
