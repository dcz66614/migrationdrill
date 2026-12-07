// P041-T002 contract tests — frozen types vs IMPLEMENTATION_PLAN.md §6 and
// PROJECT_BOOK.md §11. Covers: every type constructible, illegal values
// rejected, both status enums complete and independent, report schema
// fields complete.
import { describe, expect, it } from "vitest";
import {
  EXECUTION_STATUSES,
  FINDING_KINDS,
  FINDING_SEVERITIES,
  FIXTURE_FAMILIES,
  IMPACT_STATUSES,
  INVARIANT_KINDS,
  MAX_ROWS,
  MAX_SQL_BYTES,
  REPORT_SCHEMA_VERSION,
  RUN_TIMEOUT_MS,
  SYNTHETIC_PREVIEW_DISCLAIMER,
  isExecutionStatus,
  isFinding,
  isFindingKind,
  isFindingSeverity,
  isFixtureFamily,
  isFixtureSpec,
  isImpactStatus,
  isMigrationDrillReport,
  isWitnessRecord,
  type ExecutionStatus,
  type Finding,
  type FixtureSpec,
  type ImpactStatus,
  type MigrationDrillReport,
  type WitnessRecord,
} from "../../src/core/types";
import {
  RUN_LIMITS,
  isRunCancel,
  isRunRequest,
  isRunResponse,
  type RunCancel,
  type RunRequest,
  type RunResponse,
} from "../../src/worker/protocol";

// --- Valid fixtures shared by the tests ------------------------------------

function validWitness(): WitnessRecord {
  return {
    table: "users",
    pk: { id: "user_001" },
    before: { id: "user_001", email: "demo@example.invalid" },
  };
}

function validFinding(): Finding {
  return {
    findingId: "F-01",
    kind: "TABLE_DATA_DROPPED",
    severity: "critical",
    table: "users",
    summary: "Parent table dropped with 1 row.",
    beforeCount: 1,
    afterCount: 0,
    witness: [validWitness()],
  };
}

function validFixtureSpec(): FixtureSpec {
  return {
    fixtureId: "MDD-01",
    title: "Parent table drop cascades to child rows",
    family: "cascade",
    schemaSql: "CREATE TABLE users (id TEXT PRIMARY KEY);",
    seedSql: "INSERT INTO users VALUES ('user_001');",
    migrationSql: "DROP TABLE users;",
    primaryKeys: { users: ["id"], sessions: ["id"] },
    relationshipContracts: [
      {
        childTable: "sessions",
        childColumns: ["user_id"],
        parentTable: "users",
        parentColumns: ["id"],
        onDelete: "CASCADE",
      },
    ],
    invariants: [
      {
        invariantId: "INV-01",
        kind: "UNIQUE",
        table: "users",
        columns: ["email"],
        description: "users.email is unique.",
      },
    ],
    expectedExecution: "SUCCEEDED",
    expectedImpact: "DATA_LOSS",
    expectedWitnessIds: ["users:user_001"],
  };
}

function validReport(): MigrationDrillReport {
  return {
    schemaVersion: "migrationdrill.report/v1",
    runId: "run-001",
    fixtureId: "MDD-01",
    sqliteVersion: "3.50.4",
    migrationSha256: "a".repeat(64),
    startedAt: "2026-12-06T21:00:00.000Z",
    durationMs: 42,
    executionStatus: "SUCCEEDED",
    sqliteError: null,
    transactionOpenAfterError: false,
    impactStatus: "DATA_LOSS",
    tableDiffs: [
      {
        table: "users",
        change: "TABLE_DROPPED",
        columnsAdded: [],
        columnsRemoved: ["id", "email"],
      },
    ],
    rowDiffSummary: {
      rowsDeleted: 2,
      rowsInserted: 0,
      rowsChanged: 0,
      orphanReferences: 0,
    },
    relationshipFindings: [],
    constraintFindings: [],
    findings: [validFinding()],
    witnesses: [validWitness()],
    limitations: [SYNTHETIC_PREVIEW_DISCLAIMER],
  };
}

