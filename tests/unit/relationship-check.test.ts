// P041-T008 — relationship oracle tests (vitest, node).
//
// Two layers:
//   1. Unit tests over synthetic runner results: contract orphans
//      with the FK definition present, FK definition removed /
//      retargeted (contract oracle still fires), foreign_key_check
//      violations with a clean contract (MDD-24 shape), FK
//      enforcement off (MDD-07 axis), unprovable contracts
//      (orphanCount null), incomplete captures, determinism.
//   2. Golden对照: all 30 formal fixtures through the REAL T006
//      runner (runMigration, real SQLite WASM) with the T008
//      relationship oracle applied to the committed after capture,
//      compared against the hand-computed .expected.json oracle:
//      foreignKeyViolations, orphanReferences, and the unprovable
//      contracts (MDD-01/MDD-02 only).

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { FixtureSpec } from "../../src/core/types";
import { FORMAL_FIXTURES } from "../../src/fixtures/manifest";
import { checkRelationships } from "../../src/core/relationship-check";
import { initSqlite } from "../../src/worker/sqlite-bootstrap";
import {
  runMigration,
  type ContractCheck,
  type RunnerResult,
  type StateCapture,
  type TableCapture,
} from "../../src/worker/sql-runner";

const wasmFsPath = createRequire(import.meta.url).resolve(
  "@sqlite.org/sqlite-wasm/sqlite3.wasm",
);

function initForTest() {
  return initSqlite({ locateFile: () => wasmFsPath });
}

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const FAMILY_DIR: Record<string, string> = {
  cascade: "family-cascade",
  many_to_many: "family-many-to-many",
  rebuild: "family-rebuild",
  constraints: "family-constraints",
  transactions: "family-transactions",
};

type ExpectedOracle = {
  fixtureId: string;
  family: string;
  risk: "risk" | "safe";
  expectedExecution: "SUCCEEDED" | "FAILED";
  expectedImpact: string;
  rowCountsBefore: Record<string, number>;
  rowCountsAfter: Record<string, number>;
  foreignKeyViolations: number;
  orphanReferences: number;
  tablesDropped: string[];
  tablesAdded: string[];
  transactionOpenAfterError: boolean;
  notes: string;
};

function loadExpected(spec: FixtureSpec): ExpectedOracle {
  const slug = spec.fixtureId.toLowerCase();
  const path = join(
    TEST_DIR, "..", "..", "src", "fixtures",
    FAMILY_DIR[spec.family], `${slug}.expected.json`,
  );
  return JSON.parse(readFileSync(path, "utf8")) as ExpectedOracle;
}

// --- Synthetic builders -----------------------------------------------------

