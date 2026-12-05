import { defineConfig } from "vitest/config"
import * as path from "path"

// Offline config for environments without registry access. Points the
// service's package-style imports at hand-written stubs and aliases the
// workspace packages to their source. CI continues to use the standard
// Vite/Vitest setup driven by `vite.config.ts`.
const root = path.resolve(__dirname, "../..")
const stubs = path.join(root, ".test-stubs")

export default defineConfig({
  test: {
    environment: "jsdom",
    include: ["src/**/__tests__/**/*.spec.ts"],
  },
  resolve: {
    alias: [
      {
        find: /^fp-ts\/(.*)$/,
        replacement: path.join(stubs, "node_modules/fp-ts/$1.ts"),
      },
      {
        find: /^@tauri-apps\/api\/(.*)$/,
        replacement: path.join(
          stubs,
          "node_modules/@tauri-apps/api/$1/index.ts"
        ),
      },
      {
        find: /^@hoppscotch\/kernel$/,
        replacement: path.join(
          stubs,
          "node_modules/@hoppscotch/kernel/index.ts"
        ),
      },
      {
        find: /^@hoppscotch\/plugin-appload$/,
        replacement: path.join(
          stubs,
          "node_modules/@hoppscotch/plugin-appload/index.ts"
        ),
      },
      {
        find: /^@hoppscotch\/common\/composables\/(.*)$/,
        replacement: path.join(
          stubs,
          "node_modules/@hoppscotch/common/composables/$1.ts"
        ),
      },
      {
        find: /^@hoppscotch\/common\/modules\/dioc$/,
        replacement: path.join(
          stubs,
          "node_modules/@hoppscotch/common/modules/dioc.ts"
        ),
      },
      {
        find: /^@hoppscotch\/common$/,
        replacement: path.join(root, "packages/hoppscotch-common/src/index.ts"),
      },
      {
        find: /^@hoppscotch\/common\/(.*)$/,
        replacement: path.join(root, "packages/hoppscotch-common/src/$1.ts"),
      },
      {
        find: /^dioc$/,
        replacement: path.join(stubs, "node_modules/dioc/index.ts"),
      },
      {
        find: /^dioc\/vue$/,
        replacement: path.join(stubs, "node_modules/dioc/vue.ts"),
      },
      {
        find: "@app/kernel/store",
        replacement: path.join(stubs, "src/kernel/store.ts"),
      },
    ],
  },
})