function validRunRequest(): RunRequest {
  return {
    type: "RUN",
    runId: "run-001",
    fixtureId: "MDD-01",
    migrationSql: "DROP TABLE users;",
    limits: { maxSqlBytes: 262144, maxRows: 2000, timeoutMs: 5000 },
  };
}

function validRunResponse(): RunResponse {
  return {
    type: "RESULT",
    runId: "run-001",
    sqliteVersion: "3.50.4",
    executionStatus: "SUCCEEDED",
    impactStatus: "DATA_LOSS",
    transactionOpenAfterError: false,
    findings: [validFinding()],
    report: validReport(),
  };
}

// --- Enum completeness (plan §6, book §6.1/§11.3) -------------------------

describe("status enums are complete and independent", () => {
  it("execution axis has exactly SUCCEEDED / FAILED / INCOMPLETE", () => {
    expect([...EXECUTION_STATUSES].sort()).toEqual([
      "FAILED",
      "INCOMPLETE",
      "SUCCEEDED",
    ]);
  });

  it("impact axis has exactly the six frozen values", () => {
    expect([...IMPACT_STATUSES].sort()).toEqual([
      "CONSTRAINT_REGRESSION",
      "DATA_LOSS",
      "MIXED",
      "NO_KNOWN_DAMAGE",
      "RELATIONSHIP_BREAK",
      "UNPROVABLE",
    ]);
  });

  it("the two axes are independent: no shared value, INCOMPLETE/UNPROVABLE present", () => {
    const overlap = EXECUTION_STATUSES.filter((s) =>
      (IMPACT_STATUSES as readonly string[]).includes(s),
    );
    expect(overlap).toEqual([]);
    expect(EXECUTION_STATUSES).toContain("INCOMPLETE");
    expect(IMPACT_STATUSES).toContain("UNPROVABLE");
    // Every cross product is type-legal: execution says whether SQL ran,
    // impact says what happened to the data.
    const pairs: Array<[ExecutionStatus, ImpactStatus]> = [
      ["SUCCEEDED", "NO_KNOWN_DAMAGE"],
      ["SUCCEEDED", "DATA_LOSS"],
      ["FAILED", "DATA_LOSS"],
      ["FAILED", "MIXED"],
      ["INCOMPLETE", "UNPROVABLE"],
    ];
    for (const [executionStatus, impactStatus] of pairs) {
      const report = validReport();
      report.executionStatus = executionStatus;
      report.impactStatus = impactStatus;
      expect(isMigrationDrillReport(report)).toBe(true);
    }
  });

  it("finding kinds are exactly the eight frozen kinds", () => {
    expect([...FINDING_KINDS].sort()).toEqual([
      "COLUMN_VALUE_DROPPED",
      "IDENTITY_MAPPING_UNCERTAIN",
      "INVARIANT_FAILED",
      "ORPHAN_REFERENCE",
      "ROW_DELETED",
      "ROW_VALUE_CHANGED",
      "TABLE_DATA_DROPPED",
      "UNIQUE_VIOLATION",
    ]);
  });

  it("fixture families are exactly the five frozen families", () => {
    expect([...FIXTURE_FAMILIES].sort()).toEqual([
      "cascade",
      "constraints",
      "many_to_many",
      "rebuild",
      "transactions",
    ]);
  });

  it("severities and invariant kinds are frozen", () => {
    expect([...FINDING_SEVERITIES].sort()).toEqual([
      "critical",
      "high",
      "info",
      "medium",
    ]);
    expect([...INVARIANT_KINDS].sort()).toEqual([
      "CHECK",
      "NOT_NULL",
      "UNIQUE",
    ]);
  });
});

// --- All types constructible ------------------------------------------------

