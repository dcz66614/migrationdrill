// P041-T012 — shared E2E helpers (not a spec file: importing this
// from a spec must not register extra tests).
import { expect, type Page } from "@playwright/test";

export type Report = {
  fixtureId: string;
  executionStatus: string;
  impactStatus: string;
  transactionOpenAfterError: boolean;
  sqliteError: string | null;
  rowDiffSummary: { rowsDeleted: number; rowsInserted: number; rowsChanged: number; orphanReferences: number };
  findings: { findingId: string; kind: string; table: string; witness: { table: string; pk: Record<string, string | number | null> }[] }[];
  witnesses: { table: string; pk: Record<string, string | number | null> }[];
  schemaVersion: string;
};

/** Run one fixture through the UI and return the parsed report.
 * `skipGoto` is for the offline spec: the page is already loaded
 * and the network is cut, so no navigation may be attempted. */
export async function runFixture(page: Page, fixtureId: string, opts: { skipGoto?: boolean } = {}): Promise<Report> {
  if (!opts.skipGoto) {
    await page.goto("/", { waitUntil: "networkidle" });
    await page.waitForSelector("h1", { timeout: 15_000 });
  }
  await page.locator(".gallery-card", { hasText: fixtureId }).first().click();
  await page.waitForSelector("#sql-editor", { timeout: 10_000 });
  await page.getByRole("button", { name: "Run rehearsal" }).click();
  await page.waitForSelector('section[aria-label="Rehearsal result"]', { timeout: 60_000 });
  await page.getByRole("tab", { name: "Raw JSON" }).click();
  const text = await page.locator(".json-report").textContent({ timeout: 15_000 });
  const report = JSON.parse(text ?? "") as Report;
  expect(report.fixtureId).toBe(fixtureId);
  expect(report.schemaVersion).toBe("migrationdrill.report/v1");
  return report;
}

/** Privacy boundary for the current page session. */
export async function assertPrivacy(page: Page, externalUrls: string[]): Promise<void> {
  expect(externalUrls, `external requests seen: ${externalUrls.join(", ")}`).toEqual([]);
  const storage = await page.evaluate(async () => ({
    localStorage: localStorage.length,
    sessionStorage: sessionStorage.length,
    indexedDB: (await indexedDB.databases()).map((d) => d.name),
  }));
  expect(storage.localStorage).toBe(0);
  expect(storage.sessionStorage).toBe(0);
  expect(storage.indexedDB).toEqual([]);
}
