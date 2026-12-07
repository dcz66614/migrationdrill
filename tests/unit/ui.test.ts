// P041-T011 UI tests — pure-module tests for the UI layer.
//
// The UI components themselves are exercised in a real browser by
// the evidence capture script (evidence/ui/capture.mjs) and by T012
// Playwright E2E; this file covers what can be asserted without a
// DOM: the dangerous-SQL entry-point detector, gallery filtering,
// graph model derivation, result helpers, the fail-closed cancelled
// report, and the wording guard (no "production safety" language
// anywhere in the UI source).

import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { detectDangerousSql } from "../../src/ui/dangerous-sql";
import {
  countByFilter,
  filterFixtures,
  fixtureRiskClass,
} from "../../src/ui/fixture-filter";
import { buildGraphModel, tableStatus } from "../../src/ui/graph-model";
import {
  groupFindingsByKind,
  impactNote,
  witnessDisplayId,
} from "../../src/ui/result-helpers";
import { buildIncompleteReport } from "../../src/app/cancelled-report";
import {
  isMigrationDrillReport,
  SYNTHETIC_PREVIEW_DISCLAIMER,
  type FixtureSpec,
  type Finding,
  type MigrationDrillReport,
} from "../../src/core/types";
import { FORMAL_FIXTURES } from "../../src/fixtures/manifest";

function fakeSpec(overrides: Partial<FixtureSpec> = {}): FixtureSpec {
  return {
    fixtureId: "MDD-99",
    title: "Test fixture",
    family: "cascade",
    schemaSql: "CREATE TABLE users (id TEXT PRIMARY KEY);",
    seedSql: "",
    migrationSql: "SELECT 1;",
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
    invariants: [],
    expectedExecution: "SUCCEEDED",
    expectedImpact: "NO_KNOWN_DAMAGE",
    expectedWitnessIds: [],
    ...overrides,
  };
}

function fakeFinding(overrides: Partial<Finding> = {}): Finding {
  return {
    findingId: "F-01",
    kind: "ROW_DELETED",
    severity: "high",
    table: "sessions",
    summary: "A session row was deleted.",
    witness: [{ table: "sessions", pk: { id: "session_001" } }],
    ...overrides,
  };
}

function fakeReport(overrides: Partial<MigrationDrillReport> = {}): MigrationDrillReport {
  return {
    schemaVersion: "migrationdrill.report/v1",
    runId: "run-1",
    fixtureId: "MDD-99",
    sqliteVersion: "3.54.1",
    migrationSha256: "0".repeat(64),
    startedAt: "2026-12-06T00:00:00.000Z",
    durationMs: 12,
    executionStatus: "SUCCEEDED",
    sqliteError: null,
    transactionOpenAfterError: false,
    impactStatus: "DATA_LOSS",
    tableDiffs: [
      { table: "users", change: "TABLE_UNCHANGED", columnsAdded: [], columnsRemoved: [] },
      { table: "sessions", change: "TABLE_CHANGED", columnsAdded: [], columnsRemoved: [] },
    ],
    rowDiffSummary: {
      rowsDeleted: 1,
      rowsInserted: 0,
      rowsChanged: 0,
      orphanReferences: 0,
    },
    relationshipFindings: [],
    constraintFindings: [],
    findings: [fakeFinding()],
    witnesses: [{ table: "sessions", pk: { id: "session_001" } }],
    limitations: [SYNTHETIC_PREVIEW_DISCLAIMER],
    ...overrides,
  };
}

// --- Dangerous SQL detector ------------------------------------------------

