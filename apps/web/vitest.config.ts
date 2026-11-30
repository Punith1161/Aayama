import path from "node:path";
import { defineConfig } from "vitest/config";

// Unit tests for pure functions (no DOM). Playwright E2E specs live in ./e2e and are excluded here.
export default defineConfig({
  resolve: {
    alias: [
      { find: "@aayama/sdk", replacement: path.resolve(__dirname, "src/sdk/index.ts") },
      { find: "@aayama/ui", replacement: path.resolve(__dirname, "../../packages/ui/src/index.ts") },
      { find: /^@modules\/(.*)$/, replacement: path.resolve(__dirname, "../../modules/$1") },
      { find: /^@\/(.*)$/, replacement: path.resolve(__dirname, "src/$1") },
    ],
  },
  esbuild: { jsx: "automatic" },
  test: {
    environment: "node",
    include: ["src/**/*.test.{ts,tsx}", "../../modules/*/frontend/**/*.test.{ts,tsx}"],
    exclude: ["e2e/**", "node_modules/**"],
  },
});
