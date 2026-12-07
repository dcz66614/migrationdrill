// P041-T009 — minimal witness extractor tests (vitest, node).
//
// Two layers:
//   1. Synthetic unit tests over hand-built runner results: every
//      witness type in PROJECT_BOOK.md §10.5 (row deletion, table
//      drop, column-value loss, orphan via contract and via
//      foreign_key_check, UNIQUE conflict, value change, cascade
//      pair), plus the damage-vs-intent rules the golden oracle
//      defines (explicit DELETE on success is intended, MDD-06;
//      a moved row is not lost, MDD-07; type-only changes are not
//      damage, MDD-18), preview labelling, incomplete captures, and
//      WITNESS_NOT_MINIMAL fail-closed behaviour.
//   2. Golden对照: all 30 formal fixtures through the REAL T006
//      runner with the T007 diffs and T008 oracles applied, compared
//      against the hand-computed expectedWitnessIds — exact order,
//      item by item. Per-type hit rates are asserted in a separate
//      totals test (all defined witness types 100% golden PASS).

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { FixtureSpec, WitnessRecord } from "../../src/core/types";
import { FORMAL_FIXTURES } from "../../src/fixtures/manifest";
import {
  committedAfterCapture,
  normalizeSnapshot,
} from "../../src/core/snapshot";
import { diffSchema } from "../../src/core/schema-diff";
import { diffRows } from "../../src/core/row-diff";
import { checkRelationships } from "../../src/core/relationship-check";
import { checkInvariants } from "../../src/core/invariant-check";
import {
  WITNESS_NOT_MINIMAL,
  extractWitnesses,
  witnessId,
  type WitnessExtractionResult,
} from "../../src/core/witness";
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
  expectedWitnessIds: string[];
  rowCountsBefore: Record<string, number>;
  rowCountsAfter: Record<string, number>;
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
  fixtureId: "TEST-WIT-01",
  title: "test",
  family: "cascade",
  schemaSql: "",
  seedSql: "",
  migrationSql: "",
  primaryKeys: {
    users: ["id"],
    sessions: ["id"],
    members: ["org_id", "user_id"],
    notes: ["id"],
    people: ["id"],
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
  invariants: [
    {
      invariantId: "INV-01",
      kind: "UNIQUE",
      table: "members",
      columns: ["org_id", "user_id"],
      description: "members (org_id, user_id) is unique.",
    },
    {
      invariantId: "INV-02",
      kind: "NOT_NULL",
      table: "notes",
      columns: ["body"],
      description: "notes.body is never null.",
    },
  ],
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
const MEMBERS_SQL =
  "CREATE TABLE members (org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, role TEXT NOT NULL, PRIMARY KEY (org_id, user_id))";
const NOTES_SQL =
  "CREATE TABLE notes (id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT)";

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

/** Run the full T007+T008 pipeline over synthetic captures, then T009. */
function extract(
  before: StateCapture | null,
  after: StateCapture | null,
  extra: Partial<RunnerResult> = {},
  spec: FixtureSpec = SPEC,
): WitnessExtractionResult {
  const result = fakeResult({ before, after, ...extra });
  const beforeSnap = normalizeSnapshot(result.before, spec);
  const committedSnap = normalizeSnapshot(
    committedAfterCapture(result),
    spec,
  );
  return extractWitnesses({
    result,
    spec,
    schemaDiff: diffSchema(beforeSnap, committedSnap, spec),
    rowDiff: diffRows(beforeSnap, committedSnap, spec),
    relationships: checkRelationships(result, spec),
    invariants: checkInvariants(result, spec),
  });
}

function idsOf(extraction: WitnessExtractionResult): string[] {
  return extraction.witnessIds;
}

function usersSessionsBefore(): StateCapture {
  return capture({
    tables: [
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
        rowCount: 3,
        rows: [
          { id: "session_001", user_id: "user_001" },
          { id: "session_002", user_id: "user_001" },
          { id: "session_003", user_id: "user_002" },
        ],
      }),
    ],
    contractChecks: [
      contractCheck({ contractIndex: 0 }),
      contractCheck({
        contractIndex: 1,
        childTable: "members",
        childColumns: ["user_id"],
      }),
    ],
  });
}

// --- witnessId ----------------------------------------------------------------

describe("witnessId", () => {
  it("formats table:pk1,pk2 in PK-column order", () => {
    expect(
      witnessId({ table: "users", pk: { id: "user_001" } }),
    ).toBe("users:user_001");
    expect(
      witnessId({
        table: "members",
        pk: { org_id: "org_001", user_id: "user_001" },
      }),
    ).toBe("members:org_001,user_001");
    expect(witnessId({ table: "t", pk: { n: 7 } })).toBe("t:7");
  });
});

// --- Synthetic: row deletion ---------------------------------------------------