describe("all contract types are constructible", () => {
  it("FixtureSpec (plan §6.1 / book §11.1)", () => {
    const spec = validFixtureSpec();
    expect(isFixtureSpec(spec)).toBe(true);
    // Every family and both expectedExecution values are constructible.
    for (const family of FIXTURE_FAMILIES) {
      expect(isFixtureSpec({ ...spec, family })).toBe(true);
    }
    for (const expectedExecution of ["SUCCEEDED", "FAILED"] as const) {
      expect(isFixtureSpec({ ...spec, expectedExecution })).toBe(true);
    }
  });

  it("every Finding kind is constructible", () => {
    for (const kind of FINDING_KINDS) {
      const finding: Finding = { ...validFinding(), kind };
      expect(isFinding(finding)).toBe(true);
    }
  });

  it("WitnessRecord with before/after (book §10.5 value-changed rule)", () => {
    const witness: WitnessRecord = {
      table: "users",
      pk: { id: "user_001" },
      before: { id: "user_001", email: "old@example.invalid" },
      after: { id: "user_001", email: "new@example.invalid" },
    };
    expect(isWitnessRecord(witness)).toBe(true);
    // Composite PK is expressible as an ordered tuple object.
    const composite: WitnessRecord = {
      table: "members",
      pk: { org_id: "org_001", user_id: "user_001" },
    };
    expect(isWitnessRecord(composite)).toBe(true);
  });

  it("MigrationDrillReport (book §11.4, §12.1 sample shape)", () => {
    expect(isMigrationDrillReport(validReport())).toBe(true);
    expect(REPORT_SCHEMA_VERSION).toBe("migrationdrill.report/v1");
    const failed = validReport();
    failed.executionStatus = "FAILED";
    failed.sqliteError = "no such table: missing_source";
    failed.transactionOpenAfterError = true;
    failed.impactStatus = "MIXED";
    expect(isMigrationDrillReport(failed)).toBe(true);
  });

  it("Worker messages (plan §6.2 / book §11.2)", () => {
    expect(isRunRequest(validRunRequest())).toBe(true);
    const cancel: RunCancel = { type: "CANCEL", runId: "run-001" };
    expect(isRunCancel(cancel)).toBe(true);
    expect(isRunResponse(validRunResponse())).toBe(true);
  });

  it("frozen resource limits are the spec literals", () => {
    expect(RUN_LIMITS).toEqual({
      maxSqlBytes: 262144,
      maxRows: 2000,
      timeoutMs: 5000,
    });
    expect(MAX_SQL_BYTES).toBe(262144);
    expect(MAX_ROWS).toBe(2000);
    expect(RUN_TIMEOUT_MS).toBe(5000);
  });
});

// --- Illegal values rejected ------------------------------------------------

