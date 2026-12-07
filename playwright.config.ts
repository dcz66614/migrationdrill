// P041 MigrationDrill — Playwright E2E config (T012).
//
// Runs against the production build served by `vite preview` on port
// 4173 (test:e2e builds first). Trace is recorded for every test:
// it is required T012 evidence (evidence/tests/ via --output / the
// per-test trace.zip under test-results/).
import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  workers: 1,
  forbidOnly: true,
  retries: 0,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  reporter: [["list"], ["json", { outputFile: "evidence/tests/playwright-report.json" }]],
  outputDir: "evidence/tests/test-results",
  use: {
    baseURL: "http://localhost:4173",
    trace: "on",
    screenshot: "only-on-failure",
    video: "off",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } },
    },
  ],
  webServer: {
    command: "npm run preview",
    url: "http://localhost:4173",
    reuseExistingServer: true,
    timeout: 60_000,
  },
});