describe("extractWitnesses — row deletion (synthetic)", () => {
  it("failed run: one deleted row is damage, one record with before", () => {
    const before = usersSessionsBefore();
    const after = capture({
      tables: [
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
          rowCount: 1,
          rows: [{ id: "session_003", user_id: "user_002" }],
        }),
      ],
      contractChecks: [
        contractCheck({ contractIndex: 0 }),
        contractCheck({
          contractIndex: 1,
          childTable: "members",
          childColumns: ["user_id"],
        }),
      ],
    });
    const out = extract(before, after, {
      executionStatus: "FAILED",
      sqliteError: "no such table: audit_log",
      statementLog: [
        { index: 0, sql: "DELETE FROM sessions WHERE user_id = 'user_001';", status: "OK" },
        { index: 1, sql: "INSERT INTO audit_log (event) VALUES ('x');", status: "FAILED", error: "no such table: audit_log" },
      ],
    });
    expect(out.complete).toBe(true);
    expect(out.minimal).toBe(true);
    expect(out.preview).toBe(false);
    expect(idsOf(out)).toEqual(["sessions:session_001"]);
    expect(out.witnesses).toHaveLength(1);
    expect(out.witnesses[0].before).toEqual({
      id: "session_001",
      user_id: "user_001",
    });
    expect(out.witnesses[0].after).toBeUndefined();
  });

  it("explicit DELETE on a successful run is intended: no witness (MDD-06 rule)", () => {
    // The deleted user owns no sessions, so the DELETE is the whole
    // story and nothing else is lost.
    const usersOnlyBefore = capture({
      tables: [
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
      ],
      contractChecks: [
        contractCheck({ contractIndex: 0, childExists: false, parentExists: true, orphanCount: null }),
        contractCheck({ contractIndex: 1, childTable: "members", childColumns: ["user_id"], childExists: false, parentExists: true, orphanCount: null }),
      ],
    });
    const usersOnlyAfter = capture({
      tables: [
        tableCapture({
          name: "users",
          columns: ["id", "email"],
          createSql: USERS_SQL,
          rowCount: 1,
          rows: [{ id: "user_001", email: "a@example.invalid" }],
        }),
      ],
      contractChecks: [
        contractCheck({ contractIndex: 0, childExists: false, parentExists: true, orphanCount: null }),
        contractCheck({ contractIndex: 1, childTable: "members", childColumns: ["user_id"], childExists: false, parentExists: true, orphanCount: null }),
      ],
    });
    const out = extract(usersOnlyBefore, usersOnlyAfter, {
      statementLog: [
        { index: 0, sql: "DELETE FROM users WHERE id = 'user_002';", status: "OK" },
      ],
    });
    expect(out.complete).toBe(true);
    expect(idsOf(out)).toEqual([]);
    expect(out.witnesses).toEqual([]);
  });

  it("deletion via table rebuild is damage even on success (MDD-19 rule)", () => {
    const before = capture({
      tables: [
        tableCapture({
          name: "notes",
          columns: ["id", "title", "body"],
          createSql: NOTES_SQL,
          rowCount: 3,
          rows: [
            { id: "note_001", title: "a", body: "hello" },
            { id: "note_002", title: "b", body: null },
            { id: "note_003", title: "c", body: "world" },
          ],
        }),
      ],
      contractChecks: [],
    });
    const after = capture({
      tables: [
        tableCapture({
          name: "notes",
          columns: ["id", "title", "body"],
          createSql:
            "CREATE TABLE notes (id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL)",
          rowCount: 2,
          rows: [
            { id: "note_001", title: "a", body: "hello" },
            { id: "note_003", title: "c", body: "world" },
          ],
        }),
      ],
      contractChecks: [],
    });
    const out = extract(before, after, {
      statementLog: [
        { index: 0, sql: "CREATE TABLE notes_new (id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL);", status: "OK" },
        { index: 1, sql: "INSERT INTO notes_new SELECT * FROM notes WHERE body IS NOT NULL;", status: "OK" },
        { index: 2, sql: "DROP TABLE notes;", status: "OK" },
        { index: 3, sql: "ALTER TABLE notes_new RENAME TO notes;", status: "OK" },
      ],
    });
    expect(idsOf(out)).toEqual(["notes:note_002"]);
    expect(out.witnesses[0].before).toEqual({
      id: "note_002",
      title: "b",
      body: null,
    });
  });

  it("a deleted row that reappears as an insert in another table moved, not lost (MDD-07 rule)", () => {
    const before = capture({
      tables: [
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
      ],
      contractChecks: [],
    });
    const after = capture({
      tables: [
        tableCapture({
          name: "users",
          columns: ["id", "email"],
          createSql: USERS_SQL,
          rowCount: 1,
          rows: [{ id: "user_002", email: "b@example.invalid" }],
        }),
        tableCapture({
          name: "people",
          columns: ["id", "display_name"],
          createSql:
            "CREATE TABLE people (id TEXT PRIMARY KEY, display_name TEXT NOT NULL)",
          rowCount: 2,
          rows: [
            { id: "user_001", display_name: "a@example.invalid" },
            { id: "user_002", display_name: "b@example.invalid" },
          ],
        }),
      ],
      contractChecks: [],
    });
    const out = extract(before, after, {
      statementLog: [
        { index: 0, sql: "CREATE TABLE people (id TEXT PRIMARY KEY, display_name TEXT NOT NULL);", status: "OK" },
        { index: 1, sql: "INSERT INTO people (id, display_name) SELECT id, email FROM users;", status: "OK" },
        { index: 2, sql: "DELETE FROM users WHERE id = 'user_001';", status: "OK" },
      ],
    }, { ...SPEC, primaryKeys: { ...SPEC.primaryKeys, people: ["id"] } });
    expect(idsOf(out)).toEqual([]);
  });
});

