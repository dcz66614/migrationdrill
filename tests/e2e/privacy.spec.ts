// P041-T012 — privacy boundary (PROJECT_BOOK.md §13.1, §14:
// "无外部网络请求、无持久化写入"; plan §5 T012).
//
// A full user session — gallery load, three rehearsals including a
// FAILED one, witness drill-down, export download — must produce
// zero requests outside the local origin and zero writes to
// localStorage / sessionStorage / IndexedDB. Request interception
// is also used to prove the app does not even attempt an external
// fetch: any non-local request is recorded and fails the test.
import { expect, test } from "@playwright/test";
import { assertPrivacy, runFixture } from "./helpers";

test.describe("privacy boundary", () => {
  test("full session: zero external requests, zero storage writes", async ({ page, context }) => {
    const allUrls: string[] = [];
    const externalUrls: string[] = [];
    await context.route("**/*", async (route) => {
      const url = route.request().url();
      allUrls.push(url);
      if (!url.startsWith("http://localhost:4173") && !url.startsWith("data:") && !url.startsWith("blob:")) {
        externalUrls.push(url);
      }
      await route.continue();
    });

    await runFixture(page, "MDD-01");
    await page.getByRole("tab", { name: "Minimal Witness" }).click();
    await page.getByRole("button", { name: "New rehearsal" }).click();
    await runFixture(page, "MDD-25");
    await page.getByRole("button", { name: "New rehearsal" }).click();
    const report = await runFixture(page, "MDD-04");
    expect(report.impactStatus).toBe("NO_KNOWN_DAMAGE");

    // Export download must not trigger any network activity either.
    const download = page.waitForEvent("download", { timeout: 15_000 });
    await page.getByRole("button", { name: "Export JSON report" }).click();
    await download;

    expect(new Set(allUrls.map((u) => new URL(u).origin))).toEqual(new Set(["http://localhost:4173"]));
    await assertPrivacy(page, externalUrls);
  });
});
