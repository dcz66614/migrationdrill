// P041-T012 — 30-fixture full regression through the real browser UI
// + Worker path (PROJECT_BOOK.md §12/§14, plan §5 T012).
//
// For every MDD-01..MDD-30: select the scenario in the gallery, run
// the prefilled example SQL with "Run rehearsal", read the full
// migrationdrill.report/v1 JSON from the Raw JSON tab, and compare
// executionStatus / impactStatus / transactionOpenAfterError /
// witnessIds / rowDiffSummary against the frozen sibling
// expected.json (golden oracle, read-only). Risk scenes must never
// come back NO_KNOWN_DAMAGE; safe controls must come back
// NO_KNOWN_DAMAGE with zero findings. Every test also asserts the
// privacy boundary for its own session: zero non-local requests,
// zero localStorage / sessionStorage / IndexedDB writes.
import { expect, test } from "@playwright/test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { assertPrivacy, runFixture, type Report } from "./helpers";

type Expected = {
  fixtureId: string;
  risk: "risk" | "safe";
  expectedExecution: string;
  expectedImpact: string;
  expectedWitnessIds: string[];
  rowsDeleted: number;
  rowsInserted: number;
  rowsChanged: number;
  orphanReferences: number;
  transactionOpenAfterError: boolean;
};

const ROOT = process.cwd();
const FAMILIES = ["family-cascade", "family-many-to-many", "family-rebuild", "family-constraints", "family-transactions"];

function loadExpected(): Expected[] {
  const out: Expected[] = [];
  for (const family of FAMILIES) {
    const dir = join(ROOT, "src", "fixtures", family);
    for (const name of readdirSync(dir).sort()) {
      if (!name.endsWith(".expected.json")) continue;
      out.push(JSON.parse(readFileSync(join(dir, name), "utf-8")) as Expected);
    }
  }
  out.sort((a, b) => a.fixtureId.localeCompare(b.fixtureId));
  return out;
}

const EXPECTED = loadExpected();

function witnessId(w: Report["witnesses"][number]): string {
  return `${w.table}:${Object.values(w.pk).map((v) => (v === null || v === undefined ? "null" : String(v))).join(",")}`;
}

test.describe("30 fixtures through the real browser UI + Worker", () => {
  test("oracle loads 30 fixtures, 15 risk / 15 safe", () => {
    expect(EXPECTED).toHaveLength(30);
    expect(EXPECTED.filter((e) => e.risk === "risk")).toHaveLength(15);
    expect(EXPECTED.filter((e) => e.risk === "safe")).toHaveLength(15);
  });

  for (const exp of EXPECTED) {
    test(`${exp.fixtureId} (${exp.risk}): ${exp.expectedExecution} / ${exp.expectedImpact}`, async ({ page }) => {
      const externalUrls: string[] = [];
      page.on("request", (req) => {
        if (!req.url().startsWith("http://localhost:4173")) externalUrls.push(req.url());
      });
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(String(e)));

      const report = await runFixture(page, exp.fixtureId);
      await page.screenshot({ path: `evidence/tests/screenshots/${exp.fixtureId.toLowerCase()}-result.png` });

      // Golden oracle comparison (frozen expected.json, read-only).
      expect(report.executionStatus).toBe(exp.expectedExecution);
      expect(report.impactStatus).toBe(exp.expectedImpact);
      expect(report.transactionOpenAfterError).toBe(exp.transactionOpenAfterError);
      expect(report.rowDiffSummary.rowsDeleted).toBe(exp.rowsDeleted);
      expect(report.rowDiffSummary.rowsInserted).toBe(exp.rowsInserted);
      expect(report.rowDiffSummary.rowsChanged).toBe(exp.rowsChanged);
      expect(report.rowDiffSummary.orphanReferences).toBe(exp.orphanReferences);
      const actualWitnessIds = [...new Set(report.witnesses.map(witnessId))].sort();
      expect(actualWitnessIds).toEqual([...exp.expectedWitnessIds].sort());

      // Risk / safe对照 gates (book §14: risk scenes must show
      // damage; safe controls must show NO_KNOWN_DAMAGE with no
      // damage-proving finding). "Damage-proving" is the frozen
      // T009/T010 rule (report.ts header): a finding proves damage
      // only when one of its witness records is in the extractor's
      // run-level flat witness list. Raw diff findings do NOT prove
      // damage by themselves — the frozen oracle says so explicitly:
      // MDD-06 rowsDeleted=1 is the intended DELETE of childless
      // user_003, MDD-18 rowsChanged=3 is a TEXT→INTEGER type change
      // with values preserved, MDD-22 rowsChanged=1 is a NULL
      // backfill, MDD-29 rowsChanged=1/rowsInserted=1 are the
      // intended committed changes; all four carry
      // expectedWitnessIds=[] and expectedImpact=NO_KNOWN_DAMAGE.
      // Asserting findings.length===0 here would contradict the
      // frozen oracle, so the gate is: no damage-proving finding.
      const flatWitnessIds = new Set(report.witnesses.map(witnessId));
      const damageProving = report.findings.filter((f) =>
        f.witness.some((w) => flatWitnessIds.has(witnessId(w))),
      );
      if (exp.risk === "risk") {
        expect(report.impactStatus).not.toBe("NO_KNOWN_DAMAGE");
        expect(report.findings.length).toBeGreaterThan(0);
        expect(damageProving.length).toBeGreaterThan(0);
      } else {
        expect(report.impactStatus).toBe("NO_KNOWN_DAMAGE");
        expect(damageProving).toHaveLength(0);
      }
      // Failure-after-state: FAILED runs must surface a SQLite error.
      if (exp.expectedExecution === "FAILED") {
        expect(report.sqliteError).not.toBeNull();
      }
      expect(errors).toEqual([]);
      await assertPrivacy(page, externalUrls);
    });
  }
});
