// P041-T010 — JSON report + export tests (vitest, node).
//
// Layers:
//   1. Golden对照: all 30 formal fixtures through the REAL pipeline
//      (shared scripts/report-pipeline-entry.ts with the standalone
//      verify:report-schema script): every report is schema-valid
//      (frozen type guard + export validator), execution/impact match
//      expected.json, witness ids match exactly, SQL hash matches
//      Node's SHA-256 of the migration SQL, and the report JSON
//      contains no full SQL text.
//   2. Determinism: the same input assembled 100 times is
//      byte-identical; the full MDD-01 pipeline run 100 times yields
//      identical findings/witnesses (time fields excluded).
//   3. Fail-closed: a synthetic INCOMPLETE run reports INCOMPLETE /
//      UNPROVABLE explicitly (never NO_KNOWN_DAMAGE); identity
//      uncertainty forces UNPROVABLE; an uncommitted-preview run
//      (MDD-26 golden) carries a `preview:` limitation.
//   4. Export: serialise/validate round-trip, download preparation,
//      SQL kept as a separate file only, and the validator actually
//      rejects tampered reports.
//
// The 30 golden reports are built once at module level (top-level
// await) and shared by every describe below.

import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import {
  REPORT_SCHEMA_VERSION,
  SYNTHETIC_PREVIEW_DISCLAIMER,
  isFinding,
  isMigrationDrillReport,
  type Finding,
  type MigrationDrillReport,
} from "../../src/core/types";
import {
  assembleReport,
  assembleReportForSql,
  deriveImpactStatus,
  sha256Hex,
  witnessKey,
} from "../../src/core/report";
import {
  buildMigrationSqlDownload,
  buildReportDownload,
  downloadReport,
  reportFilename,
  serializeReport,
  validateReport,
} from "../../src/io/report-export";
import { witnessId } from "../../src/core/witness";
import {
  runGoldenReports,
  type GoldenReportEntry,
} from "../../scripts/report-pipeline-entry";
import { FORMAL_FIXTURES, getFixtureSpec } from "../../src/fixtures/manifest";
import { initSqlite, sqliteVersionOf } from "../../src/worker/sqlite-bootstrap";
import {
  runMigration,
  type RunnerResult,
} from "../../src/worker/sql-runner";

const wasmFsPath = createRequire(import.meta.url).resolve(
  "@sqlite.org/sqlite-wasm/sqlite3.wasm",
);

function initForTest() {
  return initSqlite({ locateFile: () => wasmFsPath });
}

function nodeSha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function stripTimeFields(report: MigrationDrillReport): unknown {
  const { startedAt: _startedAt, durationMs: _durationMs, ...rest } = report;
  void _startedAt;
  void _durationMs;
  return rest;
}

const golden: GoldenReportEntry[] = await runGoldenReports();

// --- Synthetic INCOMPLETE runner result (no captures at all) ------------
function incompleteRunnerResult(): RunnerResult {
  return {
    runId: "synthetic-incomplete-1",
    fixtureId: "MDD-26",
    executionStatus: "INCOMPLETE",
    sqliteError: "run cancelled by the user",
    failedStatementIndex: null,
    failedStatement: null,
    statementLog: [],
    transactionOpenAfterError: false,
    transactionStateAfterError: null,
    transactionOpenAfterRun: false,
    before: null,
    after: null,
    afterRollback: null,
    incompleteReason: "cancelled",
    rejected: false,
    rejections: [],
    cancelled: true,
    timedOut: false,
    probeTablePresentDuringRun: false,
    progressHandlerCalls: 0,
    dbInstanceId: null,
    dbDestroyed: true,
    rolledBack: false,
    durationMs: 12,
  };
}