const SPEC: FixtureSpec = {
  fixtureId: "TEST-REL-01",
  title: "test",
  family: "cascade",
  schemaSql: "",
  seedSql: "",
  migrationSql: "",
  primaryKeys: {
    users: ["id"],
    sessions: ["id"],
    members: ["org_id", "user_id"],
  },
  relationshipContracts: [
    {
      childTable: "sessions",
      childColumns: ["user_id"],
      parentTable: "users",
      parentColumns: ["id"],
      onDelete: "CASCADE",
    },
    {
      childTable: "members",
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
};

const USERS_SQL =
  "CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE)";
const SESSIONS_SQL =
  "CREATE TABLE sessions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE)";
const SESSIONS_NO_FK_SQL =
  "CREATE TABLE sessions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL)";

function tableCapture(
  partial: Partial<TableCapture> & { name: string },
): TableCapture {
  return {
    rowCount: 0,
    columns: [],
    createSql: null,
    rows: [],
    rowsTruncated: false,
    ...partial,
  };
}

function contractCheck(
  partial: Partial<ContractCheck> & { contractIndex: number },
): ContractCheck {
  return {
    childTable: "sessions",
    childColumns: ["user_id"],
    parentTable: "users",
    parentColumns: ["id"],
    childExists: true,
    parentExists: true,
    orphanCount: 0,
    sampleOrphans: [],
    ...partial,
  };
}

function capture(partial: Partial<StateCapture> = {}): StateCapture {
  return {
    captured: true,
    captureError: null,
    uncommittedPreview: false,
    tables: [],
    tempTables: [],
    rowCounts: {},
    foreignKeyViolations: [],
    contractChecks: [],
    foreignKeysEnabled: true,
    ...partial,
  };
}

function fakeResult(partial: Partial<RunnerResult> = {}): RunnerResult {
  return {
    runId: "run-test",
    fixtureId: SPEC.fixtureId,
    executionStatus: "SUCCEEDED",
    sqliteError: null,
    failedStatementIndex: null,
    failedStatement: null,
    statementLog: [],
    transactionOpenAfterError: false,
    transactionStateAfterError: null,
    transactionOpenAfterRun: false,
    before: null,
    after: null,
    afterRollback: null,
    incompleteReason: null,
    rejected: false,
    rejections: [],
    cancelled: false,
    timedOut: false,
    probeTablePresentDuringRun: true,
    progressHandlerCalls: 0,
    dbInstanceId: 1,
    dbDestroyed: true,
    rolledBack: false,
    durationMs: 1,
    ...partial,
  };
}

/** Clean before/after pair: 2 users, 2 sessions, no orphans. */
function cleanCaptures(): { before: StateCapture; after: StateCapture } {
  const tables = [
    tableCapture({
      name: "users",
      columns: ["id", "email"],
      createSql: USERS_SQL,
      rowCount: 2,
      rows: [
        { id: "user_001", email: "a@example.invalid" },
        { id: "user_002", email: "b@example.invalid" },
      ],
    }),
    tableCapture({
      name: "sessions",
      columns: ["id", "user_id"],
      createSql: SESSIONS_SQL,
      rowCount: 2,
      rows: [
        { id: "session_001", user_id: "user_001" },
        { id: "session_002", user_id: "user_002" },
      ],
    }),
  ];
  const checks = [
    contractCheck({ contractIndex: 0 }),
    contractCheck({
      contractIndex: 1,
      childTable: "members",
      childColumns: ["user_id"],
    }),
  ];
  return {
    before: capture({ tables, contractChecks: checks }),
    after: capture({ tables, contractChecks: checks }),
  };
}

// --- Unit tests ---------------------------------------------------------------

describe("checkRelationships (synthetic runner results)", () => {
  it("clean state: no findings, complete, empty foreign_key_check", () => {
    const { before, after } = cleanCaptures();
    const result = checkRelationships(fakeResult({ before, after }), SPEC);
    expect(result.findings).toEqual([]);
    expect(result.complete).toBe(true);
    expect(result.orphanReferences).toBe(0);
    expect(result.foreignKeyViolations).toEqual([]);
    expect(result.foreignKeyCheckEmpty).toBe(true);
    expect(result.unprovableContracts).toEqual([]);
  });

  it("contract orphan with the FK definition present: ORPHAN finding with a row witness", () => {
    const { before, after } = cleanCaptures();
    const orphanRow = { id: "session_009", user_id: "user_999" };
    const afterWithOrphan = capture({
      tables: [
        tableCapture({
          name: "users",
          columns: ["id", "email"],
          createSql: USERS_SQL,
          rowCount: 1,
          rows: [{ id: "user_001", email: "a@example.invalid" }],
        }),
        tableCapture({
          name: "sessions",
          columns: ["id", "user_id"],
          createSql: SESSIONS_SQL,
          rowCount: 1,
          rows: [orphanRow],
        }),
      ],
      contractChecks: [
        contractCheck({
          contractIndex: 0,
          orphanCount: 1,
          sampleOrphans: [orphanRow],
        }),
        contractCheck({ contractIndex: 1, childTable: "members", childColumns: ["user_id"] }),
      ],
    });
    const result = checkRelationships(
      fakeResult({ before, after: afterWithOrphan }),
      SPEC,
    );
    expect(result.orphanReferences).toBe(1);
    expect(result.complete).toBe(true);
    const finding = result.findings.find(
      (f) => f.findingId === "ORPHAN_REFERENCE:contract:sessions->users",
    );
    expect(finding).toBeDefined();
    expect(finding?.kind).toBe("ORPHAN_REFERENCE");
    expect(finding?.severity).toBe("high");
    expect(finding?.witness).toHaveLength(1);
    expect(finding?.witness[0].pk).toEqual({ id: "session_009" });
    expect(finding?.witness[0].after).toEqual(orphanRow);
    expect(result.contracts[0].fkDefinitionPresent).toBe(true);
    expect(result.contracts[0].orphansBefore).toBe(0);
  });

  it("FK definition removed: the contract oracle still finds the orphan (FK-removal evidence)", () => {
    const { before } = cleanCaptures();
    const orphanRow = { id: "session_009", user_id: "user_999" };
    const afterNoFk = capture({
      tables: [
        tableCapture({
          name: "users",
          columns: ["id", "email"],
          createSql: USERS_SQL,
          rowCount: 1,
          rows: [{ id: "user_001", email: "a@example.invalid" }],
        }),
        tableCapture({
          name: "sessions",
          columns: ["id", "user_id"],
          // FK definition deleted from the rebuilt table.
          createSql: SESSIONS_NO_FK_SQL,
          rowCount: 1,
          rows: [orphanRow],
        }),
      ],
      // foreign_key_check is empty precisely because the FK is gone.
      foreignKeyViolations: [],
      contractChecks: [
        contractCheck({
          contractIndex: 0,
          orphanCount: 1,
          sampleOrphans: [orphanRow],
        }),
        contractCheck({ contractIndex: 1, childTable: "members", childColumns: ["user_id"] }),
      ],
    });
    const result = checkRelationships(
      fakeResult({ before, after: afterNoFk }),
      SPEC,
    );
    expect(result.foreignKeyCheckEmpty).toBe(true);
    expect(result.orphanReferences).toBe(1);
    const finding = result.findings.find(
      (f) => f.findingId === "ORPHAN_REFERENCE:contract:sessions->users",
    );
    expect(finding).toBeDefined();
    expect(finding?.summary).toMatch(/no longer declares this foreign key/);
    expect(result.contracts[0].fkDefinitionPresent).toBe(false);
  });

  it("foreign_key_check violations fire even when the contract is clean (MDD-24 shape)", () => {
    const { before, after } = cleanCaptures();
    const afterFkViol = capture({
      ...after,
      foreignKeyViolations: [
        { table: "sessions", rowid: 1, fkid: 0 },
        { table: "sessions", rowid: 2, fkid: 0 },
        { table: "sessions", rowid: 3, fkid: 0 },
      ],
    });
    const result = checkRelationships(
      fakeResult({ before, after: afterFkViol }),
      SPEC,
    );
    expect(result.foreignKeyCheckEmpty).toBe(false);
    expect(result.foreignKeyViolations).toHaveLength(3);
    expect(result.orphanReferences).toBe(0);
    const fkFindings = result.findings.filter((f) =>
      f.findingId.startsWith("ORPHAN_REFERENCE:fk-check:"),
    );
    expect(fkFindings).toHaveLength(3);
    expect(fkFindings[0].findingId).toBe(
      "ORPHAN_REFERENCE:fk-check:sessions:1:0",
    );
    // No row-level witness is fabricated for rowid-identified rows.
    expect(fkFindings[0].witness).toEqual([]);
    expect(result.limitations.join(" ")).toMatch(/rowid/);
  });

  it("FK enforcement off (foreignKeysEnabled false) does not hide contract orphans (MDD-07 axis)", () => {
    const { before } = cleanCaptures();
    const orphanRow = { id: "session_009", user_id: "user_999" };
    const afterFkOff = capture({
      foreignKeysEnabled: false,
      tables: [
        tableCapture({
          name: "users",
          columns: ["id", "email"],
          createSql: USERS_SQL,
          rowCount: 1,
          rows: [{ id: "user_001", email: "a@example.invalid" }],
        }),
        tableCapture({
          name: "sessions",
          columns: ["id", "user_id"],
          createSql: SESSIONS_SQL,
          rowCount: 1,
          rows: [orphanRow],
        }),
      ],
      contractChecks: [
        contractCheck({
          contractIndex: 0,
          orphanCount: 1,
          sampleOrphans: [orphanRow],
        }),
        contractCheck({ contractIndex: 1, childTable: "members", childColumns: ["user_id"] }),
      ],
    });
    const result = checkRelationships(
      fakeResult({ before, after: afterFkOff }),
      SPEC,
    );
    expect(result.foreignKeysEnabled).toBe(false);
    expect(result.orphanReferences).toBe(1);
    expect(
      result.findings.some(
        (f) => f.findingId === "ORPHAN_REFERENCE:contract:sessions->users",
      ),
    ).toBe(true);
  });

  it("orphanCount null (parent table dropped): UNPROVABLE, never 0 orphans", () => {
    const { before } = cleanCaptures();
    const afterParentGone = capture({
      tables: [
        tableCapture({
          name: "sessions",
          columns: ["id", "user_id"],
          createSql: SESSIONS_SQL,
          rowCount: 1,
          rows: [{ id: "session_001", user_id: "user_001" }],
        }),
      ],
      contractChecks: [
        contractCheck({
          contractIndex: 0,
          childExists: true,
          parentExists: false,
          orphanCount: null,
          sampleOrphans: [],
        }),
        contractCheck({
          contractIndex: 1,
          childTable: "members",
          childColumns: ["user_id"],
          childExists: false,
          parentExists: false,
          orphanCount: null,
          sampleOrphans: [],
        }),
      ],
    });
    const result = checkRelationships(
      fakeResult({ before, after: afterParentGone }),
      SPEC,
    );
    expect(result.complete).toBe(false);
    expect(result.orphanReferences).toBe(0);
    expect(result.unprovableContracts).toHaveLength(2);
    expect(
      result.findings.filter(
        (f) => f.kind === "IDENTITY_MAPPING_UNCERTAIN",
      ),
    ).toHaveLength(2);
    expect(
      result.findings.some((f) => f.kind === "ORPHAN_REFERENCE"),
    ).toBe(false);
    expect(result.limitations.join(" ")).toMatch(/unprovable/);
  });

  it("incomplete after capture: no findings, complete false", () => {
    const { before } = cleanCaptures();
    const result = checkRelationships(
      fakeResult({
        before,
        after: capture({ captured: false, captureError: "boom", tables: [] }),
      }),
      SPEC,
    );
    expect(result.complete).toBe(false);
    expect(result.findings).toEqual([]);
    expect(result.orphanReferences).toBe(0);
  });

  it("deterministic: same input, byte-identical output", () => {
    const { before, after } = cleanCaptures();
    const first = checkRelationships(fakeResult({ before, after }), SPEC);
    const second = checkRelationships(fakeResult({ before, after }), SPEC);
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
  });
});

// --- Golden对照: 30 fixtures, real runner + T008 oracle vs oracle --------

describe("golden oracle: T008 relationship check over the real runner matches expected.json (30/30)", () => {
  it.each(FORMAL_FIXTURES)(
    "$fixtureId: relationship check matches oracle",
    async (spec) => {
      const expected = loadExpected(spec);
      const sqlite3 = await initForTest();
      const result = runMigration(sqlite3, spec, spec.migrationSql);
      try {
        const rel = checkRelationships(result, spec);
        expect(
          rel.foreignKeyViolations.length,
          `${spec.fixtureId} foreignKeyViolations`,
        ).toBe(expected.foreignKeyViolations);
        expect(
          rel.orphanReferences,
          `${spec.fixtureId} orphanReferences`,
        ).toBe(expected.orphanReferences);
        expect(
          rel.foreignKeyCheckEmpty,
          `${spec.fixtureId} foreignKeyCheckEmpty`,
        ).toBe(expected.foreignKeyViolations === 0);
        // Only MDD-01/MDD-02 drop a contracted table: exactly their
        // two contracts each are unprovable; every other fixture's
        // contracts are checkable.
        const expectedUnprovable =
          spec.fixtureId === "MDD-01" || spec.fixtureId === "MDD-02" ? 2 : 0;
        expect(
          rel.unprovableContracts.length,
          `${spec.fixtureId} unprovableContracts`,
        ).toBe(expectedUnprovable);
        expect(rel.complete, `${spec.fixtureId} complete`).toBe(
          expectedUnprovable === 0,
        );
        // Safe对照: zero relationship findings of any kind.
        if (expected.risk === "safe") {
          expect(rel.findings, `${spec.fixtureId} safe fixture findings`).toEqual([]);
        }
        // Determinism over the real runner output.
        expect(JSON.stringify(checkRelationships(result, spec))).toBe(
          JSON.stringify(rel),
        );
      } finally {
        expect(result.dbDestroyed, `${spec.fixtureId} db destroyed`).toBe(true);
      }
    },
    30000,
  );

  it("MDD-07: empty foreign_key_check, contract oracle still finds 2 orphans (FK retargeted)", async () => {
    const sqlite3 = await initForTest();
    const spec = FORMAL_FIXTURES.find((s) => s.fixtureId === "MDD-07");
    expect(spec).toBeDefined();
    const result = runMigration(sqlite3, spec as FixtureSpec, (spec as FixtureSpec).migrationSql);
    const rel = checkRelationships(result, spec as FixtureSpec);
    expect(rel.foreignKeyViolations).toEqual([]);
    expect(rel.orphanReferences).toBe(2);
    const finding = rel.findings.find(
      (f) => f.findingId === "ORPHAN_REFERENCE:contract:members->users",
    );
    expect(finding).toBeDefined();
    expect(finding?.witness).toHaveLength(2);
    expect(finding?.witness.map((w) => w.pk)).toEqual([
      { org_id: "org_001", user_id: "user_001" },
      { org_id: "org_002", user_id: "user_001" },
    ]);
    const contract = rel.contracts.find(
      (c) => c.childTable === "members" && c.parentTable === "users",
    );
    expect(contract?.fkDefinitionPresent).toBe(false);
    expect(contract?.orphansBefore).toBe(0);
  });

  it("MDD-08: foreign_key_check (1) and contract oracle (1) both fire on the same break", async () => {
    const sqlite3 = await initForTest();
    const spec = FORMAL_FIXTURES.find((s) => s.fixtureId === "MDD-08");
    expect(spec).toBeDefined();
    const result = runMigration(sqlite3, spec as FixtureSpec, (spec as FixtureSpec).migrationSql);
    const rel = checkRelationships(result, spec as FixtureSpec);
    expect(rel.foreignKeyViolations).toHaveLength(1);
    expect(rel.foreignKeyViolations[0].table).toBe("members");
    expect(rel.orphanReferences).toBe(1);
    expect(
      rel.findings.some((f) => f.findingId.startsWith("ORPHAN_REFERENCE:fk-check:")),
    ).toBe(true);
    expect(
      rel.findings.some(
        (f) => f.findingId === "ORPHAN_REFERENCE:contract:members->users",
      ),
    ).toBe(true);
  });

  it("MDD-24: FK on, contract clean, foreign_key_check reports all 3 violations", async () => {
    const sqlite3 = await initForTest();
    const spec = FORMAL_FIXTURES.find((s) => s.fixtureId === "MDD-24");
    expect(spec).toBeDefined();
    const result = runMigration(sqlite3, spec as FixtureSpec, (spec as FixtureSpec).migrationSql);
    const rel = checkRelationships(result, spec as FixtureSpec);
    expect(rel.foreignKeysEnabled).toBe(true);
    expect(rel.foreignKeyViolations).toHaveLength(3);
    expect(rel.orphanReferences).toBe(0);
    expect(
      rel.findings.filter((f) => f.findingId.startsWith("ORPHAN_REFERENCE:fk-check:")),
    ).toHaveLength(3);
    expect(
      rel.findings.some((f) => f.findingId.startsWith("ORPHAN_REFERENCE:contract:")),
    ).toBe(false);
    const contract = rel.contracts.find((c) => c.childTable === "sessions");
    expect(contract?.fkDefinitionPresent).toBe(false);
  });

  it("totals across 30 fixtures: 3 contract orphans, 4 foreign_key_check violations", async () => {
    const sqlite3 = await initForTest();
    let orphans = 0;
    let fkViolations = 0;
    for (const spec of FORMAL_FIXTURES) {
      const result = runMigration(sqlite3, spec, spec.migrationSql);
      const rel = checkRelationships(result, spec);
      orphans += rel.orphanReferences;
      fkViolations += rel.foreignKeyViolations.length;
    }
    expect(orphans).toBe(3);
    expect(fkViolations).toBe(4);
  });
});
