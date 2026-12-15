import Fastify, { type FastifyInstance } from "fastify";
import { findConstitution } from "@specloop/core";
import { z } from "zod";
import type { FeatureRepo } from "./features.js";
import { ConflictError, RunRequestError } from "./errors.js";
import type { Project, ProjectRepo } from "./projects.js";
import { ApplyError, type RunManager } from "./runner.js";
import { FILE_STAGES, FINAL_STATES, type RunMeta, type RunStore, type StoredEvent } from "./store.js";

export interface AppDeps {
  store: RunStore;
  runs: RunManager;
  projects: ProjectRepo;
  /** Browser origin allowed to call the API, e.g. the Vite dev server. */
  webOrigin?: string;
  heartbeatMs?: number;
  logger?: boolean;
}

const StartRun = z.object({
  project: z.string().min(1).max(100),
  feature: z.string().min(1).max(100),
  mode: z.enum(["demo", "claude"]).default("demo"),
});

const Approve = z.object({ proposal: z.string().min(1).max(100) });
const AfterQuery = z.object({ after: z.coerce.number().int().min(0).default(0) });
const RunsQuery = z.object({ project: z.string().min(1).max(100).optional() });

const PROJECT_NOT_FOUND = { error: "Project not found" };
const RUN_NOT_FOUND = { error: "Run not found" };

const FileParams = z.object({
  id: z.string(),
  stage: z.enum(FILE_STAGES as ["tests", "src"]),
  iteration: z.coerce.number().int().positive(),
  "*": z.string().min(1).max(500),
});

function featureSummaries(features: FeatureRepo) {
  return features.ids().map((id) => {
    const f = features.get(id)!;
    return {
      id,
      title: f.spec.title,
      stories: f.spec.stories.length,
      clauses: f.spec.clauses.length,
      tasks: f.tasks?.tasks.length ?? 0,
      blocked: f.issues.some((i) => i.level === "error"),
    };
  });
}

