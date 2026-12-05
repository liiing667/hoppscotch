import { defineConfig } from "vitest/config"
import * as path from "path"

// Offline test config for environments without registry access. Mirrors the
// aliases in `vitest.config.mts` but drops the Vue plugin and icon loader,
// which are irrelevant to framework-agnostic platform unit tests. The
// standard `vitest.config.mts` remains the config used by CI.
export default defineConfig({
  test: {
    environment: "jsdom",
    include: ["src/platform/__tests__/**/*.spec.ts"],
  },
  resolve: {
    alias: {
      "~": path.resolve(__dirname, "src"),
    },
  },
})