describe("detectDangerousSql", () => {
  it("flags ATTACH / DETACH as first keyword", () => {
    expect(detectDangerousSql("ATTACH 'x.db' AS x;").map((d) => d.rule)).toEqual([
      "ATTACH",
    ]);
    expect(detectDangerousSql("DETACH x;").map((d) => d.rule)).toEqual([
      "DETACH",
    ]);
  });

  it("flags load_extension, VACUUM INTO and writable_schema", () => {
    expect(
      detectDangerousSql("SELECT load_extension('x');").map((d) => d.rule),
    ).toEqual(["LOAD_EXTENSION"]);
    expect(
      detectDangerousSql("VACUUM INTO 'x.db';").map((d) => d.rule),
    ).toEqual(["VACUUM_INTO"]);
    expect(
      detectDangerousSql("PRAGMA writable_schema = ON;").map((d) => d.rule),
    ).toEqual(["WRITABLE_SCHEMA"]);
  });

  it("flags quoted pragma names, non-1 truthy values and double-quoted paths (FIX-R1, T013 P1-1/P2-7)", () => {
    const flagged = (sql: string): string[] =>
      detectDangerousSql(sql).map((d) => d.rule);
    expect(flagged('PRAGMA "writable_schema"=ON;')).toEqual([
      "WRITABLE_SCHEMA",
    ]);
    expect(flagged("PRAGMA [writable_schema]=ON;")).toEqual([
      "WRITABLE_SCHEMA",
    ]);
    expect(flagged("PRAGMA `writable_schema`=ON;")).toEqual([
      "WRITABLE_SCHEMA",
    ]);
    expect(flagged('PRAGMA main."writable_schema"=ON;')).toEqual([
      "WRITABLE_SCHEMA",
    ]);
    expect(flagged("PRAGMA writable_schema=2;")).toEqual([
      "WRITABLE_SCHEMA",
    ]);
    expect(flagged("PRAGMA writable_schema=0x1;")).toEqual([
      "WRITABLE_SCHEMA",
    ]);
    expect(flagged('PRAGMA temp_store_directory="/tmp";')).toEqual([
      "PRAGMA_FILE_PATH",
    ]);
    expect(flagged("PRAGMA temp_store_directory='/tmp';")).toEqual([
      "PRAGMA_FILE_PATH",
    ]);
    expect(
      flagged(
        "CREATE TRIGGER trg AFTER INSERT ON t BEGIN SELECT load_extension('./e.so'); END;",
      ),
    ).toEqual(["LOAD_EXTENSION"]);
  });

  it("flags quoted load_extension calls (FIX-R2-01, GPT R2 P2-R2-01)", () => {
    // Same variant sweep as the runner (tests/integration/
    // sql-runner.test.ts): Worker and UI must judge identically.
    const flagged = (sql: string): string[] =>
      detectDangerousSql(sql).map((d) => d.rule);
    expect(flagged("SELECT \"load_extension\"('./e.so');")).toEqual([
      "LOAD_EXTENSION",
    ]);
    expect(flagged("SELECT `load_extension`('./e.so');")).toEqual([
      "LOAD_EXTENSION",
    ]);
    expect(flagged("SELECT [load_extension]('./e.so');")).toEqual([
      "LOAD_EXTENSION",
    ]);
    expect(flagged("SELECT \"LOAD_EXTENSION\"('./e.so');")).toEqual([
      "LOAD_EXTENSION",
    ]);
    expect(flagged("SELECT \"load_extension\" ('./e.so');")).toEqual([
      "LOAD_EXTENSION",
    ]);
    expect(
      flagged(
        "CREATE TRIGGER trg AFTER INSERT ON t BEGIN SELECT \"load_extension\"('./e.so'); END;",
      ),
    ).toEqual(["LOAD_EXTENSION"]);
  });

  it("still allows falsy / bare-read / foreign_keys / string-keyword forms (FIX-R1)", () => {
    expect(detectDangerousSql("PRAGMA writable_schema = 0;")).toEqual([]);
    expect(detectDangerousSql("PRAGMA writable_schema = OFF;")).toEqual([]);
    expect(detectDangerousSql("PRAGMA writable_schema;")).toEqual([]);
    expect(detectDangerousSql("PRAGMA foreign_keys=ON;")).toEqual([]);
    expect(detectDangerousSql("INSERT INTO t VALUES ('ATTACH');")).toEqual(
      [],
    );
  });

  it("flags ATTACH / DETACH glued to parens, quotes and comments (FIX-FR1-02, P1-R1-02)", () => {
    // Same variant sweep as the runner (tests/integration/
    // sql-runner.test.ts): Worker and UI must judge identically.
    const flagged = (sql: string): string[] =>
      detectDangerousSql(sql).map((d) => d.rule);
    expect(flagged("ATTACH(':memory:') AS auxiliary;")).toEqual([
      "ATTACH",
    ]);
    expect(flagged("ATTACH (':memory:') AS auxiliary;")).toEqual([
      "ATTACH",
    ]);
    expect(flagged("attach(':memory:') AS auxiliary;")).toEqual([
      "ATTACH",
    ]);
    expect(flagged("Attach(':memory:') AS auxiliary;")).toEqual([
      "ATTACH",
    ]);
    expect(flagged("  ATTACH(':memory:') AS auxiliary;")).toEqual([
      "ATTACH",
    ]);
    expect(flagged("\tATTACH(':memory:') AS auxiliary;")).toEqual([
      "ATTACH",
    ]);
    expect(flagged("\nATTACH(':memory:') AS auxiliary;")).toEqual([
      "ATTACH",
    ]);
    expect(
      flagged("-- leading comment\nATTACH(':memory:') AS auxiliary;"),
    ).toEqual(["ATTACH"]);
    expect(
      flagged("/* leading comment */ ATTACH(':memory:') AS auxiliary;"),
    ).toEqual(["ATTACH"]);
    expect(flagged('ATTACH ":memory:" AS auxiliary;')).toEqual([
      "ATTACH",
    ]);
    expect(flagged("ATTACH `x.db` AS aux;")).toEqual(["ATTACH"]);
    expect(flagged("ATTACH [x.db] AS aux;")).toEqual(["ATTACH"]);
    expect(flagged("DETACH('aux');")).toEqual(["DETACH"]);
    expect(flagged("DETACH x;")).toEqual(["DETACH"]);
    expect(flagged("detach x;")).toEqual(["DETACH"]);
    expect(flagged("VACUUM main INTO 'x.db';")).toEqual(["VACUUM_INTO"]);
    expect(flagged("vacuum into 'x.db';")).toEqual(["VACUUM_INTO"]);
    expect(flagged("SELECT load_extension ('./x.so');")).toEqual([
      "LOAD_EXTENSION",
    ]);
  });

  it("still allows bare VACUUM, attach-substring identifiers and keywords in strings/comments (FIX-FR1-02)", () => {
    expect(detectDangerousSql("VACUUM;")).toEqual([]);
    expect(detectDangerousSql("VACUUM main;")).toEqual([]);
    expect(
      detectDangerousSql(
        "CREATE TABLE attached_items (id TEXT PRIMARY KEY); INSERT INTO attached_items VALUES ('a');",
      ),
    ).toEqual([]);
    expect(detectDangerousSql("SELECT 'ATTACH';")).toEqual([]);
    expect(
      detectDangerousSql("-- comment with ATTACH(':memory:')\nSELECT 1;"),
    ).toEqual([]);
    expect(
      detectDangerousSql("/* ATTACH(':memory:') */ SELECT 1;"),
    ).toEqual([]);
    expect(detectDangerousSql("SELECT 'attach(''x'')';")).toEqual([]);
    // The validator must not fire on the malformed form either —
    // no INTO, so SQLite itself rejects it at execution (runner test).
    expect(detectDangerousSql("VACUUM('x');")).toEqual([]);
  });

  it("does not flag keywords inside string literals or comments", () => {
    expect(
      detectDangerousSql(
        "INSERT INTO t VALUES ('ATTACH'); -- DETACH here\n/* load_extension('x') */ SELECT 1;",
      ),
    ).toEqual([]);
  });

  it("allows quoted load_extension names without a call (FIX-R2-01)", () => {
    // A quoted load_extension with no `(` after it is a name, not a
    // call; a quoted call inside a string literal or a comment is
    // not a call either — same cases as the runner.
    expect(detectDangerousSql("SELECT 'x' AS \"load_extension\";")).toEqual(
      [],
    );
    expect(detectDangerousSql("SELECT \"load_extension\" FROM t;")).toEqual(
      [],
    );
    expect(
      detectDangerousSql("SELECT '\"load_extension\"(''x'')';"),
    ).toEqual([]);
    expect(
      detectDangerousSql("/* \"load_extension\"('x') */ SELECT 1;"),
    ).toEqual([]);
    expect(
      detectDangerousSql("-- \"load_extension\"('x')\nSELECT 1;"),
    ).toEqual([]);
  });

  it("passes clean migration SQL", () => {
    expect(
      detectDangerousSql("DROP TABLE users; CREATE TABLE t (id TEXT PRIMARY KEY);"),
    ).toEqual([]);
  });

  it("reports the 1-based statement index", () => {
    const found = detectDangerousSql("SELECT 1; ATTACH 'x.db' AS x;");
    expect(found).toHaveLength(1);
    expect(found[0].statementIndex).toBe(2);
  });
});