export function buildApp(deps: AppDeps): FastifyInstance {
  const { store, runs, projects } = deps;
  const app = Fastify({ logger: deps.logger ?? false });
  const heartbeatMs = deps.heartbeatMs ?? 15_000;

  // A page on another site can send a POST without a body here, though it can't read the answer. Some
  // of those cost money or run code, so only the dashboard's origin may. Tools like curl send none.
  app.addHook("onRequest", async (req, reply) => {
    const { origin } = req.headers;
    if (req.method === "POST" && origin !== undefined && origin !== deps.webOrigin) return reply.code(403).send({ error: `Requests from ${origin} aren't allowed (SPECLOOP_WEB_ORIGIN)` });
  });

  if (deps.webOrigin) {
    const origin = deps.webOrigin;
    app.addHook("onRequest", async (req, reply) => {
      if (req.headers.origin !== origin) return;
      reply.header("Access-Control-Allow-Origin", origin);
      reply.header("Vary", "Origin");
      if (req.method === "OPTIONS") {
        reply.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
        reply.header("Access-Control-Allow-Headers", "Content-Type, Last-Event-ID");
        return reply.code(204).send();
      }
    });
  }

  app.get("/health", async () => ({ ok: true }));

  // A project's root is a path on the server, so it never goes out in a response.
  app.get("/projects", async () =>
    projects.list().map((p) => ({
      id: p.id,
      name: p.name,
      toolchain: p.settings.toolchain,
      features: p.features.ids().length,
      lastRun: store.list(p.id)[0] ?? null,
    })),
  );

  app.get<{ Params: { project: string } }>("/projects/:project", async (req, reply) => {
    const p = projects.get(req.params.project);
    if (!p) return reply.code(404).send(PROJECT_NOT_FOUND);
    const acceptanceDir = runs.toolchains.foundAcceptanceDir(p);
    return {
      id: p.id,
      name: p.name,
      specsDir: p.specsDir,
      settings: { ...p.settings, ...(acceptanceDir ? { acceptanceDir } : {}) },
      sources: { ...p.sources, ...(acceptanceDir ? { acceptanceDir: "toolchain" } : {}) },
      // The constitution both agents get, relative to the project's folder.
      constitution: findConstitution(p.root)?.path ?? null,
      features: p.features.ids().length,
    };
  });

  /**
   * The toolchain of a project: which one the next run uses and where it comes from, the last try of
   * it, and the last search for one.
   */
  app.get<{ Params: { project: string } }>("/projects/:project/toolchain", async (req, reply) => {
    const p = projects.get(req.params.project);
    if (!p) return reply.code(404).send(PROJECT_NOT_FOUND);
    return runs.toolchains.status(p);
  });

  /** A change to a project's toolchain: 202 with what it started, 400 or 409 with the reason it can't. */
  const toolchainAction = (action: string, act: (p: Project, body: unknown) => Promise<object>) =>
    app.post<{ Params: { project: string } }>(`/projects/:project/toolchain/${action}`, async (req, reply) => {
      const p = projects.get(req.params.project);
      if (!p) return reply.code(404).send(PROJECT_NOT_FOUND);
      try {
        return await reply.code(202).header("Location", `/projects/${p.id}/toolchain`).send(await act(p, req.body));
      } catch (e) {
        if (e instanceof RunRequestError) return reply.code(400).send({ error: e.message });
        if (e instanceof ConflictError) return reply.code(409).send({ error: e.message });
        throw e;
      }
    });

  /** Check a described or found toolchain: install, run the project's tests, run the samples. No model calls. */
  toolchainAction("try", (p) => runs.toolchains.try(p));

  /** Let Claude work out the toolchain. It reads the project, then waits for `approve`. */
  toolchainAction("find", (p) => runs.toolchains.find(p));

  /** Approve a proposal's image and install command, by the proposal's ID. They then run. */
  toolchainAction("approve", (p, body) => {
    const b = Approve.safeParse(body);
    if (!b.success) throw new RunRequestError("Name the proposal you approve, by its ID");
    return runs.toolchains.approve(p, b.data.proposal);
  });

  /** End the search, for example to turn a proposal down. */
  toolchainAction("stop", (p) => runs.toolchains.stop(p));

  app.get<{ Params: { project: string } }>("/projects/:project/features", async (req, reply) => {
    const p = projects.get(req.params.project);
    if (!p) return reply.code(404).send(PROJECT_NOT_FOUND);
    return featureSummaries(p.features);
  });

  app.get<{ Params: { project: string; id: string } }>("/projects/:project/features/:id", async (req, reply) => {
    const p = projects.get(req.params.project);
    if (!p) return reply.code(404).send(PROJECT_NOT_FOUND);
    const f = p.features.get(req.params.id);
    if (!f) return reply.code(404).send({ error: "Feature not found" });
    const { dir: _dir, ...rest } = f;
    return rest;
  });

  app.post("/runs", async (req, reply) => {
    const body = StartRun.safeParse(req.body ?? {});
    if (!body.success) return reply.code(400).send({ error: "Invalid request", details: body.error.issues });
    try {
      const meta = await runs.start(body.data.project, body.data.feature, body.data.mode);
      return reply.code(202).header("Location", `/runs/${meta.id}`).send(meta);
    } catch (e) {
      if (e instanceof RunRequestError) return reply.code(400).send({ error: e.message });
      throw e;
    }
  });

  /** Whether queued claude-code runs are waiting for the Claude plan's limit to reset. */
  app.get("/queue", async () => runs.queueStatus());

  /** Start the waiting claude-code runs now, without waiting for the reset. */
  app.post("/queue/resume", async () => runs.resume());

  app.get("/runs", async (req, reply) => {
    const q = RunsQuery.safeParse(req.query);
    if (!q.success) return reply.code(400).send({ error: "Invalid ?project" });
    return store.list(q.data.project);
  });

  app.get<{ Params: { id: string } }>("/runs/:id", async (req, reply) => {
    const m = store.get(req.params.id);
    return m ?? reply.code(404).send(RUN_NOT_FOUND);
  });

  /** Stop a queued or running run. 202 with the run as it is now; a running run ends shortly after. */
  app.post<{ Params: { id: string } }>("/runs/:id/stop", async (req, reply) => {
    const m = store.get(req.params.id);
    if (!m) return reply.code(404).send(RUN_NOT_FOUND);
    if (FINAL_STATES.has(m.state)) return reply.code(409).send({ error: `Run has already ended: ${m.state}` });
    await runs.stop(m.id);
    return reply.code(202).send(store.get(m.id));
  });

  /** The run's saved files: the tests after each test-agent attempt, the source after each build. */
  app.get<{ Params: { id: string } }>("/runs/:id/files", async (req, reply) => {
    const m = store.get(req.params.id);
    if (!m) return reply.code(404).send(RUN_NOT_FOUND);
    return store.snapshots(m.id);
  });

  app.get("/runs/:id/files/:stage/:iteration/*", async (req, reply) => {
    const p = FileParams.safeParse(req.params);
    const m = p.success ? store.get(p.data.id) : undefined;
    if (!p.success || !m) return reply.code(404).send({ error: "File not found" });
    const content = await store.snapshotFile(m.id, p.data.stage, p.data.iteration, p.data["*"]);
    if (content === undefined) return reply.code(404).send({ error: "File not found" });
    // Agent-written code: plain text, never something a browser might render.
    return reply.type("text/plain; charset=utf-8").header("X-Content-Type-Options", "nosniff").send(content);
  });

  /**
   * A run on existing code: its change against the base commit, as a patch for `git apply`.
   * With ?tests=1 it also adds the feature's acceptance tests to the project.
   */
  app.get<{ Params: { id: string }; Querystring: { tests?: string } }>("/runs/:id/patch", async (req, reply) => {
    const m = store.get(req.params.id);
    if (!m) return reply.code(404).send(RUN_NOT_FOUND);
    const patch = await store.patch(m.id, req.query.tests === "1");
    if (patch === undefined) return reply.code(404).send({ error: "This run has no patch" });
    const name = `${m.feature}-${m.id.slice(0, 8)}${req.query.tests === "1" ? "-with-tests" : ""}.patch`;
    return reply
      .type("text/x-diff; charset=utf-8")
      .header("X-Content-Type-Options", "nosniff")
      .header("Content-Disposition", `attachment; filename="${name}"`)
      .send(patch);
  });

  /**
   * A passed run on existing code: commit its change and the feature's acceptance tests to a new
   * branch of the project's repository, at the run's base commit. 201 with the run, whose
   * `applied` names the branch; 409 when it can't be applied, with the reason.
   */
  app.post<{ Params: { id: string } }>("/runs/:id/apply", async (req, reply) => {
    const m = store.get(req.params.id);
    if (!m) return reply.code(404).send(RUN_NOT_FOUND);
    try {
      return reply.code(201).send(await runs.apply(m.id));
    } catch (e) {
      if (e instanceof ApplyError) return reply.code(409).send({ error: e.message });
      throw e;
    }
  });

  /**
   * Run events. With `Accept: text/event-stream` this is a Server-Sent Events stream:
   * past events first, then live ones, ending with an `end` event when the run finishes.
   * Reconnects resume from the `Last-Event-ID` header (or ?after=N). Without SSE, returns JSON.
   */
  app.get<{ Params: { id: string }; Querystring: { after?: string } }>("/runs/:id/events", async (req, reply) => {
    const meta = store.get(req.params.id);
    if (!meta) return reply.code(404).send(RUN_NOT_FOUND);
    const q = AfterQuery.safeParse(req.query);
    if (!q.success) return reply.code(400).send({ error: "Invalid ?after" });
    const lastId = Number(req.headers["last-event-id"]);
    const after = Number.isInteger(lastId) && lastId > 0 ? lastId : q.data.after;

    if (!String(req.headers.accept ?? "").includes("text/event-stream")) {
      return store.events(meta.id, after);
    }

    reply.hijack();
    const res = reply.raw;
    const cors = deps.webOrigin && req.headers.origin === deps.webOrigin ? { "Access-Control-Allow-Origin": deps.webOrigin } : {};
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
      ...cors,
    });

    let lastSent = after;
    let closed = false;
    const send = (e: StoredEvent) => {
      if (closed || e.seq <= lastSent) return;
      lastSent = e.seq;
      res.write(`id: ${e.seq}\nevent: run-event\ndata: ${JSON.stringify(e)}\n\n`);
    };
    const end = (m: RunMeta) => {
      if (closed) return;
      res.write(`event: end\ndata: ${JSON.stringify(m)}\n\n`);
      cleanup();
      res.end();
    };

    // Subscribe before reading history so nothing slips through the gap; send() skips duplicates.
    const live: StoredEvent[] = [];
    let replaying = true;
    const unsubscribe = store.subscribe(
      meta.id,
      (e) => (replaying ? live.push(e) : send(e)),
      (m) => {
        if (replaying || closed) return;
        if (FINAL_STATES.has(m.state)) end(m);
        // A queued run that starts or stops waiting for the plan's limit, for example.
        else res.write(`event: meta\ndata: ${JSON.stringify(m)}\n\n`);
      },
    );
    const heartbeat = setInterval(() => !closed && res.write(": keep-alive\n\n"), heartbeatMs);
    const cleanup = () => {
      closed = true;
      clearInterval(heartbeat);
      unsubscribe();
    };
    req.raw.on("close", cleanup);

    for (const e of await store.events(meta.id, after)) send(e);
    replaying = false;
    live.forEach(send);
    const current = store.get(meta.id)!;
    if (FINAL_STATES.has(current.state)) end(current);
  });

  return app;
}
