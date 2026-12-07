// P041 MigrationDrill — Vitest config (T002).
// Contract tests only in this task (tests/unit/contracts.test.ts).
// Single fork: the VM is memory-constrained; do not raise worker counts.
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/unit/**/*.test.ts"],
    pool: "forks",
    singleFork: true,
  },
});