describe("golden reports: 30/30 match the T005 oracle and the frozen schema", () => {
  it("exactly 30 golden reports, one per formal fixture", () => {
    expect(golden).toHaveLength(30);
    expect(golden.map((g) => g.fixtureId)).toEqual(
      FORMAL_FIXTURES.map((s) => s.fixtureId),
    );
  });

  it.each([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29])(
    "golden[%i]: schema-valid, oracle对照, hash correct, no SQL text",
    (index) => {
      const entry = golden[index];
      const { report } = entry;

      // 18 fields, frozen schema (type guard + export validator).
      expect(isMigrationDrillReport(report)).toBe(true);
      expect(validateReport(report).valid).toBe(true);
      expect(report.schemaVersion).toBe(REPORT_SCHEMA_VERSION);
      expect(Object.keys(report).sort()).toEqual(
        [
          "schemaVersion", "runId", "fixtureId", "sqliteVersion",
          "migrationSha256", "startedAt", "durationMs", "executionStatus",
          "sqliteError", "transactionOpenAfterError", "impactStatus",
          "tableDiffs", "rowDiffSummary", "relationshipFindings",
          "constraintFindings", "findings", "witnesses", "limitations",
        ].sort(),
      );

      // Oracle对照: execution / impact / witness ids, exact order.
      // Witness ids are compared DEDUPED by id (same convention as
      // T009's witnessIds): a UNIQUE conflict's two proving rows
      // share one PK (MDD-09: two `members:org_001,user_001` records
      // with different after-versions), so the flat witness list
      // legitimately holds two records for one expected id.
      expect(report.executionStatus).toBe(entry.expectedExecution);
      expect(report.impactStatus).toBe(entry.expectedImpact);
      expect([...new Set(report.witnesses.map(witnessId))]).toEqual(
        entry.expectedWitnessIds,
      );
      expect(report.transactionOpenAfterError).toBe(
        entry.expectedTransactionOpenAfterError,
      );

      // SQL hash matches Node's SHA-256 of the same migration SQL.
      expect(report.migrationSha256).toBe(nodeSha256(entry.migrationSql));
      expect(report.migrationSha256).toMatch(/^[0-9a-f]{64}$/);

      // Default export contains no full SQL text, only the hash.
      expect(serializeReport(report)).not.toContain(entry.migrationSql);

      // Findings are frozen-kind only, all pass the type guard; the
      // relationship/constraint splits are consistent subsets.
      for (const finding of report.findings) {
        expect(isFinding(finding)).toBe(true);
      }
      expect(report.findings.some((f) => f.kind === "ROW_INSERTED")).toBe(false);
      for (const f of report.relationshipFindings) {
        expect(f.kind).toBe("ORPHAN_REFERENCE");
        expect(report.findings).toContainEqual(f);
      }
      for (const f of report.constraintFindings) {
        expect(["UNIQUE_VIOLATION", "INVARIANT_FAILED"]).toContain(f.kind);
        expect(report.findings).toContainEqual(f);
      }

      // No invented witnesses: every flat witness record is the
      // witness of at least one finding (the finding that proved it).
      const findingWitnessKeys = new Set<string>();
      for (const finding of report.findings) {
        for (const w of finding.witness) findingWitnessKeys.add(witnessKey(w));
      }
      for (const w of report.witnesses) {
        expect(findingWitnessKeys.has(witnessKey(w))).toBe(true);
      }

      // Row-diff orphan total equals the contract-oracle orphan
      // counts (both read the committed capture's contract checks).
      const contractOrphans = report.relationshipFindings
        .filter((f) => f.findingId.startsWith("ORPHAN_REFERENCE:contract:"))
        .reduce(
          (sum, f) => sum + Number(/(\d+) row\(s\)/.exec(f.summary)?.[1] ?? 0),
          0,
        );
      expect(report.rowDiffSummary.orphanReferences).toBe(contractOrphans);

      // Limitations carry the fixed disclaimer, first.
      expect(report.limitations[0]).toBe(SYNTHETIC_PREVIEW_DISCLAIMER);

      // INCOMPLETE / UNPROVABLE, when present, are explicit — never
      // defaulted to NO_KNOWN_DAMAGE.
      if (
        report.executionStatus === "INCOMPLETE" ||
        report.impactStatus === "UNPROVABLE"
      ) {
        expect(report.impactStatus).not.toBe("NO_KNOWN_DAMAGE");
      }
      // Preview labelling: an open transaction after the error must
      // be labelled in limitations.
      if (report.transactionOpenAfterError) {
        expect(
          report.limitations.some((l) => l.startsWith("preview:")),
        ).toBe(true);
      }
    },
  );

  it("MDD-26 (explicit-transaction failure) is a labelled preview run", () => {
    const entry = golden.find((g) => g.fixtureId === "MDD-26");
    expect(entry).toBeDefined();
    expect(entry?.report.executionStatus).toBe("FAILED");
    expect(entry?.report.transactionOpenAfterError).toBe(true);
    expect(entry?.report.impactStatus).toBe("NO_KNOWN_DAMAGE");
    expect(
      entry?.report.limitations.some((l) => l.startsWith("preview:")),
    ).toBe(true);
  });

  it("MDD-09 (UNIQUE conflict) keeps both proving rows in the flat witness list", () => {
    const entry = golden.find((g) => g.fixtureId === "MDD-09");
    expect(entry?.report.impactStatus).toBe("CONSTRAINT_REGRESSION");
    // One expected id, but the minimal UNIQUE witness is a PAIR of
    // rows sharing that PK with different after-versions (book
    // §10.5); both records belong in the report's flat list.
    expect(entry?.report.witnesses).toHaveLength(2);
    expect(entry?.report.witnesses.map(witnessId)).toEqual([
      "members:org_001,user_001",
      "members:org_001,user_001",
    ]);
    expect(
      entry?.report.witnesses.map((w) => w.after?.["role"]).sort(),
    ).toEqual(["admin", "member"]);
  });

  it("MDD-08 (MIXED) carries both damage classes", () => {
    const entry = golden.find((g) => g.fixtureId === "MDD-08");
    expect(entry?.report.impactStatus).toBe("MIXED");
    expect(entry?.report.witnesses.map(witnessId)).toEqual([
      "users:user_002",
      "members:org_001,user_002",
    ]);
  });
});

