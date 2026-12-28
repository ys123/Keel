import { defineConfig } from "vitest/config";
import path from "path";

const root = import.meta.dirname;

export default defineConfig({
  // tsconfig keeps JSX for Next ("preserve"); tests that render a component compile it here
  oxc: { jsx: { runtime: "automatic" } },
  test: {
    globals: true,
    environment: "node",
    // download mongod once, before workers race for it
    globalSetup: ["__tests__/helpers/mongod-binary.setup.ts"],
    coverage: {
      provider: "v8",
      reportOnFailure: true,
      thresholds: { lines: 62, branches: 54, functions: 56, statements: 60 },
      reporter: ["text-summary", "text", "json-summary"],
      include: ["{lib,app,components,database,scripts}/**/*.{ts,tsx,mjs,js}"],
      exclude: ["**/*.d.ts", "**/*.json"],
    },
  },
  resolve: {
    alias: {
      "@": root,
      // server-only throws when imported outside a React Server Components build; tests import those modules directly
      "server-only": path.resolve(root, "__tests__/stubs/server-only.ts"),
    },
  },
});