// --- Synthetic: table drop / column loss --------------------------------------

describe("extractWitnesses — table drop and column-value loss (synthetic)", () => {
  it("dropped table: one representative before-row (first by PK)", () => {
    const before = usersSessionsBefore();
    const after = capture({
      tables: [
        tableCapture({
          name: "sessions",
          columns: ["id", "user_id"],
          createSql: SESSIONS_SQL,
          rowCount: 0,
          rows: [],
        }),
      ],
      contractChecks: [
        contractCheck({ contractIndex: 0, parentExists: false, orphanCount: null }),
        contractCheck({ contractIndex: 1, childTable: "members", childColumns: ["user_id"], childExists: false, parentExists: false, orphanCount: null }),
      ],
    });
    const out = extract(before, after, {
      statementLog: [{ index: 0, sql: "DROP TABLE users;", status: "OK" }],
    });
    // users table-drop witness + cascade pair (parent already there,
    // child sessions:session_001 — but sessions are all gone here, so
    // the cascade child is the first deleted session row).
    expect(idsOf(out)).toEqual(["users:user_001", "sessions:session_001"]);
    const tableDrop = out.findings.find(
      (f) => f.kind === "TABLE_DATA_DROPPED",
    );
    expect(tableDrop?.beforeCount).toBe(2);
    expect(tableDrop?.witness).toHaveLength(1);
  });

  it("column value dropped: one before-row holding a non-null value", () => {
    const before = capture({
      tables: [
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
      ],
      contractChecks: [],
    });
    const after = capture({
      tables: [
        tableCapture({
          name: "users",
          columns: ["id"],
          createSql: "CREATE TABLE users (id TEXT PRIMARY KEY)",
          rowCount: 2,
          rows: [{ id: "user_001" }, { id: "user_002" }],
        }),
      ],
      contractChecks: [],
    });
    const out = extract(before, after, {
      statementLog: [
        { index: 0, sql: "ALTER TABLE users DROP COLUMN email;", status: "OK" },
      ],
    });
    expect(idsOf(out)).toEqual(["users:user_001"]);
    expect(out.witnesses[0].before?.email).toBe("a@example.invalid");
  });
});

// --- Synthetic: cascade ---------------------------------------------------------

describe("extractWitnesses — cascade pair (synthetic)", () => {
  it("DELETE FROM users cascades: parent + one child, parent first", () => {
    const before = usersSessionsBefore();
    const after = capture({
      tables: [
        tableCapture({
          name: "users",
          columns: ["id", "email"],
          createSql: USERS_SQL,
          rowCount: 1,
          rows: [{ id: "user_002", email: "b@example.invalid" }],
        }),
        tableCapture({
          name: "sessions",
          columns: ["id", "user_id"],
          createSql: SESSIONS_SQL,
          rowCount: 1,
          rows: [{ id: "session_003", user_id: "user_002" }],
        }),
      ],
      contractChecks: [
        contractCheck({ contractIndex: 0 }),
        contractCheck({
          contractIndex: 1,
          childTable: "members",
          childColumns: ["user_id"],
        }),
      ],
    });
    const out = extract(before, after, {
      statementLog: [
        { index: 0, sql: "DELETE FROM users;", status: "OK" },
      ],
    });
    expect(idsOf(out)).toEqual(["users:user_001", "sessions:session_001"]);
    expect(out.witnesses).toHaveLength(2);
    expect(out.witnesses[0].before?.id).toBe("user_001");
    expect(out.witnesses[1].before?.id).toBe("session_001");
    expect(out.witnesses[1].before?.user_id).toBe("user_001");
  });
});

// --- Synthetic: orphans -----------------------------------------------------------

