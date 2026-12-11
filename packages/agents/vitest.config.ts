import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Test against sibling packages' sources, so tests don't need a build first.
export default defineConfig({
  resolve: {
    alias: {
      "@specloop/core": fileURLToPath(new URL("../core/src/index.ts", import.meta.url)),
      "@specloop/sandbox": fileURLToPath(new URL("../sandbox/src/index.ts", import.meta.url)),
    },
  },
  test: { testTimeout: 60_000 },
});
