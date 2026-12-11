import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const src = (pkg: string) => fileURLToPath(new URL(`../../packages/${pkg}/src/index.ts`, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@specloop/core": src("core"),
      "@specloop/sandbox": src("sandbox"),
      "@specloop/agents": src("agents"),
    },
  },
  test: { testTimeout: 60_000 },
});