describe("extractWitnesses — orphan references (synthetic)", () => {
  it("contract orphan: one child row + the missing parent key in its FK columns; finding minimised to one row", () => {
    // Both orphan rows already exist before the migration (the FK
    // definition is what the migration removes), so the only change
    // is the orphan finding itself — no side-effect deletions.
    const orphanRow = { id: "session_009", user_id: "user_999" };
    const orphanRow2 = { id: "session_010", user_id: "user_999" };
    const sessionsTable = (createSql: string) =>
      tableCapture({
        name: "sessions",
        columns: ["id", "user_id"],
        createSql,
        rowCount: 2,
        rows: [orphanRow, orphanRow2],
      });
    const usersTable = tableCapture({
      name: "users",
      columns: ["id", "email"],
      createSql: USERS_SQL,
      rowCount: 1,
      rows: [{ id: "user_001", email: "a@example.invalid" }],
    });
    const checks = (samples: typeof orphanRow[]) => [
      contractCheck({
        contractIndex: 0,
        orphanCount: 2,
        sampleOrphans: samples,
      }),
      contractCheck({
        contractIndex: 1,
        childTable: "members",
        childColumns: ["user_id"],
        childExists: false,
        parentExists: true,
        orphanCount: null,
      }),
    ];
    const before = capture({
      tables: [usersTable, sessionsTable(SESSIONS_SQL)],
      contractChecks: checks([orphanRow, orphanRow2]),
    });
    const after = capture({
      tables: [usersTable, sessionsTable(SESSIONS_NO_FK_SQL)],
      foreignKeyViolations: [],
      contractChecks: checks([orphanRow2, orphanRow]),
    });
    const out = extract(before, after, {});
    expect(idsOf(out)).toEqual(["sessions:session_009"]);
    expect(out.witnesses).toHaveLength(1);
    // The missing parent key is visible in the child row itself.
    expect(out.witnesses[0].after?.user_id).toBe("user_999");
    const finding = out.findings.find(
      (f) => f.findingId === "ORPHAN_REFERENCE:contract:sessions->users",
    );
    expect(finding?.witness).toHaveLength(1);
    expect(finding?.witness[0].pk).toEqual({ id: "session_009" });
  });

  it("fk-check orphan: resolves the violating row from the after FK definition", () => {
    const before = usersSessionsBefore();
    const after = capture({
      tables: [
        tableCapture({
          name: "accounts",
          columns: ["id"],
          createSql: "CREATE TABLE accounts (id TEXT PRIMARY KEY)",
          rowCount: 2,
          rows: [{ id: "account_001" }, { id: "account_002" }],
        }),
        tableCapture({
          name: "sessions",
          columns: ["id", "user_id"],
          createSql:
            "CREATE TABLE sessions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE)",
          rowCount: 3,
          rows: [
            { id: "session_001", user_id: "user_001" },
            { id: "session_002", user_id: "user_001" },
            { id: "session_003", user_id: "user_002" },
          ],
        }),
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
      ],
      foreignKeyViolations: [
        { table: "sessions", rowid: 1, fkid: 0 },
        { table: "sessions", rowid: 2, fkid: 0 },
        { table: "sessions", rowid: 3, fkid: 0 },
      ],
      contractChecks: [
        contractCheck({ contractIndex: 0 }),
        contractCheck({
          contractIndex: 1,
          childTable: "members",
          childColumns: ["user_id"],
        }),
      ],
    });
    const out = extract(before, after, {});
    expect(idsOf(out)).toEqual(["sessions:session_001"]);
    const fkFinding = out.findings.find((f) =>
      f.findingId.startsWith("ORPHAN_REFERENCE:fk-check:"),
    );
    expect(fkFinding?.witness).toHaveLength(1);
    expect(fkFinding?.witness[0].pk).toEqual({ id: "session_001" });
    expect(fkFinding?.witness[0].after).toEqual({
      id: "session_001",
      user_id: "user_001",
    });
  });

  it("fk-check orphan that cannot be resolved: full candidates + WITNESS_NOT_MINIMAL, never a guessed row", () => {
    // Before and after rows are identical: the ONLY damage signal is
    // the fk-check finding itself, whose FK cannot be parsed (no
    // CREATE TABLE text), so no single row can be resolved.
    const sessionsBefore = tableCapture({
      name: "sessions",
      columns: ["id", "user_id"],
      createSql: SESSIONS_SQL,
      rowCount: 2,
      rows: [
        { id: "session_001", user_id: "user_001" },
        { id: "session_002", user_id: "user_002" },
      ],
    });
    const sessionsAfter = tableCapture({
      name: "sessions",
      columns: ["id", "user_id"],
      // No usable CREATE TABLE text: the FK cannot be parsed.
      createSql: null,
      rowCount: 2,
      rows: [
        { id: "session_001", user_id: "user_001" },
        { id: "session_002", user_id: "user_002" },
      ],
    });
    const usersTable = tableCapture({
      name: "users",
      columns: ["id", "email"],
      createSql: USERS_SQL,
      rowCount: 2,
      rows: [
        { id: "user_001", email: "a@example.invalid" },
        { id: "user_002", email: "b@example.invalid" },
      ],
    });
    const before = capture({
      tables: [usersTable, sessionsBefore],
      contractChecks: [
        contractCheck({ contractIndex: 0 }),
        contractCheck({
          contractIndex: 1,
          childTable: "members",
          childColumns: ["user_id"],
        }),
      ],
    });
    const after = capture({
      tables: [usersTable, sessionsAfter],
      foreignKeyViolations: [{ table: "sessions", rowid: 1, fkid: 0 }],
      contractChecks: [
        contractCheck({ contractIndex: 0 }),
        contractCheck({
          contractIndex: 1,
          childTable: "members",
          childColumns: ["user_id"],
        }),
      ],
    });
    const out = extract(before, after, {});
    expect(out.minimal).toBe(false);
    expect(out.notMinimalFindingIds).toEqual([
      "ORPHAN_REFERENCE:fk-check:sessions:1:0",
    ]);
    expect(out.limitations.join(" ")).toContain(WITNESS_NOT_MINIMAL);
    // Full candidate set: every row of the table, not a guessed one.
    expect(idsOf(out)).toEqual(["sessions:session_001", "sessions:session_002"]);
    const fkFinding = out.findings.find((f) =>
      f.findingId.startsWith("ORPHAN_REFERENCE:fk-check:"),
    );
    expect(fkFinding?.witness).toEqual([]);
  });
});

