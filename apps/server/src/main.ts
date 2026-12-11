import { join, resolve } from "node:path";
import { buildApp } from "./app.js";
import { FeatureRepo } from "./features.js";
import { RunManager } from "./runner.js";
import { RunStore } from "./store.js";

const env = process.env;
const repoRoot = resolve(import.meta.dirname, "../../..");

const store = await RunStore.open(env.SPECLOOP_RUNS_DIR ?? join(repoRoot, ".specloop", "runs"));
const features = new FeatureRepo(env.SPECLOOP_FEATURES_DIR ?? join(repoRoot, "examples"));
const runs = new RunManager(store, features, {
  localDepsDir: join(repoRoot, "packages", "sandbox"),
  sandbox: env.SPECLOOP_SANDBOX === "local" ? "local" : "docker",
  demoDelayMs: Number(env.SPECLOOP_DEMO_DELAY_MS ?? 800),
  maxIterations: Number(env.SPECLOOP_MAX_ITERATIONS ?? 4),
  maxTokens: Number(env.SPECLOOP_MAX_TOKENS ?? 3_000_000),
});

const app = buildApp({
  store,
  runs,
  features,
  webOrigin: env.SPECLOOP_WEB_ORIGIN ?? "http://localhost:5173",
  logger: true,
});

const port = Number(env.PORT ?? 4317);
// Localhost only by default: this server starts agents that spend API credit and run code.
const host = env.HOST ?? "127.0.0.1";
await app.listen({ port, host });

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    app.log.info(`${sig}: shutting down`);
    void app.close().then(() => process.exit(0));
  });
}
