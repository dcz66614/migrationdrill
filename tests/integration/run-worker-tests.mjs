// P041-T003 test:worker — Playwright browser runner.
//
// 1. Serves the project with `vite dev` on 127.0.0.1:5199 (dev server is
//    used because the harness page tests/integration/worker-harness.html
//    is test infrastructure, not part of the shipped app bundle; the
//    adapter Worker code it loads is the real src/worker code, served
//    through the same Vite transform the product build uses).
// 2. Opens the harness page in real headless Chromium and waits for the
//    in-page suite (window.__WORKER_TEST_DONE__).
// 3. Verifies Worker termination runner-side via page.workers() at the
//    cancel milestones (the harness cannot observe its own Workers dying
//    from inside the page).
// 4. Records every network request (must be same-origin only), console
//    errors and page errors; writes tests/integration/worker-test.log and
//    exits 0 only if every harness check passed, the expected Workers are
//    gone at each milestone, and no external request or page error was
//    observed.
//
// The vitest half of test:worker (real WASM init in Node) runs before
// this script; see package.json.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const workdir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const logsDir = path.join(workdir, "tests", "integration");
const testLogPath = path.join(logsDir, "worker-test.log");
const harnessUrl = "http://127.0.0.1:5199/tests/integration/worker-harness.html";
const PORT = 5199;

fs.mkdirSync(logsDir, { recursive: true });

const lines = [];
function log(line = "") {
  lines.push(line);
  console.log(line);
}

async function waitForServer(url, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`dev server did not answer ${url} within ${timeoutMs}ms`);
}

/** Count adapter Workers currently alive in the page. */
async function countAdapterWorkers(page) {
  const workers = page.workers();
  return workers.filter((w) => w.url().includes("sqlite.worker")).length;
}

async function waitForAdapterWorkerCount(page, expected, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  let last = -1;
  while (Date.now() < deadline) {
    last = await countAdapterWorkers(page);
    if (last === expected) return last;
    await new Promise((r) => setTimeout(r, 200));
  }
  return last;
}

const startedAt = new Date().toISOString();
log(`P041-T003 test:worker (browser half) — started ${startedAt} UTC`);
log(`workdir: ${workdir}`);

