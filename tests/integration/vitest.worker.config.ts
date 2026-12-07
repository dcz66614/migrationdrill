// P041-T003 — Vitest config for the Worker adapter test only.
//
// The root vitest.config.ts includes tests/unit only (T002 contract
// tests). The Worker adapter test lives in tests/integration per the T003
// task card, so test:worker runs it with this config instead of editing
// the root config (which is outside T003 file ownership).
// Single fork: the VM is memory-constrained; do not raise worker counts.
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/integration/worker.test.ts"],
    pool: "forks",
    singleFork: true,
  },
});
