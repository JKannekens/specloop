import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";

// Test against sibling packages' sources, so tests don't need a build first.
export default defineConfig({
  resolve: {
    alias: {
      "@specloop/core": fileURLToPath(new URL("../core/src/index.ts", import.meta.url)),
      "@specloop/sandbox": fileURLToPath(new URL("../sandbox/src/index.ts", import.meta.url)),
    },
  },
  // The fixtures are whole projects, with test files of their own.
  test: { testTimeout: 60_000, exclude: [...configDefaults.exclude, "test/fixtures/**"] },
});