let devServer = null;
let exitCode = 1;
try {
  // Step 1: vite dev server.
  log(`--- step 1: vite dev on 127.0.0.1:${PORT} ---`);
  // Dev-server output goes to the OS temp dir, not the repo: it is a
  // runner byproduct, not test evidence, and must not land in the commit.
  const devLog = fs.createWriteStream(
    path.join(os.tmpdir(), "p041-t003-vite-dev.log"),
  );
  devServer = spawn(
    "npx",
    ["vite", "--port", String(PORT), "--strictPort", "--host", "127.0.0.1"],
    { cwd: workdir, stdio: ["ignore", "pipe", "pipe"] },
  );
  devServer.stdout.pipe(devLog);
  devServer.stderr.pipe(devLog);
  await waitForServer(harnessUrl);
  log(`dev server up: ${harnessUrl}`);

  // Step 2: real headless Chromium.
  log("--- step 2: headless Chromium (Playwright) ---");
  const browser = await chromium.launch({
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  const requests = [];
  const consoleErrors = [];
  const pageErrors = [];
  let workerCountAfterCancel = -1;
  let workerCountAfterCancelBeforeRun = -1;
  let workerCountAfterIdleCancel = -1;
  let workerCountAtEnd = -1;
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    page.on("request", (req) => requests.push(req.url()));
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => pageErrors.push(String(err)));
    await page.goto(harnessUrl, { waitUntil: "domcontentloaded" });
    log("harness page loaded; waiting for phase cancel-done ...");
    await page.waitForFunction(
      "window.__WORKER_TEST_PHASE__ === 'cancel-done'",
      undefined,
      { timeout: 120000 },
    );
    workerCountAfterCancel = await waitForAdapterWorkerCount(page, 1);
    log(
      `after RUN+CANCEL: adapter Workers alive = ${workerCountAfterCancel} (expected 1: only the ten-run Worker)`,
    );
    log("waiting for phase cancel-before-run-done ...");
    await page.waitForFunction(
      "window.__WORKER_TEST_PHASE__ === 'cancel-before-run-done'",
      undefined,
      { timeout: 120000 },
    );
    workerCountAfterCancelBeforeRun = await waitForAdapterWorkerCount(page, 1);
    log(
      `after CANCEL-then-RUN: adapter Workers alive = ${workerCountAfterCancelBeforeRun} (expected 1)`,
    );
    log("waiting for phase idle-cancel-done ...");
    await page.waitForFunction(
      "window.__WORKER_TEST_PHASE__ === 'idle-cancel-done'",
      undefined,
      { timeout: 120000 },
    );
    workerCountAfterIdleCancel = await waitForAdapterWorkerCount(page, 1);
    log(
      `after idle CANCEL: adapter Workers alive = ${workerCountAfterIdleCancel} (expected 1)`,
    );
    log("waiting for window.__WORKER_TEST_DONE__ ...");
    await page.waitForFunction("window.__WORKER_TEST_DONE__ === true", undefined, {
      timeout: 120000,
    });
    workerCountAtEnd = await waitForAdapterWorkerCount(page, 0);
    log(
      `after suite: adapter Workers alive = ${workerCountAtEnd} (expected 0: harness terminated all)`,
    );
    const results = await page.evaluate(() => window.__WORKER_TEST_RESULTS__);
    if (!results) throw new Error("window.__WORKER_TEST_RESULTS__ is missing");

    log("--- step 3: harness checks (real browser Worker run) ---");
    for (const entry of results.checks) {
      log(`[${entry.pass ? "PASS" : "FAIL"}] ${entry.id}. ${entry.title}`);
      log(`        ${entry.summary}`);
    }
    log(`SQLite engine version: ${results.sqliteVersion}`);
    log(`durationMs: ${results.durationMs}`);
    log(`allPass: ${results.allPass}`);

    const externalRequests = requests.filter(
      (url) =>
        !url.startsWith(`http://127.0.0.1:${PORT}`) &&
        !url.startsWith("data:"),
    );
    log("--- step 4: network / console checks ---");
    log(`total requests: ${requests.length}`);
    for (const url of requests) log(`  request: ${url}`);
    log(`external (non-localhost) requests: ${externalRequests.length}`);
    log(`console errors: ${consoleErrors.length}`);
    for (const msg of consoleErrors) log(`  console error: ${msg}`);
    log(`page errors: ${pageErrors.length}`);
    for (const msg of pageErrors) log(`  page error: ${msg}`);

    const browserPass =
      results.allPass === true &&
      workerCountAfterCancel === 1 &&
      workerCountAfterCancelBeforeRun === 1 &&
      workerCountAfterIdleCancel === 1 &&
      workerCountAtEnd === 0 &&
      externalRequests.length === 0 &&
      pageErrors.length === 0;
    exitCode = browserPass ? 0 : 1;
    log(`RESULT: ${browserPass ? "PASS" : "FAIL"}`);
    if (!browserPass) {
      log(
        "FAIL reasons: " +
          [
            !results.allPass ? "one or more harness checks failed" : "",
            workerCountAfterCancel !== 1
              ? `RUN+CANCEL left ${workerCountAfterCancel} adapter Workers (expected 1)`
              : "",
            workerCountAfterCancelBeforeRun !== 1
              ? `CANCEL-then-RUN left ${workerCountAfterCancelBeforeRun} adapter Workers (expected 1)`
              : "",
            workerCountAfterIdleCancel !== 1
              ? `idle CANCEL left ${workerCountAfterIdleCancel} adapter Workers (expected 1)`
              : "",
            workerCountAtEnd !== 0
              ? `${workerCountAtEnd} adapter Workers still alive at end (expected 0)`
              : "",
            externalRequests.length > 0
              ? `${externalRequests.length} external request(s)`
              : "",
            pageErrors.length > 0 ? `${pageErrors.length} page error(s)` : "",
          ]
            .filter(Boolean)
            .join("; "),
      );
    }
  } finally {
    await browser.close();
    log("browser closed.");
  }
} catch (e) {
  exitCode = 1;
  log(`RESULT: FAIL — ${e instanceof Error ? e.message : String(e)}`);
} finally {
  if (devServer) {
    devServer.kill("SIGTERM");
    log("dev server stopped.");
  }
  const finishedAt = new Date().toISOString();
  log(`finished ${finishedAt} UTC — exit ${exitCode}`);
  fs.writeFileSync(testLogPath, lines.join("\n") + "\n");
}

process.exit(exitCode);