// --- Gallery filtering -----------------------------------------------------

describe("gallery filtering", () => {
  it("browses exactly the 30 formal scenarios", () => {
    expect(FORMAL_FIXTURES).toHaveLength(30);
    const ids = FORMAL_FIXTURES.map((s) => s.fixtureId);
    expect(new Set(ids).size).toBe(30);
    expect(ids[0]).toBe("MDD-01");
    expect(ids[29]).toBe("MDD-30");
  });

  it("classifies NO_KNOWN_DAMAGE as safe control, anything else as risk", () => {
    expect(fixtureRiskClass(fakeSpec())).toBe("safe");
    expect(
      fixtureRiskClass(fakeSpec({ expectedImpact: "DATA_LOSS" })),
    ).toBe("risk");
  });

  it("filters by risk / safe / failed and searches by id and title", () => {
    const counts = countByFilter(FORMAL_FIXTURES);
    expect(counts.all).toBe(30);
    expect(counts.risk + counts.safe).toBe(30);
    expect(counts.safe).toBeGreaterThan(0);
    expect(counts.risk).toBeGreaterThan(0);
    expect(
      filterFixtures(FORMAL_FIXTURES, "MDD-01", "all"),
    ).toHaveLength(1);
    expect(
      filterFixtures(FORMAL_FIXTURES, "cascade", "all").every(
        (s) => s.title.toLowerCase().includes("cascade") || s.family === "cascade",
      ),
    ).toBe(true);
    expect(
      filterFixtures(FORMAL_FIXTURES, "", "failed").every(
        (s) => s.expectedExecution === "FAILED",
      ),
    ).toBe(true);
    expect(filterFixtures(FORMAL_FIXTURES, "zzz-no-such-title", "all")).toEqual([]);
  });
});

