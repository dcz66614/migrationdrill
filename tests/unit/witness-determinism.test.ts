// P041-T009 — witness determinism tests (vitest, node).
//
// The book §10.5 rule: "候选记录按表名、主键规范化 JSON 的字典序排序，
// 选取第一组满足 witness predicate 的记录，确保相同输入得到相同
// witness", and §14: same input 100 times -> same finding and witness
// (time fields excluded). Two layers:
//   1. Pure-function determinism: the same synthetic input extracted
//      100 times yields byte-identical JSON.
//   2. End-to-end determinism: every formal fixture run twice through
//      the REAL runner (fresh SQLite init each time) yields identical
//      witness JSON.

import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import type { FixtureSpec } from "../../src/core/types";
import { FORMAL_FIXTURES } from "../../src/fixtures/manifest";
import {
  committedAfterCapture,
  normalizeSnapshot,
} from "../../src/core/snapshot";
import { diffSchema } from "../../src/core/schema-diff";
import { diffRows } from "../../src/core/row-diff";
import { checkRelationships } from "../../src/core/relationship-check";
import { checkInvariants } from "../../src/core/invariant-check";
import { extractWitnesses } from "../../src/core/witness";
import { initSqlite } from "../../src/worker/sqlite-bootstrap";
import {
  runMigration,
  type RunnerResult,
  type StateCapture,
} from "../../src/worker/sql-runner";

const wasmFsPath = createRequire(import.meta.url).resolve(
  "@sqlite.org/sqlite-wasm/sqlite3.wasm",
);

function initForTest() {
  return initSqlite({ locateFile: () => wasmFsPath });
}

function extractForRun(result: RunnerResult, spec: FixtureSpec) {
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

// A fixed synthetic input for the 100-iteration pure-function check:
// MDD-01 shape (table drop + cascade) built from captures.
const SPEC: FixtureSpec = {
  fixtureId: "TEST-WIT-DET",
  title: "test",
  family: "cascade",
  schemaSql: "",
  seedSql: "",
  migrationSql: "",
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
  expectedImpact: "DATA_LOSS",
  expectedWitnessIds: ["users:user_001", "sessions:session_001"],
};

const USERS_SQL =
  "CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE)";
const SESSIONS_SQL =
  "CREATE TABLE sessions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE)";

function fixedInput() {
  const before: StateCapture = {
    captured: true,
    captureError: null,
    uncommittedPreview: false,
    tables: [
      {
        name: "users",
        rowCount: 2,
        columns: ["id", "email"],
        createSql: USERS_SQL,
        rows: [
          { id: "user_001", email: "a@example.invalid" },
          { id: "user_002", email: "b@example.invalid" },
        ],
        rowsTruncated: false,
      },
      {
        name: "sessions",
        rowCount: 3,
        columns: ["id", "user_id"],
        createSql: SESSIONS_SQL,
        rows: [
          { id: "session_001", user_id: "user_001" },
          { id: "session_002", user_id: "user_001" },
          { id: "session_003", user_id: "user_002" },
        ],
        rowsTruncated: false,
      },
    ],
    tempTables: [],
    rowCounts: { users: 2, sessions: 3 },
    foreignKeyViolations: [],
    contractChecks: [
      {
        contractIndex: 0,
        childTable: "sessions",
        childColumns: ["user_id"],
        parentTable: "users",
        parentColumns: ["id"],
        childExists: true,
        parentExists: false,
        orphanCount: null,
        sampleOrphans: [],
      },
    ],
    foreignKeysEnabled: true,
  };
  const after: StateCapture = {
    captured: true,
    captureError: null,
    uncommittedPreview: false,
    // MDD-01 shape: the users table is dropped; the sessions table
    // survives the rebuild but holds 0 rows (cascade-emptied).
    tables: [
      {
        name: "sessions",
        rowCount: 0,
        columns: ["id", "user_id"],
        createSql: SESSIONS_SQL,
        rows: [],
        rowsTruncated: false,
      },
    ],
    tempTables: [],
    rowCounts: { sessions: 0 },
    foreignKeyViolations: [],
    contractChecks: [
      {
        contractIndex: 0,
        childTable: "sessions",
        childColumns: ["user_id"],
        parentTable: "users",
        parentColumns: ["id"],
        childExists: true,
        parentExists: false,
        orphanCount: null,
        sampleOrphans: [],
      },
    ],
    foreignKeysEnabled: true,
  };
  const result: RunnerResult = {
    runId: "run-det",
    fixtureId: SPEC.fixtureId,
    executionStatus: "SUCCEEDED",
    sqliteError: null,
    failedStatementIndex: null,
    failedStatement: null,
    statementLog: [{ index: 0, sql: "DROP TABLE users;", status: "OK" }],
    transactionOpenAfterError: false,
    transactionStateAfterError: null,
    transactionOpenAfterRun: false,
    before,
    after,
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
  };
  return { result, spec: SPEC };
}

describe("witness determinism — pure function, 100 iterations", () => {
  it("same input 100 times: byte-identical witness JSON", () => {
    const { result, spec } = fixedInput();
    const first = extractForRun(result, spec);
    expect(first.witnessIds).toEqual([
      "users:user_001",
      "sessions:session_001",
    ]);
    const firstJson = JSON.stringify(first);
    for (let i = 0; i < 100; i += 1) {
      const again = extractForRun(result, spec);
      expect(JSON.stringify(again)).toBe(firstJson);
    }
  });

  it("candidate order does not matter: shuffled input rows give the same witnesses", () => {
    const { result, spec } = fixedInput();
    const first = extractForRun(result, spec);
    // Reverse the row order inside every captured table (a
    // permutation of the input that must not change the output).
    const shuffled: RunnerResult = {
      ...result,
      before:
        result.before === null
          ? null
          : {
              ...result.before,
              tables: result.before.tables.map((t) => ({
                ...t,
                rows: [...t.rows].reverse(),
              })),
            },
    };
    const second = extractForRun(shuffled, spec);
    expect(JSON.stringify(second.witnesses)).toBe(
      JSON.stringify(first.witnesses),
    );
    expect(second.witnessIds).toEqual(first.witnessIds);
  });
});

describe("witness determinism — real runner, 30/30 fixtures run twice", () => {
  it.each(FORMAL_FIXTURES)(
    "$fixtureId: two independent real runs give identical witnesses",
    async (spec) => {
      const first = await (async () => {
        const sqlite3 = await initForTest();
        const result = runMigration(sqlite3, spec, spec.migrationSql);
        expect(result.dbDestroyed).toBe(true);
        return extractForRun(result, spec);
      })();
      const second = await (async () => {
        const sqlite3 = await initForTest();
        const result = runMigration(sqlite3, spec, spec.migrationSql);
        expect(result.dbDestroyed).toBe(true);
        return extractForRun(result, spec);
      })();
      expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    },
    30000,
  );
});
