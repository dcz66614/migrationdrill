// P041 MigrationDrill — fail-closed local report for cancelled /
// failed runs (T011, src/app/).
//
// When a run is cancelled by the user, the Worker dies, or the
// result never arrives, the UI still shows a report — but it must be
// INCOMPLETE / UNPROVABLE, never NO_KNOWN_DAMAGE (PROJECT_BOOK.md
// §6.1, §7.2). This builds that minimal report from the frozen
// report contract: the 18 fields, the fixed disclaimer in
// limitations, the SQL SHA-256 only (never the SQL text).

import {
  REPORT_SCHEMA_VERSION,
  SYNTHETIC_PREVIEW_DISCLAIMER,
  type MigrationDrillReport,
} from "../core/types";
import { sha256Hex } from "../core/report";

/**
 * Build an INCOMPLETE / UNPROVABLE report for a run that did not
 * finish. `reason` names the cause ("cancelled by user",
 * "worker failed", ...); `sqliteError` carries the underlying
 * message when there is one, else null.
 */
export async function buildIncompleteReport(args: {
  runId: string;
  fixtureId: string;
  migrationSql: string;
  sqliteVersion: string;
  reason: string;
  sqliteError: string | null;
}): Promise<MigrationDrillReport> {
  let migrationSha256 = "0".repeat(64);
  try {
    migrationSha256 = await sha256Hex(args.migrationSql);
  } catch {
    // No Web Crypto in this environment: keep a well-formed hash
    // placeholder and say so in limitations; never block the verdict.
  }
  const limitations: string[] = [SYNTHETIC_PREVIEW_DISCLAIMER];
  if (migrationSha256 === "0".repeat(64)) {
    limitations.push("sql hash unavailable (no Web Crypto in this environment)");
  }
  limitations.push(
    `run did not finish (${args.reason}); no migration verdict — the impact is unprovable, not "no known damage"`,
  );
  return {
    schemaVersion: REPORT_SCHEMA_VERSION,
    runId: args.runId,
    fixtureId: args.fixtureId,
    sqliteVersion: args.sqliteVersion,
    migrationSha256,
    startedAt: new Date().toISOString(),
    durationMs: 0,
    executionStatus: "INCOMPLETE",
    sqliteError: args.sqliteError,
    transactionOpenAfterError: false,
    impactStatus: "UNPROVABLE",
    tableDiffs: [],
    rowDiffSummary: {
      rowsDeleted: 0,
      rowsInserted: 0,
      rowsChanged: 0,
      orphanReferences: 0,
    },
    relationshipFindings: [],
    constraintFindings: [],
    findings: [],
    witnesses: [],
    limitations,
  };
}
