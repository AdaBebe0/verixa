import { defineConfig, mergeConfig } from "vitest/config";

import baseConfig from "../../vitest.config.js";

export default mergeConfig(
  baseConfig,
  defineConfig({
    test: {
      name: "@verixa/compliance",
      coverage: {
        // Ports are erased TypeScript interfaces and the barrel file has no
        // executable statements. Everything else is the traversal contract
        // export and erasure will build on, so it stays in the gate.
        exclude: ["**/application/ports/**", "index.ts"],
        thresholds: {
          statements: 90,
          lines: 90,
          functions: 85,
          branches: 85,
        },
      },
    },
  }),
);