// --- Synthetic: unique / invariant / value change ----------------------------------

describe("extractWitnesses — unique, invariant, value change (synthetic)", () => {
  it("unique conflict: two records, one shared witness id", () => {
    const before = capture({
      tables: [
        tableCapture({
          name: "members",
          columns: ["org_id", "user_id", "role"],
          createSql: MEMBERS_SQL,
          rowCount: 3,
          rows: [
            { org_id: "org_001", user_id: "user_001", role: "admin" },
            { org_id: "org_001", user_id: "user_002", role: "member" },
            { org_id: "org_002", user_id: "user_001", role: "member" },
          ],
        }),
      ],
      contractChecks: [],
    });
    const after = capture({
      tables: [
        tableCapture({
          name: "members",
          columns: ["org_id", "user_id", "role"],
          createSql:
            "CREATE TABLE members (org_id TEXT NOT NULL, user_id TEXT NOT NULL, role TEXT NOT NULL)",
          rowCount: 4,
          rows: [
            { org_id: "org_001", user_id: "user_001", role: "admin" },
            { org_id: "org_001", user_id: "user_001", role: "member" },
            { org_id: "org_001", user_id: "user_002", role: "member" },
            { org_id: "org_002", user_id: "user_001", role: "member" },
          ],
        }),
      ],
      contractChecks: [],
    });
    const out = extract(before, after, {
      statementLog: [
        { index: 0, sql: "CREATE TABLE members_new (org_id TEXT NOT NULL, user_id TEXT NOT NULL, role TEXT NOT NULL);", status: "OK" },
        { index: 1, sql: "INSERT INTO members_new SELECT * FROM members;", status: "OK" },
        { index: 2, sql: "INSERT INTO members_new (org_id, user_id, role) VALUES ('org_001', 'user_001', 'member');", status: "OK" },
        { index: 3, sql: "DROP TABLE members;", status: "OK" },
        { index: 4, sql: "ALTER TABLE members_new RENAME TO members;", status: "OK" },
      ],
    });
    expect(idsOf(out)).toEqual(["members:org_001,user_001"]);
    expect(out.witnesses).toHaveLength(2);
    expect(
      out.witnesses.map((w) => w.after?.role).sort(),
    ).toEqual(["admin", "member"]);
    const finding = out.findings.find((f) => f.kind === "UNIQUE_VIOLATION");
    expect(finding?.witness).toHaveLength(2);
  });

  it("NOT NULL invariant regression: one violating row", () => {
    const before = capture({
      tables: [
        tableCapture({
          name: "notes",
          columns: ["id", "title", "body"],
          createSql: NOTES_SQL,
          rowCount: 2,
          rows: [
            { id: "note_001", title: "a", body: "hello" },
            { id: "note_002", title: "b", body: "world" },
          ],
        }),
      ],
      contractChecks: [],
    });
    const after = capture({
      tables: [
        tableCapture({
          name: "notes",
          columns: ["id", "title", "body"],
          createSql: NOTES_SQL,
          rowCount: 3,
          rows: [
            { id: "note_001", title: "a", body: "hello" },
            { id: "note_002", title: "b", body: "world" },
            { id: "note_003", title: "c", body: null },
          ],
        }),
      ],
      contractChecks: [],
    });
    const out = extract(before, after, {
      statementLog: [
        { index: 0, sql: "INSERT INTO notes (id, title, body) VALUES ('note_003', 'c', NULL);", status: "OK" },
      ],
    });
    expect(idsOf(out)).toEqual(["notes:note_003"]);
    expect(out.witnesses[0].after?.body).toBeNull();
  });

  it("value changed via rebuild: one record with before AND after", () => {
    const before = capture({
      tables: [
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
      ],
      contractChecks: [],
    });
    const after = capture({
      tables: [
        tableCapture({
          name: "users",
          columns: ["id", "email"],
          createSql: USERS_SQL,
          rowCount: 2,
          rows: [
            { id: "user_001", email: "wiped@example.invalid" },
            { id: "user_002", email: "b@example.invalid" },
          ],
        }),
      ],
      contractChecks: [],
    });
    const out = extract(before, after, {
      statementLog: [
        { index: 0, sql: "CREATE TABLE users_new (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE);", status: "OK" },
        { index: 1, sql: "INSERT INTO users_new SELECT id, 'wiped@example.invalid' FROM users;", status: "OK" },
        { index: 2, sql: "DROP TABLE users;", status: "OK" },
        { index: 3, sql: "ALTER TABLE users_new RENAME TO users;", status: "OK" },
      ],
    });
    expect(idsOf(out)).toEqual(["users:user_001"]);
    expect(out.witnesses[0].before?.email).toBe("a@example.invalid");
    expect(out.witnesses[0].after?.email).toBe("wiped@example.invalid");
  });

  it("value changed type-only (TEXT '10' -> INTEGER 10): no witness (MDD-18 rule)", () => {
    const before = capture({
      tables: [
        tableCapture({
          name: "scores",
          columns: ["id", "points"],
          createSql: "CREATE TABLE scores (id TEXT PRIMARY KEY, points TEXT NOT NULL)",
          rowCount: 1,
          rows: [{ id: "score_001", points: "10" }],
        }),
      ],
      contractChecks: [],
    });
    const after = capture({
      tables: [
        tableCapture({
          name: "scores",
          columns: ["id", "points"],
          createSql: "CREATE TABLE scores (id TEXT PRIMARY KEY, points INTEGER NOT NULL)",
          rowCount: 1,
          rows: [{ id: "score_001", points: 10 }],
        }),
      ],
      contractChecks: [],
    });
    const out = extract(before, after, {
      statementLog: [
        { index: 0, sql: "CREATE TABLE scores_new (id TEXT PRIMARY KEY, points INTEGER NOT NULL);", status: "OK" },
        { index: 1, sql: "INSERT INTO scores_new (id, points) SELECT id, CAST(points AS INTEGER) FROM scores;", status: "OK" },
        { index: 2, sql: "DROP TABLE scores;", status: "OK" },
        { index: 3, sql: "ALTER TABLE scores_new RENAME TO scores;", status: "OK" },
      ],
    }, { ...SPEC, primaryKeys: { scores: ["id"] } });
    expect(idsOf(out)).toEqual([]);
  });

  it("value changed by an explicit UPDATE: intended, no witness (MDD-22/MDD-29 rule)", () => {
    const before = capture({
      tables: [
        tableCapture({
          name: "notes",
          columns: ["id", "title", "body"],
          createSql: NOTES_SQL,
          rowCount: 2,
          rows: [
            { id: "note_001", title: "a", body: "hello" },
            { id: "note_002", title: "b", body: null },
          ],
        }),
      ],
      contractChecks: [],
    });
    const after = capture({
      tables: [
        tableCapture({
          name: "notes",
          columns: ["id", "title", "body"],
          createSql: NOTES_SQL,
          rowCount: 2,
          rows: [
            { id: "note_001", title: "a", body: "hello" },
            { id: "note_002", title: "b", body: "(empty)" },
          ],
        }),
      ],
      contractChecks: [],
    });
    const out = extract(before, after, {
      statementLog: [
        { index: 0, sql: "UPDATE notes SET body = '(empty)' WHERE body IS NULL;", status: "OK" },
      ],
    });
    expect(idsOf(out)).toEqual([]);
  });
});