// --- Graph model -----------------------------------------------------------

describe("graph model", () => {
  it("places parents in column 0 and children in a later column", () => {
    const model = buildGraphModel(fakeSpec(), null);
    const byTable = new Map(model.nodes.map((n) => [n.table, n]));
    expect(byTable.get("users")?.column).toBe(0);
    expect((byTable.get("sessions")?.column ?? 0)).toBeGreaterThan(0);
    expect(model.edges).toHaveLength(1);
    expect(model.edges[0].onDelete).toBe("CASCADE");
    expect(model.edges[0].broken).toBe(false);
  });

  it("colours dropped / affected tables from the report", () => {
    const report = fakeReport({
      tableDiffs: [
        { table: "users", change: "TABLE_DROPPED", columnsAdded: [], columnsRemoved: [] },
        { table: "sessions", change: "TABLE_CHANGED", columnsAdded: [], columnsRemoved: [] },
      ],
    });
    expect(tableStatus("users", report)).toBe("dropped");
    expect(tableStatus("sessions", report)).toBe("affected");
    expect(tableStatus("missing", report)).toBe("unchanged");
    expect(tableStatus("users", null)).toBe("unchanged");
  });
});

// --- Result helpers --------------------------------------------------------

describe("result helpers", () => {
  it("groups findings by kind and formats witness ids", () => {
    const findings = [
      fakeFinding({ findingId: "F-01" }),
      fakeFinding({ findingId: "F-02", kind: "ORPHAN_REFERENCE", table: "sessions" }),
      fakeFinding({ findingId: "F-03", table: "users" }),
    ];
    const groups = groupFindingsByKind(findings);
    expect(groups.map((g) => g.kind)).toEqual([
      "ROW_DELETED",
      "ORPHAN_REFERENCE",
    ]);
    expect(witnessDisplayId({ table: "users", pk: { id: "user_001" } })).toBe(
      'users:{"id":"user_001"}',
    );
  });

  it("never describes NO_KNOWN_DAMAGE as safe", () => {
    const note = impactNote("NO_KNOWN_DAMAGE");
    expect(note.toLowerCase()).not.toMatch(/\bsafe\b/);
    expect(note).toContain("not a safety verdict");
  });
});

