// P041-T012 — key interactions through the real browser UI
// (PROJECT_BOOK.md §5/§7, plan §5 T012): gallery search + filters,
// editor prefill + dangerous-SQL warning + runner FAILED verdict,
// witness drill-down, graph node drill-down, export JSON download,
// reset, fixed disclaimer, keyboard run, small-screen layout.
import { expect, test } from "@playwright/test";
import { runFixture, assertPrivacy } from "./helpers";

test.describe("key interactions", () => {
  test("gallery: 30 cards, search + risk/safe/failed filters", async ({ page }) => {
    await page.goto("/", { waitUntil: "networkidle" });
    await expect(page.locator(".gallery-card")).toHaveCount(30);
    await page.fill('input[type="search"]', "MDD-01");
    await expect(page.locator(".gallery-card")).toHaveCount(1);
    await page.fill('input[type="search"]', "");
    await page.getByText("Risk scenarios (15)").click();
    await expect(page.locator(".gallery-card")).toHaveCount(15);
    await page.getByText("Safe controls (15)").click();
    await expect(page.locator(".gallery-card")).toHaveCount(15);
    await page.getByText("Expected FAILED").click();
    const failedCount = await page.locator(".gallery-card").count();
    expect(failedCount).toBeGreaterThan(0);
    await page.getByText("All scenarios (30)").click();
    await expect(page.locator(".gallery-card")).toHaveCount(30);
  });

  test("editor prefilled, run via keyboard, two status axes stay separate", async ({ page }) => {
    await page.goto("/", { waitUntil: "networkidle" });
    await page.locator(".gallery-card", { hasText: "MDD-01" }).first().click();
    await page.waitForSelector("#sql-editor");
    const sql = await page.inputValue("#sql-editor");
    expect(sql).toContain("DROP TABLE");
    // Ctrl+Enter inside the editor runs the rehearsal.
    await page.click("#sql-editor");
    await page.keyboard.press("Control+Enter");
    await page.waitForSelector('section[aria-label="Rehearsal result"]', { timeout: 60_000 });
    await expect(page.locator(".status-card[aria-label='Execution status'] .status-value")).toHaveText("SUCCEEDED");
    await expect(page.locator(".status-card[aria-label='Data impact status'] .status-value")).toHaveText("DATA_LOSS");
    // The two axes are two separate cards; neither is a merged "safe"
    // label. (The fixed disclaimer contains the word SAFETY, so the
    // check is on the status values themselves, not page text.)
    await expect(page.locator(".status-card")).toHaveCount(2);
    const statusValues = await page.locator(".status-card .status-value").allTextContents();
    expect(statusValues).toEqual(["SUCCEEDED", "DATA_LOSS"]);
    expect(statusValues.some((v) => v.trim() === "SAFE")).toBe(false);
    await page.screenshot({ path: "evidence/tests/screenshots/interactions-result.png" });
  });

  test("witness tab drills down to row-level records; graph node opens table detail", async ({ page }) => {
    const report = await runFixture(page, "MDD-01");
    await page.getByRole("tab", { name: "Minimal Witness" }).click();
    // The witness tab shows the selected finding's records (default:
    // the first finding, TABLE_DATA_DROPPED:users → user_001). Pick
    // a sessions ROW_DELETED finding to see its session_001 witness.
    const sessionsFinding = report.findings.find((f) => f.kind === "ROW_DELETED" && f.table === "sessions");
    expect(sessionsFinding).toBeDefined();
    await page.locator(".tab-panel select").selectOption(sessionsFinding!.findingId);
    const witnessText = await page.locator(".tab-panel").textContent();
    expect(witnessText).toContain("session_001");
    await page.screenshot({ path: "evidence/tests/screenshots/interactions-witness.png" });
    await page.locator(".graph-node").first().click();
    await expect(page.locator(".graph-detail")).toBeVisible();
    await page.screenshot({ path: "evidence/tests/screenshots/interactions-graph-detail.png" });
  });

  test("dangerous SQL: entry-point warning, runner FAILED, not swallowed", async ({ page }) => {
    await page.goto("/", { waitUntil: "networkidle" });
    await page.locator(".gallery-card", { hasText: "MDD-01" }).first().click();
    await page.waitForSelector("#sql-editor");
    await page.fill("#sql-editor", "ATTACH 'x.db' AS x;");
    await expect(page.locator('[role="alert"]').first()).toContainText("ATTACH is forbidden");
    await page.getByRole("button", { name: "Run rehearsal" }).click();
    await page.waitForSelector('section[aria-label="Rehearsal result"]', { timeout: 60_000 });
    await expect(page.locator(".status-card[aria-label='Execution status'] .status-value")).toHaveText("FAILED");
    await expect(page.locator(".error-text")).toContainText("ATTACH");
    await page.screenshot({ path: "evidence/tests/screenshots/interactions-dangerous-failed.png" });
  });

  test("export JSON download is report/v1 and contains no full SQL text", async ({ page }) => {
    const report = await runFixture(page, "MDD-01");
    const download = page.waitForEvent("download", { timeout: 15_000 });
    await page.getByRole("button", { name: "Export JSON report" }).click();
    const dl = await download;
    const path = await dl.path();
    expect(path).not.toBeNull();
    const { readFileSync } = await import("node:fs");
    const text = readFileSync(path as string, "utf-8");
    const exported = JSON.parse(text);
    expect(exported.schemaVersion).toBe("migrationdrill.report/v1");
    expect(exported.fixtureId).toBe("MDD-01");
    expect(exported.executionStatus).toBe(report.executionStatus);
    expect(exported.impactStatus).toBe(report.impactStatus);
    // Default export must not contain the full SQL text (book §11.4).
    expect(text).not.toContain("DROP TABLE users");
    expect(typeof exported.migrationSha256).toBe("string");
    expect(exported.migrationSha256.length).toBe(64);
  });

  test("fixed disclaimer visible; reset returns to the 30-scenario gallery", async ({ page }) => {
    await runFixture(page, "MDD-01");
    await expect(page.locator(".disclaimer-sticky")).toBeVisible();
    await page.getByRole("button", { name: "New rehearsal" }).click();
    await expect(page.locator(".gallery-card")).toHaveCount(30);
    expect(await page.locator("#sql-editor").count()).toBe(0);
    await page.screenshot({ path: "evidence/tests/screenshots/interactions-reset.png" });
  });

  test("360px layout: no horizontal overflow in gallery or editor", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto("/", { waitUntil: "networkidle" });
    const galleryOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    expect(galleryOverflow).toBe(false);
    await page.locator(".gallery-card", { hasText: "MDD-01" }).first().click();
    await page.waitForSelector("#sql-editor");
    const editorOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    expect(editorOverflow).toBe(false);
    await page.screenshot({ path: "evidence/tests/screenshots/interactions-mobile-editor.png" });
  });

  test("privacy: full session writes no localStorage / IndexedDB", async ({ page }) => {
    const externalUrls: string[] = [];
    page.on("request", (req) => {
      if (!req.url().startsWith("http://localhost:4173")) externalUrls.push(req.url());
    });
    await runFixture(page, "MDD-24");
    await assertPrivacy(page, externalUrls);
  });
});
