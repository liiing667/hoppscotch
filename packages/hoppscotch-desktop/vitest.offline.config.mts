import { defineConfig } from "vitest/config"
import * as path from "path"

// Offline test config used in environments where the pnpm-lockfile
// dependencies cannot be installed (no registry access). It reuses the same
// `~` and `@hoppscotch/common` aliases as `vitest.config.mts` and adds a
// stub module path for the handful of packages the persistence unit tests
// transitively import but that are unavailable offline. Production test
// runs keep using the standard `vitest.config.mts`.
const stubs = path.resolve(__dirname, "../../.test-stubs/node_modules")

export default defineConfig({
  test: {
    environment: "jsdom",
    include: ["src/**/__tests__/**/*.spec.ts"],
    // This pre-existing suite drives the full Vue/Tauri composable graph and
    // cannot resolve without the lockfile-installed dependencies. It keeps
    // running under the standard `vitest.config.mts` in CI; the offline
    // config only covers the dependency-free persistence unit suite.
    exclude: ["src/composables/__tests__/**"],
  },
  resolve: {
    alias: [
      {
        find: /^fp-ts\/(.*)$/,
        replacement: path.join(stubs, "fp-ts/$1.ts"),
      },
      {
        find: /^@tauri-apps\/api\/(.*)$/,
        replacement: path.join(stubs, "@tauri-apps/api/$1/index.ts"),
      },
      {
        find: /^@hoppscotch\/kernel$/,
        replacement: path.join(stubs, "@hoppscotch/kernel/index.ts"),
      },
      {
        find: "~",
        replacement: path.resolve(__dirname, "src"),
      },
      {
        find: "@hoppscotch/common",
        replacement: path.resolve(__dirname, "../hoppscotch-common/src"),
      },
    ],
  },
})