// --- Synthetic: preview / incomplete / determinism ----------------------------------

describe("extractWitnesses — preview, incomplete, determinism (synthetic)", () => {
  it("uncommitted preview: witnesses extracted but labelled preview, never committed evidence", () => {
    const before = usersSessionsBefore();
    const afterPreview = capture({
      uncommittedPreview: true,
      tables: [
        tableCapture({
          name: "users",
          columns: ["id", "email"],
          createSql: USERS_SQL,
          rowCount: 1,
          rows: [{ id: "user_002", email: "b@example.invalid" }],
        }),
        tableCapture({
          name: "sessions",
          columns: ["id", "user_id"],
          createSql: SESSIONS_SQL,
          rowCount: 1,
          rows: [{ id: "session_003", user_id: "user_002" }],
        }),
      ],
      contractChecks: [
        contractCheck({ contractIndex: 0 }),
        contractCheck({
          contractIndex: 1,
          childTable: "members",
          childColumns: ["user_id"],
        }),
      ],
    });
    const out = extract(before, afterPreview, {
      executionStatus: "FAILED",
      transactionOpenAfterError: true,
      afterRollback: null,
      statementLog: [
        { index: 0, sql: "BEGIN;", status: "OK" },
        { index: 1, sql: "DELETE FROM users WHERE id = 'user_001';", status: "OK" },
        { index: 2, sql: "INSERT INTO x SELECT * FROM missing;", status: "FAILED", error: "no such table: missing" },
      ],
    });
    expect(out.preview).toBe(true);
    expect(out.complete).toBe(true);
    expect(idsOf(out)).toEqual(["users:user_001", "sessions:session_001"]);
    expect(out.limitations.join(" ")).toMatch(/uncommitted.*preview/i);
  });

  it("incomplete before capture: no witnesses, complete false (fail-closed)", () => {
    const out = extract(
      capture({ captured: false, captureError: "boom", tables: [] }),
      usersSessionsBefore(),
      {},
    );
    expect(out.complete).toBe(false);
    expect(out.witnesses).toEqual([]);
    expect(out.witnessIds).toEqual([]);
    expect(out.limitations.join(" ")).toMatch(/unprovable/);
  });

  it("null captures: no witnesses, complete false", () => {
    const out = extract(null, null, {});
    expect(out.complete).toBe(false);
    expect(out.witnesses).toEqual([]);
  });

  it("stable order: reversed input finding order yields identical witnesses", () => {
    const before = usersSessionsBefore();
    const after = capture({
      tables: [
        tableCapture({
          name: "sessions",
          columns: ["id", "user_id"],
          createSql: SESSIONS_SQL,
          rowCount: 0,
          rows: [],
        }),
      ],
      contractChecks: [
        contractCheck({ contractIndex: 0, parentExists: false, orphanCount: null }),
        contractCheck({ contractIndex: 1, childTable: "members", childColumns: ["user_id"], childExists: false, parentExists: false, orphanCount: null }),
      ],
    });
    const first = extract(before, after, {
      statementLog: [{ index: 0, sql: "DROP TABLE users;", status: "OK" }],
    });
    const result = fakeResult({ before, after, statementLog: [{ index: 0, sql: "DROP TABLE users;", status: "OK" }] });
    const beforeSnap = normalizeSnapshot(result.before, SPEC);
    const committedSnap = normalizeSnapshot(committedAfterCapture(result), SPEC);
    const schemaDiff = diffSchema(beforeSnap, committedSnap, SPEC);
    const rowDiff = diffRows(beforeSnap, committedSnap, SPEC);
    const rel = checkRelationships(result, SPEC);
    const inv = checkInvariants(result, SPEC);
    const reversed = extractWitnesses({
      result,
      spec: SPEC,
      schemaDiff: { ...schemaDiff, findings: [...schemaDiff.findings].reverse() },
      rowDiff: { ...rowDiff, findings: [...rowDiff.findings].reverse() },
      relationships: { ...rel, findings: [...rel.findings].reverse() },
      invariants: { ...inv, findings: [...inv.findings].reverse() },
    });
    expect(JSON.stringify(reversed.witnesses)).toBe(JSON.stringify(first.witnesses));
    expect(reversed.witnessIds).toEqual(first.witnessIds);
  });
});