describe("determinism: same input, 100 times, findings/witnesses unchanged", () => {
  it("assembling the same report 100 times is byte-identical", () => {
    const mdd01 = golden.find((g) => g.fixtureId === "MDD-01");
    expect(mdd01).toBeDefined();
    const first = serializeReport(mdd01?.report as MigrationDrillReport);
    for (let i = 0; i < 100; i += 1) {
      expect(serializeReport(mdd01?.report as MigrationDrillReport)).toBe(first);
    }
  });

  it("the full MDD-01 pipeline run 100 times yields identical findings/witnesses", async () => {
    const sqlite3 = await initForTest();
    const sqliteVersion = sqliteVersionOf(sqlite3).libVersion;
    const spec = getFixtureSpec("MDD-01");
    expect(spec).toBeDefined();
    if (spec === undefined) throw new Error("MDD-01 missing from manifest");
    const startedAt = "2026-12-06T00:00:00.000Z";
    const runId = "determinism-mdd-01";
    const first = await assembleReportForSql({
      result: runMigration(sqlite3, spec, spec.migrationSql, { runId }),
      spec,
      migrationSql: spec.migrationSql,
      sqliteVersion,
      runId,
      startedAt,
    });
    const firstFindings = JSON.stringify(first.findings);
    const firstWitnesses = JSON.stringify(first.witnesses);
    const firstStripped = JSON.stringify(stripTimeFields(first));
    for (let i = 1; i < 100; i += 1) {
      const next = await assembleReportForSql({
        result: runMigration(sqlite3, spec, spec.migrationSql, { runId }),
        spec,
        migrationSql: spec.migrationSql,
        sqliteVersion,
        runId,
        startedAt,
      });
      expect(
        JSON.stringify(next.findings),
        `iteration ${i}: findings differ`,
      ).toBe(firstFindings);
      expect(
        JSON.stringify(next.witnesses),
        `iteration ${i}: witnesses differ`,
      ).toBe(firstWitnesses);
      expect(
        JSON.stringify(stripTimeFields(next)),
        `iteration ${i}: report differs apart from time fields`,
      ).toBe(firstStripped);
    }
    expect(first.witnesses.map(witnessId)).toEqual([
      "users:user_001",
      "sessions:session_001",
    ]);
  }, 300000);
});

