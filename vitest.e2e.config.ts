import { defineConfig } from "vitest/config";
import path from "path";

// End-to-end tests: run with `npm run test:e2e` (builds first). They start the
// production server, a local database and mock roaster sites (e2e/setup.ts).
export default defineConfig({
  test: {
    environment: "node",
    include: ["e2e/**/*.e2e.ts"],
    globalSetup: ["e2e/setup.ts"],
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 90_000,
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
    },
  },
});