// --- Golden对照: 30 fixtures, real runner + T007/T008 + T009 vs oracle ------

describe("golden oracle: T009 witness extraction over the real runner matches expectedWitnessIds (30/30)", () => {
  it.each(FORMAL_FIXTURES)(
    "$fixtureId: witness ids match expectedWitnessIds",
    async (spec) => {
      const expected = loadExpected(spec);
      const sqlite3 = await initForTest();
      const result = runMigration(sqlite3, spec, spec.migrationSql);
      try {
        const beforeSnap = normalizeSnapshot(result.before, spec);
        const committedSnap = normalizeSnapshot(
          committedAfterCapture(result),
          spec,
        );
        const out = extractWitnesses({
          result,
          spec,
          schemaDiff: diffSchema(beforeSnap, committedSnap, spec),
          rowDiff: diffRows(beforeSnap, committedSnap, spec),
          relationships: checkRelationships(result, spec),
          invariants: checkInvariants(result, spec),
        });
        expect(out.complete, `${spec.fixtureId} complete`).toBe(true);
        expect(out.minimal, `${spec.fixtureId} minimal`).toBe(true);
        expect(out.preview, `${spec.fixtureId} preview`).toBe(false);
        expect(out.notMinimalFindingIds, `${spec.fixtureId} notMinimal`).toEqual([]);
        expect(
          out.witnessIds,
          `${spec.fixtureId} witnessIds (expected ${JSON.stringify(expected.expectedWitnessIds)})`,
        ).toEqual(expected.expectedWitnessIds);
        // Every witness row must come from a row the runner actually
        // captured (before or committed-after) — never invented.
        const capturedRows = new Set<string>();
        for (const snap of [beforeSnap, committedSnap]) {
          for (const table of snap.tables.values()) {
            for (const rows of table.rowsByPk.values()) {
              for (const row of rows) {
                capturedRows.add(
                  JSON.stringify([table.name, row]),
                );
              }
            }
          }
        }
        for (const w of out.witnesses) {
          for (const version of [w.before, w.after]) {
            if (version === undefined) continue;
            expect(
              capturedRows.has(JSON.stringify([w.table, version])),
              `${spec.fixtureId} witness ${witnessId(w)} row was captured`,
            ).toBe(true);
          }
        }
        // Safe对照: no witnesses at all.
        if (expected.risk === "safe") {
          expect(out.witnesses, `${spec.fixtureId} safe fixture witnesses`).toEqual([]);
        }
      } finally {
        expect(result.dbDestroyed, `${spec.fixtureId} db destroyed`).toBe(true);
      }
    },
    30000,
  );

  it("per-type hit rates: every defined witness type is 100% golden PASS", async () => {
    // Which fixtures exercise which witness type (from the case map
    // in T009_PROGRESS.md / the golden oracle itself).
    const typeFixtures: Record<string, string[]> = {
      TABLE_DATA_DROPPED: ["MDD-01", "MDD-02", "MDD-14"],
      CASCADE: ["MDD-01", "MDD-02", "MDD-03", "MDD-27"],
      ROW_DELETED: ["MDD-08", "MDD-19", "MDD-21", "MDD-25", "MDD-28"],
      COLUMN_VALUE_DROPPED: ["MDD-13", "MDD-15"],
      ORPHAN_REFERENCE: ["MDD-07", "MDD-08", "MDD-24"],
      UNIQUE_VIOLATION: ["MDD-09"],
      // ROW_VALUE_CHANGED and INVARIANT_FAILED (NOT_NULL/CHECK) have
      // NO golden occurrence in the 30 fixtures: they are covered by
      // the synthetic unit tests above, not by this loop.
    };
    const sqlite3 = await initForTest();
    const failures: string[] = [];
    const totals: Record<string, { pass: number; total: number }> = {};
    for (const spec of FORMAL_FIXTURES) {
      const expected = loadExpected(spec);
      const result = runMigration(sqlite3, spec, spec.migrationSql);
      const beforeSnap = normalizeSnapshot(result.before, spec);
      const committedSnap = normalizeSnapshot(
        committedAfterCapture(result),
        spec,
      );
      const out = extractWitnesses({
        result,
        spec,
        schemaDiff: diffSchema(beforeSnap, committedSnap, spec),
        rowDiff: diffRows(beforeSnap, committedSnap, spec),
        relationships: checkRelationships(result, spec),
        invariants: checkInvariants(result, spec),
      });
      const pass =
        JSON.stringify(out.witnessIds) ===
        JSON.stringify(expected.expectedWitnessIds);
      for (const [kind, ids] of Object.entries(typeFixtures)) {
        if (!ids.includes(spec.fixtureId)) continue;
        totals[kind] ??= { pass: 0, total: 0 };
        totals[kind].total += 1;
        if (pass) totals[kind].pass += 1;
        else failures.push(`${spec.fixtureId} (${kind})`);
      }
      expect(result.dbDestroyed).toBe(true);
    }
    for (const [kind, t] of Object.entries(totals)) {
      expect(
        t.pass,
        `${kind} hit rate ${t.pass}/${t.total} — failures: ${failures.join(", ")}`,
      ).toBe(t.total);
    }
    expect(Object.keys(totals).sort()).toEqual([
      "CASCADE",
      "COLUMN_VALUE_DROPPED",
      "ORPHAN_REFERENCE",
      "ROW_DELETED",
      "TABLE_DATA_DROPPED",
      "UNIQUE_VIOLATION",
    ]);
  });

  it("MDD-09: unique conflict keeps two records under one witness id", async () => {
    const sqlite3 = await initForTest();
    const spec = FORMAL_FIXTURES.find((s) => s.fixtureId === "MDD-09");
    expect(spec).toBeDefined();
    const result = runMigration(sqlite3, spec as FixtureSpec, (spec as FixtureSpec).migrationSql);
    const beforeSnap = normalizeSnapshot(result.before, spec as FixtureSpec);
    const committedSnap = normalizeSnapshot(
      committedAfterCapture(result),
      spec as FixtureSpec,
    );
    const out = extractWitnesses({
      result,
      spec: spec as FixtureSpec,
      schemaDiff: diffSchema(beforeSnap, committedSnap, spec as FixtureSpec),
      rowDiff: diffRows(beforeSnap, committedSnap, spec as FixtureSpec),
      relationships: checkRelationships(result, spec as FixtureSpec),
      invariants: checkInvariants(result, spec as FixtureSpec),
    });
    expect(out.witnessIds).toEqual(["members:org_001,user_001"]);
    expect(out.witnesses).toHaveLength(2);
    expect(out.witnesses.map((w) => w.after?.role).sort()).toEqual([
      "admin",
      "member",
    ]);
  });

  it("MDD-24: fk-check orphan resolves to the first violating session row", async () => {
    const sqlite3 = await initForTest();
    const spec = FORMAL_FIXTURES.find((s) => s.fixtureId === "MDD-24");
    expect(spec).toBeDefined();
    const result = runMigration(sqlite3, spec as FixtureSpec, (spec as FixtureSpec).migrationSql);
    const beforeSnap = normalizeSnapshot(result.before, spec as FixtureSpec);
    const committedSnap = normalizeSnapshot(
      committedAfterCapture(result),
      spec as FixtureSpec,
    );
    const out = extractWitnesses({
      result,
      spec: spec as FixtureSpec,
      schemaDiff: diffSchema(beforeSnap, committedSnap, spec as FixtureSpec),
      rowDiff: diffRows(beforeSnap, committedSnap, spec as FixtureSpec),
      relationships: checkRelationships(result, spec as FixtureSpec),
      invariants: checkInvariants(result, spec as FixtureSpec),
    });
    expect(out.witnessIds).toEqual(["sessions:session_001"]);
    const fkFinding = out.findings.find((f) =>
      f.findingId.startsWith("ORPHAN_REFERENCE:fk-check:"),
    );
    expect(fkFinding?.witness).toHaveLength(1);
    expect(fkFinding?.witness[0].after?.user_id).toBe("user_001");
  });
});
