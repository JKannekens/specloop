import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { BACKENDS, type Backend } from "@specloop/agents";
import { buildApp } from "./app.js";
import { loadProjects, PACKAGE_DEFAULTS, ProjectRepo } from "./projects.js";
import { RunManager } from "./runner.js";
import { RunStore } from "./store.js";

const env = process.env;
const repoRoot = resolve(import.meta.dirname, "../../..");

/** A positive whole number from the environment, or undefined when the variable isn't set. */
function countFromEnv(name: string): number | undefined {
  const raw = env[name];
  if (raw === undefined || raw === "") return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) throw new Error(`${name} must be a positive whole number, got "${raw}"`);
  return n;
}

/** SPECLOOP_BACKEND, checked: the agent loop for projects that don't choose one. */
function backendFromEnv(): Backend | undefined {
  const raw = env.SPECLOOP_BACKEND;
  if (raw === undefined || raw === "") return undefined;
  if (!(BACKENDS as readonly string[]).includes(raw)) throw new Error(`SPECLOOP_BACKEND must be one of ${BACKENDS.join(", ")}, got "${raw}"`);
  return raw as Backend;
}

const maxIterations = countFromEnv("SPECLOOP_MAX_ITERATIONS");
const backend = backendFromEnv();
const tokenBudget = countFromEnv("SPECLOOP_MAX_TOKENS");
const projectsFile = resolve(env.SPECLOOP_PROJECTS ?? join(repoRoot, ".specloop", "projects.json"));
const projects = new ProjectRepo(
  loadProjects({
    file: projectsFile,
    fallbackFeaturesDir: resolve(env.SPECLOOP_FEATURES_DIR ?? join(repoRoot, "examples")),
    baseDir: repoRoot,
    // Settings a project leaves out: the server's env vars, then the package defaults.
    defaults: PACKAGE_DEFAULTS,
    fromEnv: {
      ...(maxIterations ? { maxIterations } : {}),
      ...(tokenBudget ? { tokenBudget } : {}),
      ...(backend ? { backend } : {}),
    },
  }),
);
const port = Number(env.PORT ?? 4317);
// Localhost only by default: this server starts agents that spend API credit and run code.
const host = env.HOST ?? "127.0.0.1";

const store = await RunStore.open(env.SPECLOOP_RUNS_DIR ?? join(repoRoot, ".specloop", "runs"));
const runs = new RunManager(store, projects, {
  localDepsDir: join(repoRoot, "packages", "sandbox"),
  sandbox: env.SPECLOOP_SANDBOX === "local" ? "local" : "docker",
  demoDelayMs: Number(env.SPECLOOP_DEMO_DELAY_MS ?? 800),
  claude: { bin: env.SPECLOOP_CLAUDE_BIN || "claude" },
  // Runs on existing code: each project's installed dependencies, one entry per lockfile.
  depsCacheDir: env.SPECLOOP_DEPS_DIR ?? join(repoRoot, ".specloop", "deps"),
  // Toolchains Claude found, with what you approved for each project.
  toolchainsDir: env.SPECLOOP_TOOLCHAINS_DIR ?? join(repoRoot, ".specloop", "toolchains"),
  loopbackOnly: ["127.0.0.1", "::1", "localhost"].includes(host),
});

const app = buildApp({
  store,
  runs,
  projects,
  webOrigin: env.SPECLOOP_WEB_ORIGIN ?? "http://localhost:5173",
  logger: true,
});

app.log.info(`Projects: ${projects.list().map((p) => p.id).join(", ")}`);
if (env.SPECLOOP_FEATURES_DIR && existsSync(projectsFile)) {
  app.log.warn(`SPECLOOP_FEATURES_DIR is ignored: projects come from ${projectsFile}`);
}

await app.listen({ port, host });

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    app.log.info(`${sig}: shutting down`);
    void app.close().then(() => process.exit(0));
  });
}
