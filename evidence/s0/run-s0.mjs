// P041-T001 test:s0 — headless Playwright S0 runner.
//
// 1. Runs `npm run build` (typecheck + Vite build) and saves the log.
// 2. Serves dist/ with `vite preview` on 127.0.0.1:4173.
// 3. Opens the page in real headless Chromium, waits for the PoC Worker
//    run to finish (window.__S0_DONE__), and reads window.__S0_RESULTS__.
// 4. Records every network request (must be same-origin only), console
//    errors and page errors; takes viewport + full-page screenshots.
// 5. Writes evidence/s0/logs/s0-test.log + s0-results.json and exits 0
//    only if S0 items A–G all PASS and no external request was observed.
//
// Node / sqlite3 CLI are NOT used to produce results here — they are only
// an independent cross-check (see evidence/s0/logs/sqlite3-cli-crosscheck.log).
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const workdir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const logsDir = path.join(workdir, "evidence", "s0", "logs");
const shotsDir = path.join(workdir, "evidence", "s0", "screenshots");
const buildLogPath = path.join(logsDir, "build.log");
const testLogPath = path.join(logsDir, "s0-test.log");
const resultsJsonPath = path.join(logsDir, "s0-results.json");

fs.mkdirSync(logsDir, { recursive: true });
fs.mkdirSync(shotsDir, { recursive: true });

const lines = [];
function log(line = "") {
  lines.push(line);
  console.log(line);
}

function runCommand(command, args, logPath) {
  return new Promise((resolve, reject) => {
    const out = fs.createWriteStream(logPath);
    const child = spawn(command, args, { cwd: workdir, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.pipe(out);
    child.stderr.pipe(out);
    child.on("error", reject);
    child.on("close", (code) => resolve(code ?? 1));
  });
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
  throw new Error(`preview server did not answer ${url} within ${timeoutMs}ms`);
}

const startedAt = new Date().toISOString();
log(`P041-T001 test:s0 — started ${startedAt} UTC`);
log(`workdir: ${workdir}`);

let preview = null;
let exitCode = 1;
try {
  // Step 1: build (typecheck + vite build).
  log("--- step 1: npm run build ---");
  const buildCode = await runCommand("npm", ["run", "build"], buildLogPath);
  log(`npm run build exit code: ${buildCode} (full log: evidence/s0/logs/build.log)`);
  if (buildCode !== 0) {
    log("RESULT: FAIL — build failed, S0 not run.");
    throw new Error("build failed");
  }

  // Step 2: preview server.
  log("--- step 2: vite preview on 127.0.0.1:4173 ---");
  const previewLog = fs.createWriteStream(path.join(logsDir, "preview.log"));
  preview = spawn(
    "npx",
    ["vite", "preview", "--port", "4173", "--strictPort", "--host", "127.0.0.1"],
    { cwd: workdir, stdio: ["ignore", "pipe", "pipe"] },
  );
  preview.stdout.pipe(previewLog);
  preview.stderr.pipe(previewLog);
  await waitForServer("http://127.0.0.1:4173/");
  log("preview server up: http://127.0.0.1:4173/");

  // Step 3: real headless Chromium.
  log("--- step 3: headless Chromium (Playwright) ---");
  const browser = await chromium.launch({
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  const requests = [];
  const consoleErrors = [];
  const pageErrors = [];
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    page.on("request", (req) => requests.push(req.url()));
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => pageErrors.push(String(err)));
    await page.goto("http://127.0.0.1:4173/", { waitUntil: "domcontentloaded" });
    await page.screenshot({ path: path.join(shotsDir, "s0-running.png") });
    log("page loaded; waiting for window.__S0_DONE__ ...");
    await page.waitForFunction("window.__S0_DONE__ === true", undefined, {
      timeout: 120000,
    });
    log("window.__S0_DONE__ === true");
    const results = await page.evaluate(() => window.__S0_RESULTS__);
    if (!results) throw new Error("window.__S0_RESULTS__ is missing");
    fs.writeFileSync(resultsJsonPath, JSON.stringify(results, null, 2));
    await page.screenshot({
      path: path.join(shotsDir, "s0-results.png"),
      fullPage: true,
    });
    log("screenshot: evidence/s0/screenshots/s0-results.png (full page)");
    log("screenshot: evidence/s0/screenshots/s0-running.png (viewport, running state)");

    log("--- step 4: S0 verdicts (from the real browser Worker run) ---");
    for (const entry of results.items) {
      log(`[${entry.pass ? "PASS" : "FAIL"}] ${entry.id}. ${entry.title}`);
      log(`        ${entry.summary}`);
    }
    log(`SQLite engine version: ${results.sqliteVersion} (libVersionNumber ${results.sqliteVersionNumber})`);
    log(`sourceId: ${results.sqliteSourceId}`);
    log(`durationMs: ${results.durationMs}`);
    log(`allPass: ${results.allPass}`);

    const externalRequests = requests.filter(
      (url) =>
        !url.startsWith("http://127.0.0.1:4173") && !url.startsWith("data:"),
    );
    log("--- step 5: network / console checks ---");
    log(`total requests: ${requests.length}`);
    for (const url of requests) log(`  request: ${url}`);
    log(`external (non-localhost) requests: ${externalRequests.length}`);
    log(`console errors: ${consoleErrors.length}`);
    for (const msg of consoleErrors) log(`  console error: ${msg}`);
    log(`page errors: ${pageErrors.length}`);
    for (const msg of pageErrors) log(`  page error: ${msg}`);

    const s0Pass =
      results.allPass === true &&
      externalRequests.length === 0 &&
      pageErrors.length === 0;
    exitCode = s0Pass ? 0 : 1;
    log(`RESULT: ${s0Pass ? "PASS" : "FAIL"}`);
    if (!s0Pass) {
      log("FAIL reasons: " + [
        !results.allPass ? "one or more S0 items failed" : "",
        externalRequests.length > 0 ? `${externalRequests.length} external request(s)` : "",
        pageErrors.length > 0 ? `${pageErrors.length} page error(s)` : "",
      ].filter(Boolean).join("; "));
    }
  } finally {
    await browser.close();
    log("browser closed.");
  }
} catch (e) {
  exitCode = 1;
  log(`RESULT: FAIL — ${e instanceof Error ? e.message : String(e)}`);
} finally {
  if (preview) {
    preview.kill("SIGTERM");
    log("preview server stopped.");
  }
  const finishedAt = new Date().toISOString();
  log(`finished ${finishedAt} UTC — exit ${exitCode}`);
  fs.writeFileSync(testLogPath, lines.join("\n") + "\n");
}

process.exit(exitCode);
