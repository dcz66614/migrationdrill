// P041 MigrationDrill — fixture gallery filtering helpers (T011).
//
// Pure helpers over the frozen FixtureSpec list so the gallery can be
// unit-tested without rendering. The gallery browses exactly the 30
// formal scenarios (FORMAL_FIXTURES, MDD-01..MDD-30); the four T004
// base templates are not gallery entries.
//
// Risk classes come straight from the frozen spec fields (no new
// judgement): a scenario is a "safe control" when its expected impact
// is NO_KNOWN_DAMAGE, a "risk" scenario otherwise; "failed" filters
// on expectedExecution === "FAILED".

import type { FixtureFamily, FixtureSpec } from "../core/types";

export type GalleryFilter = "all" | "risk" | "safe" | "failed";

export const FAMILY_LABELS: Record<FixtureFamily, string> = {
  cascade: "F1 Parent / child & cascade",
  many_to_many: "F2 Many-to-many",
  rebuild: "F3 Table / column rebuild",
  constraints: "F4 Constraints & data",
  transactions: "F5 Transactions & partial failure",
};

/** Risk class of one fixture, derived from its frozen expected outcome. */
export function fixtureRiskClass(
  spec: FixtureSpec,
): "risk" | "safe" {
  return spec.expectedImpact === "NO_KNOWN_DAMAGE" ? "safe" : "risk";
}

/**
 * Filter + search the 30 formal fixtures. `query` matches fixture id
 * or title (case-insensitive substring); `filter` narrows by risk
 * class / expected execution. Family grouping order is preserved.
 */
export function filterFixtures(
  fixtures: readonly FixtureSpec[],
  query: string,
  filter: GalleryFilter,
): FixtureSpec[] {
  const q = query.trim().toLowerCase();
  return fixtures.filter((spec) => {
    if (filter === "risk" && fixtureRiskClass(spec) !== "risk") return false;
    if (filter === "safe" && fixtureRiskClass(spec) !== "safe") return false;
    if (filter === "failed" && spec.expectedExecution !== "FAILED") {
      return false;
    }
    if (q.length === 0) return true;
    return (
      spec.fixtureId.toLowerCase().includes(q) ||
      spec.title.toLowerCase().includes(q)
    );
  });
}

/** Count fixtures per filter, for the gallery filter labels. */
export function countByFilter(
  fixtures: readonly FixtureSpec[],
): Record<GalleryFilter, number> {
  return {
    all: fixtures.length,
    risk: fixtures.filter((s) => fixtureRiskClass(s) === "risk").length,
    safe: fixtures.filter((s) => fixtureRiskClass(s) === "safe").length,
    failed: fixtures.filter((s) => s.expectedExecution === "FAILED").length,
  };
}