describe("illegal values are rejected", () => {
  it("unknown status / kind / family / severity values", () => {
    expect(isExecutionStatus("SUCCESS")).toBe(false);
    expect(isExecutionStatus("safe")).toBe(false);
    expect(isExecutionStatus(undefined)).toBe(false);
    expect(isImpactStatus("SAFE")).toBe(false);
    expect(isImpactStatus("NO_DAMAGE")).toBe(false);
    expect(isImpactStatus("DATA_LOSS ")).toBe(false);
    expect(isFindingKind("ROW_INSERTED")).toBe(false);
    expect(isFindingKind("TABLE_DROPPED")).toBe(false);
    expect(isFixtureFamily("cascade_delete")).toBe(false);
    expect(isFindingSeverity("fatal")).toBe(false);
  });

  it("RunRequest with wrong limits or empty ids", () => {
    expect(
      isRunRequest({
        ...validRunRequest(),
        limits: { maxSqlBytes: 1024, maxRows: 2000, timeoutMs: 5000 },
      }),
    ).toBe(false);
    expect(
      isRunRequest({
        ...validRunRequest(),
        limits: { maxSqlBytes: 262144, maxRows: 2000, timeoutMs: 9999 },
      }),
    ).toBe(false);
    expect(isRunRequest({ ...validRunRequest(), runId: "" })).toBe(false);
    expect(isRunRequest({ ...validRunRequest(), fixtureId: "" })).toBe(false);
    expect(isRunRequest({ ...validRunRequest(), type: "START" })).toBe(false);
    expect(isRunRequest(null)).toBe(false);
    expect(isRunCancel({ type: "CANCEL", runId: "" })).toBe(false);
    expect(isRunCancel({ type: "CANCEL" })).toBe(false);
  });

  it("RunResponse with an illegal status or a malformed report", () => {
    expect(
      isRunResponse({ ...validRunResponse(), impactStatus: "SAFE" }),
    ).toBe(false);
    expect(
      isRunResponse({ ...validRunResponse(), executionStatus: "DONE" }),
    ).toBe(false);
    expect(
      isRunResponse({
        ...validRunResponse(),
        report: { ...validReport(), schemaVersion: "migrationdrill.report/v2" },
      }),
    ).toBe(false);
    expect(isRunResponse({ ...validRunResponse(), type: "DONE" })).toBe(false);
  });

  it("FixtureSpec with illegal family / expectedExecution / bad PK map", () => {
    expect(isFixtureSpec({ ...validFixtureSpec(), family: "joins" })).toBe(
      false,
    );
    expect(
      isFixtureSpec({ ...validFixtureSpec(), expectedExecution: "INCOMPLETE" }),
    ).toBe(false);
    expect(
      isFixtureSpec({
        ...validFixtureSpec(),
        primaryKeys: { users: "id" },
      }),
    ).toBe(false);
    expect(
      isFixtureSpec({
        ...validFixtureSpec(),
        relationshipContracts: [
          { ...validFixtureSpec().relationshipContracts[0], onDelete: "DROP" },
        ],
      }),
    ).toBe(false);
    expect(
      isFixtureSpec({
        ...validFixtureSpec(),
        invariants: [
          {
            invariantId: "INV-01",
            kind: "RANGE",
            table: "users",
            columns: ["age"],
            description: "age in range",
          },
        ],
      }),
    ).toBe(false);
  });

  it("Finding with illegal kind / severity / malformed witness", () => {
    expect(isFinding({ ...validFinding(), kind: "DATA_LOSS" })).toBe(false);
    expect(isFinding({ ...validFinding(), severity: "low" })).toBe(false);
    expect(
      isFinding({
        ...validFinding(),
        witness: [{ table: "users", pk: { id: ["user_001"] } }],
      }),
    ).toBe(false);
    expect(isFinding({ ...validFinding(), witness: "user_001" })).toBe(false);
  });
});

// --- Report schema field completeness (book §11.4) --------------------------

describe("report schema fields are complete", () => {
  const requiredFields = [
    "schemaVersion",
    "runId",
    "fixtureId",
    "sqliteVersion",
    "migrationSha256",
    "startedAt",
    "durationMs",
    "executionStatus",
    "sqliteError",
    "transactionOpenAfterError",
    "impactStatus",
    "tableDiffs",
    "rowDiffSummary",
    "relationshipFindings",
    "constraintFindings",
    "findings",
    "witnesses",
    "limitations",
  ] as const;

  it("a valid report carries all 18 frozen fields", () => {
    const report = validReport();
    for (const field of requiredFields) {
      expect(report).toHaveProperty(field);
    }
    expect(Object.keys(report).sort()).toEqual([...requiredFields].sort());
  });

  it("dropping any single required field invalidates the report", () => {
    for (const field of requiredFields) {
      const broken = { ...validReport() } as Record<string, unknown>;
      delete broken[field];
      expect(isMigrationDrillReport(broken)).toBe(false);
    }
  });

  it("wrong schemaVersion or wrong status values invalidate the report", () => {
    expect(
      isMigrationDrillReport({
        ...validReport(),
        schemaVersion: "migrationdrill.report/v1.0",
      }),
    ).toBe(false);
    expect(
      isMigrationDrillReport({ ...validReport(), executionStatus: "OK" }),
    ).toBe(false);
    expect(
      isMigrationDrillReport({ ...validReport(), impactStatus: "NONE" }),
    ).toBe(false);
    expect(
      isMigrationDrillReport({ ...validReport(), sqliteError: 42 }),
    ).toBe(false);
    expect(
      isMigrationDrillReport({
        ...validReport(),
        rowDiffSummary: {
          rowsDeleted: 1,
          rowsInserted: 0,
          rowsChanged: 0,
        },
      }),
    ).toBe(false);
  });
});
