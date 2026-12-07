// P041-T011 evidence capture — real headless Chromium against `vite dev`.
//
// Usage: start the dev server first (`npx vite --port 5173 --strictPort`),
// then `node evidence/ui/capture.mjs`. Writes screenshots + a JSON
// summary + INTERACTION_LOG.md under evidence/ui/. Exits non-zero if
// any asserted step fails (gallery count, run result, FAILED on
// dangerous SQL, reset, empty localStorage).
//
// Covered: gallery (30 cards), editor + graph, real Worker run of
// MDD-01 (SUCCEEDED / DATA_LOSS), witness tab drill-down, dangerous
// SQL warning + FAILED verdict, keyboard Tab-to-Run + Enter, reset,
// 360px small-screen layout.

import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const OUT = join(ROOT, "evidence", "ui");
mkdirSync(OUT, { recursive: true });

const BASE = "http://localhost:5173";
const results = [];
function step(id, title, pass, summary, evidence = {}) {
  results.push({ id, title, pass, summary, evidence });
  console.log(`${pass ? "PASS" : "FAIL"} ${id} ${title} — ${summary}`);
  if (!pass) process.exitCode = 1;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });

  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.waitForSelector("h1", { timeout: 15000 });

  // 1. Gallery: 30 scenario cards.
  const cardCount = await page.locator(".gallery-card").count();
  step("E01", "gallery lists 30 scenarios", cardCount === 30, `${cardCount} cards`);
  await page.screenshot({ path: join(OUT, "01-gallery.png") });

  // Search filter narrows the list.
  await page.fill('input[type="search"]', "MDD-01");
  await sleep(300);
  const filtered = await page.locator(".gallery-card").count();
  step("E02", "search filters to MDD-01", filtered === 1, `${filtered} card(s)`);
  await page.fill('input[type="search"]', "");

  // 2. Select MDD-01: editor prefilled, graph rendered.
  await page.locator(".gallery-card", { hasText: "MDD-01" }).first().click();
  await page.waitForSelector("#sql-editor", { timeout: 10000 });
  const editorValue = await page.inputValue("#sql-editor");
  step("E03", "editor prefilled with MDD-01 example SQL", editorValue.includes("DROP TABLE"), `${editorValue.length} chars`);
  const graphNodes = await page.locator(".graph-node").count();
  step("E04", "relation graph renders nodes", graphNodes >= 3, `${graphNodes} nodes`);
  await page.screenshot({ path: join(OUT, "02-editor-graph.png") });

  // 3. Keyboard: Tab from the editor to "Run rehearsal", Enter runs.
  await page.click("#sql-editor");
  let tabs = 0;
  let focused = "";
  for (let i = 0; i < 10; i++) {
    await page.keyboard.press("Tab");
    tabs += 1;
    focused = (await page.evaluate(() => document.activeElement?.textContent ?? "")).trim();
    if (focused === "Run rehearsal") break;
  }
  step("E05", "keyboard Tab reaches Run rehearsal", focused === "Run rehearsal", `${tabs} Tab presses from editor`);
  await page.keyboard.press("Enter");
  await page.waitForSelector('section[aria-label="Rehearsal result"]', { timeout: 60000 });
  const execStatus = await page.locator(".status-card[aria-label='Execution status'] .status-value").textContent();
  const impactStatus = await page.locator(".status-card[aria-label='Data impact status'] .status-value").textContent();
  step("E06", "real Worker run of MDD-01 returns SUCCEEDED / DATA_LOSS",
    execStatus?.trim() === "SUCCEEDED" && impactStatus?.trim() === "DATA_LOSS",
    `execution=${execStatus?.trim()} impact=${impactStatus?.trim()}`);
  const disclaimerVisible = await page.locator(".disclaimer-sticky").isVisible();
  step("E07", "fixed disclaimer visible on result page", disclaimerVisible, "sticky disclaimer bar");
  await page.locator('section[aria-label="Rehearsal result"]').scrollIntoViewIfNeeded();
  await sleep(300);
  await page.screenshot({ path: join(OUT, "03-result.png") });

  // 4. Witness drill-down.
  await page.getByRole("tab", { name: "Minimal Witness" }).click();
  await sleep(300);
  const witnessText = await page.locator(".tab-panel").textContent();
  step("E08", "witness tab shows row-level witness records",
    (witnessText ?? "").includes("user_001") || (witnessText ?? "").includes("session_001"),
    "witness panel rendered");
  await page.screenshot({ path: join(OUT, "04-witness.png") });

  // 5. Graph node click drills down to table findings.
  await page.locator(".graph-node").first().click();
  await sleep(300);
  const detailVisible = await page.locator(".graph-detail").isVisible();
  step("E09", "graph node click shows table detail", detailVisible, "graph detail panel");
  await page.screenshot({ path: join(OUT, "05-graph-detail.png") });

  // 6. Dangerous SQL: warning at entry, FAILED verdict from the runner.
  await page.fill("#sql-editor", "ATTACH 'x.db' AS x;");
  await sleep(300);
  const warning = await page.locator('[role="alert"]').first().textContent();
  step("E10", "dangerous SQL shows entry-point warning",
    (warning ?? "").includes("ATTACH is forbidden"), (warning ?? "").slice(0, 80));
  await page.screenshot({ path: join(OUT, "06-dangerous-warning.png") });
  await page.getByRole("button", { name: "Run rehearsal" }).click();
  await page.waitForSelector('section[aria-label="Rehearsal result"]', { timeout: 60000 });
  const execStatus2 = await page.locator(".status-card[aria-label='Execution status'] .status-value").textContent();
  const errorText = await page.locator(".error-text").textContent().catch(() => "");
  step("E11", "dangerous SQL run returns FAILED with runner rejection (not swallowed)",
    execStatus2?.trim() === "FAILED" && (errorText ?? "").includes("ATTACH"),
    `execution=${execStatus2?.trim()} error=${(errorText ?? "").slice(0, 80)}`);
  await page.screenshot({ path: join(OUT, "07-dangerous-failed.png") });

  // 7. No persistence written.
  const storage = await page.evaluate(() => ({
    localStorage: localStorage.length,
    sessionStorage: sessionStorage.length,
  }));
  step("E12", "no localStorage / sessionStorage written", storage.localStorage === 0 && storage.sessionStorage === 0, JSON.stringify(storage));

  // 8. Reset returns to scenario selection with editor gone.
  await page.getByRole("button", { name: "New rehearsal" }).click();
  await sleep(300);
  const galleryBack = await page.locator(".gallery-card").count();
  const editorGone = await page.locator("#sql-editor").count();
  step("E13", "reset returns to scenario selection", galleryBack === 30 && editorGone === 0, `${galleryBack} cards, editor present=${editorGone}`);
  await page.screenshot({ path: join(OUT, "08-reset.png") });

  // 9. Small screen (~360px): gallery + editor usable.
  await page.setViewportSize({ width: 360, height: 800 });
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForSelector("h1", { timeout: 15000 });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  await page.screenshot({ path: join(OUT, "09-mobile-gallery.png") });
  await page.locator(".gallery-card", { hasText: "MDD-01" }).first().click();
  await page.waitForSelector("#sql-editor", { timeout: 10000 });
  await page.screenshot({ path: join(OUT, "10-mobile-editor.png") });
  const mobileOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  step("E14", "360px layout has no horizontal overflow", !overflow && !mobileOverflow, `gallery overflow=${overflow} editor overflow=${mobileOverflow}`);

  step("E15", "no page errors during the session", errors.length === 0, errors.length === 0 ? "clean console" : errors.slice(0, 3).join(" | "));

  await browser.close();
  const summary = {
    startedAt: new Date().toISOString(),
    base: BASE,
    allPass: results.every((r) => r.pass),
    checks: results,
  };
  writeFileSync(join(OUT, "capture-results.json"), `${JSON.stringify(summary, null, 2)}\n`);
  const logLines = [
    "# P041-T011 UI interaction evidence (real headless Chromium, vite dev)",
    "",
    `- Captured: ${summary.startedAt}`,
    "- Base URL: http://localhost:5173 (vite dev, port 5173)",
    "- Browser: Playwright Chromium (headless)",
    `- Overall: ${summary.allPass ? "ALL PASS" : "FAILURES PRESENT"}`,
    "",
    "## Checks",
    "",
    ...results.map((r) => `- ${r.pass ? "PASS" : "FAIL"} **${r.id}** ${r.title} — ${r.summary}`),
    "",
    "## Screenshots",
    "",
    "- 01-gallery.png — scenario gallery, 30 cards (1280x800)",
    "- 02-editor-graph.png — MDD-01 editor prefilled + relation graph",
    "- 03-result.png — real Worker run: SUCCEEDED / DATA_LOSS, two separate status cards, sticky disclaimer",
    "- 04-witness.png — Minimal Witness tab, row-level before/after witness records",
    "- 05-graph-detail.png — graph node click drills down to table findings",
    "- 06-dangerous-warning.png — ATTACH entry-point warning in the editor",
    "- 07-dangerous-failed.png — same SQL run: FAILED with the runner rejection message",
    "- 08-reset.png — New rehearsal returns to the 30-scenario gallery",
    "- 09-mobile-gallery.png — 360px gallery, no horizontal overflow",
    "- 10-mobile-editor.png — 360px editor",
    "",
    "## Keyboard check (E05)",
    "",
    `- From the SQL editor, ${results.find((r) => r.id === "E05")?.summary ?? ""}; Enter on the focused Run button starts the run. Ctrl+Enter inside the editor is also wired to run.`,
    "",
    "## Notes",
    "",
    "- The run in E06 is a real Worker run (not a mock): MDD-01 migration SQL executed by SQLite WASM in a Dedicated Web Worker; the report is migrationdrill.report/v1.",
    "- Dangerous SQL (E10/E11) is rejected by the runner inside the Worker; the UI shows the FAILED verdict and the rejection message instead of swallowing it.",
    "- No localStorage / sessionStorage entries were written during the session (E12).",
  ];
  writeFileSync(join(OUT, "INTERACTION_LOG.md"), `${logLines.join("\n")}\n`);
  console.log(`\nOverall: ${summary.allPass ? "ALL PASS" : "FAIL"}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
