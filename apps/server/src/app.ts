import Fastify, { type FastifyInstance } from "fastify";
import { z } from "zod";
import type { FeatureRepo } from "./features.js";
import { RunRequestError, type RunManager } from "./runner.js";
import { FINAL_STATES, type RunMeta, type RunStore, type StoredEvent } from "./store.js";

export interface AppDeps {
  store: RunStore;
  runs: RunManager;
  features: FeatureRepo;
  /** Browser origin allowed to call the API, e.g. the Vite dev server. */
  webOrigin?: string;
  heartbeatMs?: number;
  logger?: boolean;
}

const StartRun = z.object({
  feature: z.string().min(1).max(100),
  mode: z.enum(["demo", "claude"]).default("demo"),
});

const AfterQuery = z.object({ after: z.coerce.number().int().min(0).default(0) });

export function buildApp(deps: AppDeps): FastifyInstance {
  const { store, runs, features } = deps;
  const app = Fastify({ logger: deps.logger ?? false });
  const heartbeatMs = deps.heartbeatMs ?? 15_000;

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

  app.get("/features", async () =>
    features.ids().map((id) => {
      const f = features.get(id)!;
      return {
        id,
        title: f.spec.title,
        stories: f.spec.stories.length,
        clauses: f.spec.clauses.length,
        tasks: f.tasks?.tasks.length ?? 0,
        blocked: f.issues.some((i) => i.level === "error"),
      };
    }),
  );

  app.get<{ Params: { id: string } }>("/features/:id", async (req, reply) => {
    const f = features.get(req.params.id);
    if (!f) return reply.code(404).send({ error: "Feature not found" });
    const { dir: _dir, ...rest } = f;
    return rest;
  });

  app.post("/runs", async (req, reply) => {
    const body = StartRun.safeParse(req.body ?? {});
    if (!body.success) return reply.code(400).send({ error: "Invalid request", details: body.error.issues });
    try {
      const meta = await runs.start(body.data.feature, body.data.mode);
      return reply.code(202).header("Location", `/runs/${meta.id}`).send(meta);
    } catch (e) {
      if (e instanceof RunRequestError) return reply.code(400).send({ error: e.message });
      throw e;
    }
  });

  app.get("/runs", async () => store.list());

  app.get<{ Params: { id: string } }>("/runs/:id", async (req, reply) => {
    const m = store.get(req.params.id);
    return m ?? reply.code(404).send({ error: "Run not found" });
  });

  /**
   * Run events. With `Accept: text/event-stream` this is a Server-Sent Events stream:
   * past events first, then live ones, ending with an `end` event when the run finishes.
   * Reconnects resume from the `Last-Event-ID` header (or ?after=N). Without SSE, returns JSON.
   */
  app.get<{ Params: { id: string }; Querystring: { after?: string } }>("/runs/:id/events", async (req, reply) => {
    const meta = store.get(req.params.id);
    if (!meta) return reply.code(404).send({ error: "Run not found" });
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
        if (!replaying && FINAL_STATES.has(m.state)) end(m);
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