// --- Cancelled / failed runs fail closed -----------------------------------

describe("buildIncompleteReport", () => {
  it("is a valid report/v1 with INCOMPLETE / UNPROVABLE", async () => {
    const report = await buildIncompleteReport({
      runId: "run-cancel-1",
      fixtureId: "MDD-01",
      migrationSql: "DROP TABLE users;",
      sqliteVersion: "3.54.1",
      reason: "cancelled by user",
      sqliteError: "Run cancelled by user.",
    });
    expect(isMigrationDrillReport(report)).toBe(true);
    expect(report.executionStatus).toBe("INCOMPLETE");
    expect(report.impactStatus).toBe("UNPROVABLE");
    expect(report.limitations).toContain(SYNTHETIC_PREVIEW_DISCLAIMER);
    expect(report.migrationSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(report)).not.toContain("DROP TABLE users");
  });
});

// --- Wording guard ---------------------------------------------------------

describe("UI wording guard", () => {
  it("no 'production safety' wording in UI/app source", () => {
    const dirs = ["src/ui", "src/app"];
    const banned = [/生产安全/, /production safe/i, /\bSAFE\b/];
    for (const dir of dirs) {
      for (const file of readdirSync(join(process.cwd(), dir))) {
        if (!/\.(tsx?|css)$/.test(file)) continue;
        const text = readFileSync(join(process.cwd(), dir, file), "utf8");
        for (const pattern of banned) {
          expect(
            text,
            `${dir}/${file} must not contain ${pattern}`,
          ).not.toMatch(pattern);
        }
      }
    }
  });

  it("the fixed disclaimer string is used by the app", () => {
    const app = readFileSync(
      join(process.cwd(), "src/app/App.tsx"),
      "utf8",
    );
    expect(app).toContain("SYNTHETIC_PREVIEW_DISCLAIMER");
    const summary = readFileSync(
      join(process.cwd(), "src/ui/ResultSummary.tsx"),
      "utf8",
    );
    expect(summary).toContain("SYNTHETIC_PREVIEW_DISCLAIMER");
  });

  it("ResultSummary shows an uncommitted-state note for a successful run that left a transaction open (FIX-FR1-04, P2-R1-04)", () => {
    const summary = readFileSync(
      join(process.cwd(), "src/ui/ResultSummary.tsx"),
      "utf8",
    );
    const flat = summary.replace(/\s+/g, " ");
    expect(flat).toContain(
      '{props.report.executionStatus === "SUCCEEDED" && ' +
      '!props.report.transactionOpenAfterError && ' +
      'props.report.limitations.some((entry) => entry.startsWith("uncommitted:")) && ( ' +
      '<p role="note" className="alert"> The migration succeeded but left an explicit ' +
      'transaction open (no COMMIT); it was rolled back during cleanup. The counts and ' +
      'diffs above show committed state — the uncommitted changes were not persisted. </p>',
    );
  });
});