describe("fail-closed: INCOMPLETE / UNPROVABLE are explicit, never defaulted", () => {
  it("a synthetic INCOMPLETE run reports INCOMPLETE / UNPROVABLE", async () => {
    const spec = getFixtureSpec("MDD-26");
    if (spec === undefined) throw new Error("MDD-26 missing from manifest");
    const report = assembleReport({
      result: incompleteRunnerResult(),
      spec,
      migrationSha256: nodeSha256(spec.migrationSql),
      sqliteVersion: "3.54.1",
      runId: "synthetic-incomplete-1",
      startedAt: "2026-12-06T00:00:00.000Z",
    });
    expect(isMigrationDrillReport(report)).toBe(true);
    expect(report.executionStatus).toBe("INCOMPLETE");
    expect(report.impactStatus).toBe("UNPROVABLE");
    expect(report.impactStatus).not.toBe("NO_KNOWN_DAMAGE");
    expect(report.sqliteError).toBe("run cancelled by the user");
    expect(report.findings).toEqual([]);
    expect(report.witnesses).toEqual([]);
    expect(
      report.limitations.some((l) => l.includes("run incomplete")),
    ).toBe(true);
  });

  it("deriveImpactStatus: identity uncertainty forces UNPROVABLE", () => {
    const uncertain: Finding = {
      findingId: "IDENTITY_MAPPING_UNCERTAIN:users:primary-key-changed",
      kind: "IDENTITY_MAPPING_UNCERTAIN",
      severity: "high",
      table: "users",
      summary: "primary key changed; row identity cannot be trusted",
      witness: [],
    };
    const base = {
      executionStatus: "SUCCEEDED" as const,
      schemaDiff: {
        tables: [],
        tablesAdded: [],
        tablesDropped: [],
        identityUncertain: true,
        findings: [uncertain],
        complete: true,
        indexCoverage: "full" as const,
        indexDiffComplete: true,
        limitations: [],
      },
      rowDiff: {
        summary: { rowsDeleted: 0, rowsInserted: 0, rowsChanged: 0, orphanReferences: 0 },
        changes: [],
        columnValuesDropped: {},
        columnValueLosses: [],
        orphanReferences: 0,
        foreignKeyViolations: 0,
        identityUncertain: true,
        findings: [uncertain],
        complete: true,
        limitations: [],
      },
      relationships: {
        findings: [],
        foreignKeyViolations: [],
        orphanReferences: 0,
        contracts: [],
        unprovableContracts: [],
        foreignKeyCheckEmpty: true,
        foreignKeysEnabled: true,
        complete: true,
        limitations: [],
      },
      invariants: {
        findings: [],
        details: [],
        regressions: 0,
        violationsAfter: 0,
        preExistingViolations: 0,
        checkedCount: 0,
        skippedCount: 0,
        unprovableCount: 0,
        complete: true,
        limitations: [],
      },
      extraction: {
        witnesses: [],
        witnessIds: [],
        findings: [uncertain],
        minimal: true,
        preview: false,
        complete: true,
        limitations: [],
        notMinimalFindingIds: [],
      },
    };
    expect(deriveImpactStatus(base)).toBe("UNPROVABLE");
  });

  it("deriveImpactStatus: a RELATIONSHIP_UNPROVABLE note alone does not prove damage, so it fails closed", () => {
    const note: Finding = {
      findingId: "RELATIONSHIP_UNPROVABLE:sessions->users",
      kind: "IDENTITY_MAPPING_UNCERTAIN",
      severity: "high",
      table: "sessions",
      summary: "relationship cannot be proved: parent table is absent after the migration",
      witness: [],
    };
    const base = {
      executionStatus: "SUCCEEDED" as const,
      schemaDiff: {
        tables: [],
        tablesAdded: [],
        tablesDropped: ["users"],
        identityUncertain: false,
        findings: [],
        complete: true,
        indexCoverage: "full" as const,
        indexDiffComplete: true,
        limitations: [],
      },
      rowDiff: {
        summary: { rowsDeleted: 0, rowsInserted: 0, rowsChanged: 0, orphanReferences: 0 },
        changes: [],
        columnValuesDropped: {},
        columnValueLosses: [],
        orphanReferences: 0,
        foreignKeyViolations: 0,
        identityUncertain: false,
        findings: [],
        complete: true,
        limitations: [],
      },
      relationships: {
        findings: [note],
        foreignKeyViolations: [],
        orphanReferences: 0,
        contracts: [],
        unprovableContracts: [
          {
            contractIndex: 0,
            childTable: "sessions",
            childColumns: ["user_id"],
            parentTable: "users",
            parentColumns: ["id"],
            onDelete: "CASCADE" as const,
            childExists: true,
            parentExists: false,
            orphanCount: null,
            orphansBefore: 0,
            fkDefinitionPresent: null,
            unprovableReason: "parent table users is absent after the migration",
            sampleOrphans: [],
          },
        ],
        foreignKeyCheckEmpty: true,
        foreignKeysEnabled: true,
        complete: false,
        limitations: [],
      },
      invariants: {
        findings: [],
        details: [],
        regressions: 0,
        violationsAfter: 0,
        preExistingViolations: 0,
        checkedCount: 0,
        skippedCount: 0,
        unprovableCount: 0,
        complete: true,
        limitations: [],
      },
      extraction: {
        witnesses: [],
        witnessIds: [],
        findings: [note],
        minimal: true,
        preview: false,
        complete: true,
        limitations: [],
        notMinimalFindingIds: [],
      },
    };
    // No damage-proving finding, but an oracle could not be
    // completed: fail closed, do not claim NO_KNOWN_DAMAGE.
    expect(deriveImpactStatus(base)).toBe("UNPROVABLE");
  });

  it("assembleReport rejects a fixture/result mismatch and a bad hash", async () => {
    const sqlite3 = await initForTest();
    const sqliteVersion = sqliteVersionOf(sqlite3).libVersion;
    const spec = getFixtureSpec("MDD-01");
    const other = getFixtureSpec("MDD-02");
    if (spec === undefined || other === undefined) {
      throw new Error("MDD-01/MDD-02 missing from manifest");
    }
    const result = runMigration(sqlite3, spec, spec.migrationSql, {
      runId: "mismatch-check",
    });
    expect(() =>
      assembleReport({
        result,
        spec: other,
        migrationSha256: nodeSha256(spec.migrationSql),
        sqliteVersion,
      }),
    ).toThrow(/fixture mismatch/);
    expect(() =>
      assembleReport({
        result,
        spec,
        migrationSha256: "not-a-sha256",
        sqliteVersion,
      }),
    ).toThrow(/migrationSha256/);
    expect(() =>
      assembleReport({
        result,
        spec,
        migrationSha256: nodeSha256(spec.migrationSql),
        sqliteVersion: "",
      }),
    ).toThrow(/sqliteVersion/);
  }, 120000);
});

