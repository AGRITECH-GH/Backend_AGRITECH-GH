import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globalSetup: "./tests/setup/globalSetup.js",
    setupFiles: ["./tests/setup/testSetup.js"],
    pool: "forks",
    // Files share one database and cleanDb() between tests — run them one at a time
    fileParallelism: false,
    forks: { singleFork: true },
  },
});
