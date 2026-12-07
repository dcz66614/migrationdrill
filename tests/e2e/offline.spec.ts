// P041-T012 — offline boundary (PROJECT_BOOK.md §6 FR-13, §14:
// "全程本地运行"; plan §5 T012 "离线").
//
// Two checks, matching what each mechanism can actually prove:
//
// 1. External network cut (route-abort of every non-localhost
//    request): the loaded app keeps running rehearsals with correct
//    verdicts. This is the acceptance — all resources are local, no
//    run needs the outside network.
//
// 2. Playwright `context.setOffline(true)` is harsher than real
//    offline: it blocks even loopback fetches, so a fresh Worker
//    cannot load its local WASM file. A real machine with Wi-Fi off
//    still serves localhost; Playwright cannot simulate that. Under
//    this harsher cut the app must fail closed to INCOMPLETE /
//    UNPROVABLE (never a false clean bill) — verified 2026-12-06:
//    "Worker error: undefined", impact UNPROVABLE.
//
// A cold load with the network already cut is out of scope (no
// service worker by design, T011 scope) and is recorded in
// T012_PROGRESS.md as a known limitation, not asserted as a load.
import { expect, test } from "@playwright/test";
import { assertPrivacy, runFixture } from "./helpers";

test.describe("offline boundary", () => {
  test("external network cut: loaded app keeps running rehearsals", async ({ page, context }) => {
    // Abort every request that is not the local origin: the outside
    // network is, from the app's point of view, gone.
    await context.route("**/*", async (route) => {
      const url = route.request().url();
      if (url.startsWith("http://localhost:4173")) await route.continue();
      else await route.abort();
    });
    const externalUrls: string[] = [];
    page.on("request", (req) => {
      if (!req.url().startsWith("http://localhost:4173")) externalUrls.push(req.url());
    });

    await page.goto("/", { waitUntil: "networkidle" });
    await page.waitForSelector("h1", { timeout: 15_000 });

    const report = await runFixture(page, "MDD-01", { skipGoto: true });
    expect(report.executionStatus).toBe("SUCCEEDED");
    expect(report.impactStatus).toBe("DATA_LOSS");

    // A second, different rehearsal also works with no external network.
    await page.getByRole("button", { name: "New rehearsal" }).click();
    const report2 = await runFixture(page, "MDD-26", { skipGoto: true });
    expect(report2.executionStatus).toBe("FAILED");
    expect(report2.impactStatus).toBe("NO_KNOWN_DAMAGE");
    expect(report2.transactionOpenAfterError).toBe(true);

    await assertPrivacy(page, externalUrls);
    await page.screenshot({ path: "evidence/tests/screenshots/offline-mdd26-result.png" });
  });

  test("Playwright offline blocks even loopback: run fails closed to INCOMPLETE", async ({ page, context }) => {
    await page.goto("/", { waitUntil: "networkidle" });
    await page.waitForSelector("h1", { timeout: 15_000 });
    await context.setOffline(true);
    const report = await runFixture(page, "MDD-01", { skipGoto: true });
    // Fail-closed (book §6.1): no verdict is claimed when the Worker
    // cannot even load; impact is UNPROVABLE, never NO_KNOWN_DAMAGE.
    expect(report.executionStatus).toBe("INCOMPLETE");
    expect(report.impactStatus).toBe("UNPROVABLE");
    expect(report.sqliteError).not.toBeNull();
    await context.setOffline(false);
  });

  test("offline reload is not served (no service worker) — recorded limitation", async ({ page, context }) => {
    await page.goto("/", { waitUntil: "networkidle" });
    await page.waitForSelector("h1", { timeout: 15_000 });
    await context.setOffline(true);
    // A cold navigation while offline cannot be served: the app has
    // no service worker / offline cache by design (T011 scope). This
    // test documents that boundary rather than asserting a load.
    const response = await page.goto("/", { waitUntil: "commit", timeout: 15_000 }).catch((e: Error) => e);
    expect(response instanceof Error).toBe(true);
    await context.setOffline(false);
    await page.goto("/", { waitUntil: "networkidle" });
    await expect(page.locator(".gallery-card")).toHaveCount(30);
  });
});
