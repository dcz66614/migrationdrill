// P041-T006 — Vitest config for the SQL Runner tests only.
//
// The root vitest.config.ts includes tests/unit only (T002 contract
// tests). The runner tests live in tests/integration per the T006 task
// card, so test:sql-runner / test:partial-failure run them with this
// config instead of editing the root config (outside T006 file
// ownership). Single fork: the VM is memory-constrained; do not raise
// worker counts.
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: [
      "tests/integration/sql-runner.test.ts",
      "tests/integration/partial-failure.test.ts",
    ],
    pool: "forks",
    singleFork: true,
  },
});