describe("hash + export", () => {
  it("sha256Hex agrees with Node crypto on the migration SQL", async () => {
    const sql = "DROP TABLE users; -- migrationdrill hash check";
    expect(await sha256Hex(sql)).toBe(nodeSha256(sql));
    expect(await sha256Hex("")).toBe(nodeSha256(""));
  });

  it("serialize/validate round-trip; download filename is stable", () => {
    const report = golden[0].report;
    const json = serializeReport(report);
    const parsed = JSON.parse(json) as unknown;
    expect(isMigrationDrillReport(parsed)).toBe(true);
    expect(validateReport(parsed).valid).toBe(true);
    expect(parsed).toEqual(report);
    const download = buildReportDownload(report);
    expect(download.filename).toBe(
      `migrationdrill-report-${report.fixtureId}-${report.runId}.json`,
    );
    expect(download.mimeType).toBe("application/json");
    expect(download.json).toBe(json);
    expect(reportFilename(report)).toBe(download.filename);
  });

  it("the validator rejects tampered reports", () => {
    const good: MigrationDrillReport = {
      schemaVersion: REPORT_SCHEMA_VERSION,
      runId: "tamper-check",
      fixtureId: "MDD-01",
      sqliteVersion: "3.54.1",
      migrationSha256: nodeSha256("DROP TABLE users;"),
      startedAt: "2026-12-06T00:00:00.000Z",
      durationMs: 3,
      executionStatus: "SUCCEEDED",
      sqliteError: null,
      transactionOpenAfterError: false,
      impactStatus: "NO_KNOWN_DAMAGE",
      tableDiffs: [],
      rowDiffSummary: { rowsDeleted: 0, rowsInserted: 0, rowsChanged: 0, orphanReferences: 0 },
      relationshipFindings: [],
      constraintFindings: [],
      findings: [],
      witnesses: [],
      limitations: [SYNTHETIC_PREVIEW_DISCLAIMER],
    };
    expect(validateReport(good).valid).toBe(true);
    expect(
      validateReport({ ...good, impactStatus: "SAFE" }).valid,
    ).toBe(false);
    expect(
      validateReport({ ...good, migrationSha256: "xyz" }).valid,
    ).toBe(false);
    expect(
      validateReport({ ...good, extraField: true }).valid,
    ).toBe(false);
    expect(
      validateReport({ ...good, limitations: [] }).valid,
    ).toBe(false);
    expect(
      validateReport({ ...good, startedAt: "not-a-date" }).valid,
    ).toBe(false);
    expect(() =>
      buildReportDownload({ ...good, impactStatus: "SAFE" } as unknown as MigrationDrillReport),
    ).toThrow(/refusing to export an invalid report/);
  });

  it("migration SQL is a separate download, never inside the report JSON", () => {
    const sql = "DROP TABLE users;";
    const download = buildMigrationSqlDownload(sql, "MDD-01", "run-1");
    expect(download.filename).toBe("migrationdrill-sql-MDD-01-run-1.sql");
    expect(download.sql).toBe(sql);
    expect(download.mimeType).toBe("text/plain");
  });

  it("downloadReport requires a browser DOM and throws in Node", () => {
    expect(() => downloadReport(golden[0].report)).toThrow(
      /requires a browser DOM/,
    );
  });
});

describe("report structure: the two status axes stay independent", () => {
  it("SUCCEEDED SQL can still report DATA_LOSS (book §12.1)", () => {
    const mdd01 = golden.find((g) => g.fixtureId === "MDD-01");
    expect(mdd01?.report.executionStatus).toBe("SUCCEEDED");
    expect(mdd01?.report.impactStatus).toBe("DATA_LOSS");
  });

  it("FAILED SQL can still report NO_KNOWN_DAMAGE (committed state judged)", () => {
    const mdd26 = golden.find((g) => g.fixtureId === "MDD-26");
    expect(mdd26?.report.executionStatus).toBe("FAILED");
    expect(mdd26?.report.impactStatus).toBe("NO_KNOWN_DAMAGE");
  });
});
