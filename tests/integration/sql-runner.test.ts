// P041-T006 — SQL Runner tests (vitest, node environment).
//
// Runs the REAL runner against the REAL SQLite WASM module via the T003
// adapter: no mocks, no stubs. Coverage, per the T006 card and plan §7.3:
//   - dangerous-SQL rejection before execution (ATTACH / DETACH /
//     load_extension / PRAGMA writable_schema=ON / PRAGMA with a file
//     path / VACUUM INTO), and the allow-list (PRAGMA foreign_keys=ON/OFF
//     above all, plus keywords that only appear inside strings/comments);
//   - all 30 formal fixtures through runMigration, compared against the
//     hand-computed golden oracle in the sibling .expected.json:
//     execution status, SQLite error presence, transaction state after an
//     error, before/after row counts (at-failure + after-rollback for the
//     explicit-transaction fixture MDD-26), PK-matched row diff, FK check
//     violations, contract orphans, dropped/added tables, temp tables
//     (MDD-28), column-value loss, witness resolution, probe-table
//     exclusion, and clean destroy after every run;
//   - timeout and in-thread cancellation: a long recursive-CTE query is
//     interrupted mid-execution by the progress handler and reported
//     INCOMPLETE, never NO_KNOWN_DAMAGE. The cross-thread cancel (flag
//     set from another thread while the SQL runs) is in
//     partial-failure.test.ts.

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { FixtureSpec } from "../../src/core/types";
import { assembleReportForSql } from "../../src/core/report";
import { diffSchema } from "../../src/core/schema-diff";
import {
  committedAfterCapture,
  normalizeSnapshot,
} from "../../src/core/snapshot";
import { witnessId } from "../../src/core/witness";
import { FORMAL_FIXTURES, getFixtureSpec } from "../../src/fixtures/manifest";
import { EXPECTED_SQLITE_VERSION, initSqlite } from "../../src/worker/sqlite-bootstrap";
import { getLiveDbCount } from "../../src/worker/db-factory";
import {
  PROBE_TABLE,
  runMigration,
  splitStatements,
  validateMigrationSql,
  type StateCapture,
} from "../../src/worker/sql-runner";

const wasmFsPath = createRequire(import.meta.url).resolve(
  "@sqlite.org/sqlite-wasm/sqlite3.wasm",
);

/** First-call init with the vitest locateFile override (cached after). */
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
  title: string;
  expectedExecution: "SUCCEEDED" | "FAILED";
  expectedImpact: string;
  expectedWitnessIds: string[];
  rowCountsBefore: Record<string, number>;
  rowCountsAfter: Record<string, number>;
  rowsDeleted: number;
  rowsInserted: number;
  rowsChanged: number;
  foreignKeyViolations: number;
  orphanReferences: number;
  tablesDropped: string[];
  tablesAdded: string[];
  transactionOpenAfterError: boolean;
  rowCountsAtFailure?: Record<string, number>;
  rowCountsAfterRollback?: Record<string, number>;
  columnValuesDropped?: Record<string, number>;
  tempTablesAtFailure?: Record<string, number>;
  notes: string;
};

function loadExpected(spec: FixtureSpec): ExpectedOracle {
  const slug = spec.fixtureId.toLowerCase();
  const path = join(
    TEST_DIR,
    "..",
    "..",
    "src",
    "fixtures",
    FAMILY_DIR[spec.family],
    `${slug}.expected.json`,
  );
  return JSON.parse(readFileSync(path, "utf8")) as ExpectedOracle;
}

// --- Test-side row-diff over runner captures (PK-matched, common columns
// only — mirrors the T005 oracle logic, so it verifies capture fidelity
// without re-implementing the T007 diff module). ---------------------------

type RowMap = Map<string, Record<string, unknown>[]>;

function rowKey(
  table: string,
  pk: string[],
  row: Record<string, unknown>,
): string {
  return `${table}\0${JSON.stringify(pk.map((c) => row[c]))}`;
}

function rowsByKey(
  capture: StateCapture,
  spec: FixtureSpec,
): { rows: RowMap; columns: Record<string, string[]> } {
  const rows: RowMap = new Map();
  const columns: Record<string, string[]> = {};
  for (const table of capture.tables) {
    columns[table.name] = table.columns;
    const pk = spec.primaryKeys[table.name] ?? table.columns;
    for (const row of table.rows) {
      const key = rowKey(
        table.name,
        pk,
        row as Record<string, unknown>,
      );
      const list = rows.get(key) ?? [];
      list.push(row as Record<string, unknown>);
      rows.set(key, list);
    }
  }
  return { rows, columns };
}

function rowDiff(
  before: StateCapture,
  after: StateCapture,
  spec: FixtureSpec,
): [number, number, number] {
  const b = rowsByKey(before, spec);
  const a = rowsByKey(after, spec);
  const canon = (
    snap: { rows: RowMap; columns: Record<string, string[]> },
    other: { columns: Record<string, string[]> },
    table: string,
    row: Record<string, unknown>,
  ): string => {
    const common = (snap.columns[table] ?? []).filter((c) =>
      (other.columns[table] ?? []).includes(c),
    );
    return JSON.stringify(
      common.map((c) => [c, typeof row[c], row[c] === null ? null : row[c]]),
    );
  };
  let deleted = 0;
  let inserted = 0;
  let changed = 0;
  const keys = new Set([...b.rows.keys(), ...a.rows.keys()]);
  for (const key of keys) {
    const table = key.split("\0")[0];
    const bv = (b.rows.get(key) ?? []).map((r) => canon(b, a, table, r));
    const av = (a.rows.get(key) ?? []).map((r) => canon(a, b, table, r));
    const bCount = new Map<string, number>();
    const aCount = new Map<string, number>();
    for (const v of bv) bCount.set(v, (bCount.get(v) ?? 0) + 1);
    for (const v of av) aCount.set(v, (aCount.get(v) ?? 0) + 1);
    let matched = 0;
    for (const [v, n] of bCount) matched += Math.min(n, aCount.get(v) ?? 0);
    const rb = bv.length - matched;
    const ra = av.length - matched;
    const ch = Math.min(rb, ra);
    changed += ch;
    deleted += rb - ch;
    inserted += ra - ch;
  }
  return [deleted, inserted, changed];
}

/** Non-null before values in columns that no longer exist after. */
function columnValuesDropped(
  before: StateCapture,
  after: StateCapture,
  spec: FixtureSpec,
): Record<string, number> {
  const out: Record<string, number> = {};
  const b = rowsByKey(before, spec);
  const a = rowsByKey(after, spec);
  for (const [key, rows] of b.rows) {
    const table = key.split("\0")[0];
    if (!a.rows.has(key)) continue;
    const dropped = (b.columns[table] ?? []).filter(
      (c) => !(a.columns[table] ?? []).includes(c),
    );
    for (const row of rows) {
      for (const col of dropped) {
        if (row[col] !== null && row[col] !== undefined) {
          const k = `${table}.${col}`;
          out[k] = (out[k] ?? 0) + 1;
        }
      }
    }
  }
  return out;
}

/** The probe table must not appear anywhere in a capture. */
function assertNoProbeTable(capture: StateCapture, label: string): void {
  expect(
    capture.tables.map((t) => t.name),
    `${label} tables`,
  ).not.toContain(PROBE_TABLE);
  expect(
    capture.tempTables.map((t) => t.name),
    `${label} temp tables`,
  ).not.toContain(PROBE_TABLE);
  expect(Object.keys(capture.rowCounts), `${label} rowCounts`).not.toContain(
    PROBE_TABLE,
  );
  for (const table of capture.tables) {
    expect(table.rows.length, `${label} ${table.name} rows`).toBe(
      table.rowCount,
    );
  }
}

// --- Dangerous-SQL rejection -------------------------------------------------

describe("dangerous SQL is rejected before execution (book §9.2)", () => {
  const spec = getFixtureSpec("MDD-30")!;

  it("rejects the GPT R1 repro ATTACH(':memory:') at the runMigration layer; no database is created or attached", async () => {
    // FIX-FR1-02 (P1-R1-02), end-to-end level: the exact repro SQL
    // from GPT R1 §三. Pre-fix this sailed through validation and
    // executed (database_list showed `auxiliary`); post-fix the run
    // is rejected before any database is created, so there is nothing
    // for it to attach to — dbInstanceId null, no live database.
    const sql = "ATTACH(':memory:') AS auxiliary;";
    expect(validateMigrationSql(sql).map((r) => r.rule)).toEqual([
      "ATTACH",
    ]);
    const sqlite3 = await initForTest();
    const result = runMigration(sqlite3, spec, sql);
    expect(result.rejected).toBe(true);
    expect(result.rejections).toHaveLength(1);
    expect(result.rejections[0].rule).toBe("ATTACH");
    expect(result.executionStatus).toBe("FAILED");
    expect(result.sqliteError).toMatch(/ATTACH is forbidden/);
    expect(result.statementLog).toEqual([]);
    expect(result.dbInstanceId).toBeNull();
    expect(result.dbDestroyed).toBe(true);
    expect(getLiveDbCount()).toBe(0);
  });

  it("does not reject malformed VACUUM('x') at validation; SQLite itself fails it", async () => {
    // FIX-FR1-02: VACUUM('x') is not valid SQLite (VACUUM takes no
    // parenthesised argument), but it has no INTO, so the validator
    // must not fire — the legal `VACUUM;` next door must stay
    // allowed, and the malformed form fails on SQLite's own error.
    expect(validateMigrationSql("VACUUM('x');")).toEqual([]);
    const sqlite3 = await initForTest();
    const result = runMigration(sqlite3, spec, "VACUUM('x');");
    expect(result.rejected).toBe(false);
    expect(result.executionStatus).toBe("FAILED");
    expect(result.sqliteError).toMatch(/syntax error/i);
    expect(result.failedStatementIndex).toBe(0);
    expect(getLiveDbCount()).toBe(0);
  });

  it.each([
    ["ATTACH DATABASE 'x.db' AS x;", "ATTACH"],
    ["ATTACH 'x.db' AS x;", "ATTACH"],
    ["DETACH DATABASE x;", "DETACH"],
    ["SELECT load_extension('./evil.so');", "LOAD_EXTENSION"],
    ["PRAGMA writable_schema = ON;", "PRAGMA_WRITABLE_SCHEMA"],
    ["PRAGMA main.writable_schema = 1;", "PRAGMA_WRITABLE_SCHEMA"],
    ["PRAGMA writable_schema(ON);", "PRAGMA_WRITABLE_SCHEMA"],
    ["PRAGMA writable_schema = 'ON';", "PRAGMA_WRITABLE_SCHEMA"],
    // FIX-R1 (T013 P1-1): quoted pragma names, non-1 truthy values,
    // double-quoted (DQS) file paths, trigger-body load_extension.
    ['PRAGMA "writable_schema"=ON;', "PRAGMA_WRITABLE_SCHEMA"],
    ["PRAGMA [writable_schema]=ON;", "PRAGMA_WRITABLE_SCHEMA"],
    ["PRAGMA `writable_schema`=ON;", "PRAGMA_WRITABLE_SCHEMA"],
    ['PRAGMA main."writable_schema"=ON;', "PRAGMA_WRITABLE_SCHEMA"],
    ["PRAGMA writable_schema=2;", "PRAGMA_WRITABLE_SCHEMA"],
    ["PRAGMA writable_schema=0x1;", "PRAGMA_WRITABLE_SCHEMA"],
    ['PRAGMA temp_store_directory="/tmp";', "PRAGMA_FILE_PATH"],
    [
      "CREATE TRIGGER trg AFTER INSERT ON items BEGIN SELECT load_extension('./e.so'); END;",
      "LOAD_EXTENSION",
    ],
    ["PRAGMA temp_store_directory = '/tmp';", "PRAGMA_FILE_PATH"],
    ["VACUUM INTO 'backup.db';", "VACUUM_INTO"],
    // FIX-FR1-02 (P1-R1-02): first keyword glued to `(` / quotes /
    // comments — the old whitespace split read `ATTACH(` and missed it.
    ["ATTACH(':memory:') AS auxiliary;", "ATTACH"],
    ["ATTACH (':memory:') AS auxiliary;", "ATTACH"],
    ["attach(':memory:') AS auxiliary;", "ATTACH"],
    ["Attach(':memory:') AS auxiliary;", "ATTACH"],
    ["  ATTACH(':memory:') AS auxiliary;", "ATTACH"],
    ["\tATTACH(':memory:') AS auxiliary;", "ATTACH"],
    ["\nATTACH(':memory:') AS auxiliary;", "ATTACH"],
    ["-- leading comment\nATTACH(':memory:') AS auxiliary;", "ATTACH"],
    ["/* leading comment */ ATTACH(':memory:') AS auxiliary;", "ATTACH"],
    ['ATTACH ":memory:" AS auxiliary;', "ATTACH"],
    ["ATTACH `x.db` AS aux;", "ATTACH"],
    ["ATTACH [x.db] AS aux;", "ATTACH"],
    ["DETACH('aux');", "DETACH"],
    ["DETACH x;", "DETACH"],
    ["detach x;", "DETACH"],
    ["VACUUM main INTO 'x.db';", "VACUUM_INTO"],
    ["vacuum into 'x.db';", "VACUUM_INTO"],
    ["SELECT load_extension ('./x.so');", "LOAD_EXTENSION"],
    // FIX-R2-01 (GPT R2 P2-R2-01): quoted function names are calls
    // in SQLite, but codeOnly() blanks quoted spans — the old regex
    // missed them. All three quoting forms, plus case variation,
    // a space before the paren, and a trigger body.
    ["SELECT \"load_extension\"('./evil.so');", "LOAD_EXTENSION"],
    ["SELECT `load_extension`('./evil.so');", "LOAD_EXTENSION"],
    ["SELECT [load_extension]('./evil.so');", "LOAD_EXTENSION"],
    ["SELECT \"LOAD_EXTENSION\"('./evil.so');", "LOAD_EXTENSION"],
    ["SELECT \"load_extension\" ('./evil.so');", "LOAD_EXTENSION"],
    [
      "CREATE TRIGGER trg AFTER INSERT ON items BEGIN SELECT \"load_extension\"('./e.so'); END;",
      "LOAD_EXTENSION",
    ],
  ])("rejects %s (%s)", async (sql, rule) => {
    expect(validateMigrationSql(sql).map((r) => r.rule)).toEqual([rule]);
    const sqlite3 = await initForTest();
    const result = runMigration(sqlite3, spec, sql);
    expect(result.rejected).toBe(true);
    expect(result.rejections).toHaveLength(1);
    expect(result.rejections[0].rule).toBe(rule);
    expect(result.executionStatus).toBe("FAILED");
    expect(result.sqliteError).toMatch(/.+/);
    expect(result.statementLog).toEqual([]);
    // No database was created for a rejected run, and none is left live.
    expect(result.dbInstanceId).toBeNull();
    expect(result.dbDestroyed).toBe(true);
    expect(getLiveDbCount()).toBe(0);
  });

  it("rejects a dangerous statement in the middle; nothing executes", async () => {
    const sql = "SELECT 1; ATTACH 'x.db' AS x; SELECT 2;";
    expect(validateMigrationSql(sql)).toHaveLength(1);
    expect(validateMigrationSql(sql)[0].statementIndex).toBe(1);
    const sqlite3 = await initForTest();
    const result = runMigration(sqlite3, spec, sql);
    expect(result.rejected).toBe(true);
    expect(result.statementLog).toEqual([]);
    expect(result.dbInstanceId).toBeNull();
    expect(getLiveDbCount()).toBe(0);
  });

  it.each([
    "PRAGMA foreign_keys = OFF; PRAGMA foreign_keys = ON;",
    "PRAGMA journal_mode = WAL;",
    "PRAGMA writable_schema = OFF;",
    "PRAGMA writable_schema;",
    // FIX-R1 (T013 P1-1): explicit falsy values stay allowed, quoted
    // or bare — only non-falsy enables are rejected.
    "PRAGMA writable_schema = 0;",
    "PRAGMA writable_schema = 'OFF';",
    'PRAGMA "writable_schema" = 0;',
    "PRAGMA foreign_keys=ON;",
    "SELECT 1;",
    "INSERT INTO items (id, name, price_cents) VALUES ('x', 'ATTACH ''quoted''', 1);",
    "SELECT 'load_extension(''x'')';",
    // FIX-R2-01: a quoted load_extension with no `(` after it is a
    // name, not a call; a quoted call inside a string literal or a
    // comment is not a call either. (Note: `CREATE TABLE
    // "load_extension" (...)` is still rejected — the name is
    // followed by `(`, exactly like the bare form before this fix;
    // a table literally named load_extension is pathological and
    // fail-closed rejection is the safe direction.)
    "SELECT 'x' AS \"load_extension\";",
    "SELECT '\"load_extension\"(''x'')';",
    "/* \"load_extension\"('x') */ SELECT 1;",
    "-- \"load_extension\"('x')\nSELECT 1;",
    "-- ATTACH 'x.db' AS x;\nSELECT 1;",
    "/* DETACH DATABASE x; */ SELECT 1;",
    // FIX-FR1-02: bare VACUUM stays legal; ATTACH as a substring of
    // an identifier, or inside a string / comment, stays allowed.
    "VACUUM;",
    "VACUUM main;",
    "CREATE TABLE attached_items (id TEXT PRIMARY KEY); INSERT INTO attached_items VALUES ('a');",
    "SELECT 'ATTACH';",
    "-- comment with ATTACH(':memory:')\nSELECT 1;",
    "/* ATTACH(':memory:') */ SELECT 1;",
    "SELECT 'attach(''x'')';",
  ])("allows %s", async (sql) => {
    expect(validateMigrationSql(sql)).toEqual([]);
    const sqlite3 = await initForTest();
    const result = runMigration(sqlite3, spec, sql);
    expect(result.rejected).toBe(false);
    expect(result.executionStatus).toBe("SUCCEEDED");
    expect(result.dbDestroyed).toBe(true);
    expect(getLiveDbCount()).toBe(0);
  });

  it("rejects SQL over the 256 KiB limit before execution", async () => {
    const sql = `-- ${"x".repeat(262144)}`;
    const sqlite3 = await initForTest();
    const result = runMigration(sqlite3, spec, sql);
    expect(result.rejected).toBe(true);
    expect(result.executionStatus).toBe("FAILED");
    expect(result.sqliteError).toMatch(/over the 262144 byte limit/);
    expect(result.dbInstanceId).toBeNull();
    expect(getLiveDbCount()).toBe(0);
  });
});

// --- Golden oracle: all 30 fixtures through the runner ---------------------

describe("golden oracle: all 30 fixtures through runMigration", () => {
  it.each(FORMAL_FIXTURES)(
    "$fixtureId: $expectedExecution / $expectedImpact",
    async (spec) => {
      const expected = loadExpected(spec);
      const sqlite3 = await initForTest();
      const result = runMigration(sqlite3, spec, spec.migrationSql);

      expect(result.fixtureId).toBe(spec.fixtureId);
      expect(result.executionStatus, `${spec.fixtureId} execution`).toBe(
        expected.expectedExecution,
      );
      if (expected.expectedExecution === "FAILED") {
        expect(result.sqliteError, `${spec.fixtureId} sqlite error`).toMatch(
          /.+/,
        );
        expect(result.failedStatementIndex).not.toBeNull();
        expect(result.failedStatement).toMatch(/.+/);
      } else {
        expect(result.sqliteError).toBeNull();
        expect(result.failedStatementIndex).toBeNull();
      }
      // Execution stops at the first failure: a FAILED run logs exactly
      // the statements up to and including the failing one; a SUCCEEDED
      // run logs all of them.
      const totalStatements = splitStatements(spec.migrationSql).length;
      if (expected.expectedExecution === "FAILED") {
        expect(
          result.statementLog.length,
          `${spec.fixtureId} statement count`,
        ).toBe((result.failedStatementIndex ?? -1) + 1);
        expect(
          result.statementLog.length,
          `${spec.fixtureId} stopped before the end`,
        ).toBeLessThanOrEqual(totalStatements);
      } else {
        expect(
          result.statementLog.length,
          `${spec.fixtureId} statement count`,
        ).toBe(totalStatements);
      }

      // Transaction state after an error, read on the same connection.
      expect(
        result.transactionOpenAfterError,
        `${spec.fixtureId} transactionOpenAfterError`,
      ).toBe(expected.transactionOpenAfterError);
      if (expected.transactionOpenAfterError) {
        expect(result.transactionStateAfterError?.autocommit).toBe(0);
        expect(result.transactionStateAfterError?.txnStateName).toBe("WRITE");
      }

      // Before / after captures exist, are complete, and exclude the probe.
      expect(result.before).not.toBeNull();
      expect(result.after).not.toBeNull();
      expect(result.before!.captured).toBe(true);
      expect(result.after!.captured).toBe(true);
      expect(result.probeTablePresentDuringRun).toBe(true);
      assertNoProbeTable(result.before!, `${spec.fixtureId} before`);
      assertNoProbeTable(result.after!, `${spec.fixtureId} after`);
      if (result.afterRollback !== null) {
        assertNoProbeTable(result.afterRollback, `${spec.fixtureId} rollback`);
      }
      expect(result.before!.foreignKeysEnabled).toBe(true);
      expect(
        result.after!.foreignKeysEnabled,
        `${spec.fixtureId} foreign_keys left on`,
      ).toBe(true);

      expect(result.before!.rowCounts, `${spec.fixtureId} rows before`).toEqual(
        expected.rowCountsBefore,
      );
      const atFailure =
        expected.rowCountsAtFailure ?? expected.rowCountsAfter;
      expect(result.after!.rowCounts, `${spec.fixtureId} rows after`).toEqual(
        atFailure,
      );
      expect(
        result.after!.uncommittedPreview,
        `${spec.fixtureId} uncommitted preview`,
      ).toBe(expected.transactionOpenAfterError);

      // The committed view: after-rollback when a rollback happened.
      const committedAfter = result.afterRollback ?? result.after!;
      if (expected.rowCountsAtFailure) {
        expect(result.rolledBack).toBe(true);
        expect(result.afterRollback).not.toBeNull();
        expect(
          result.afterRollback!.rowCounts,
          `${spec.fixtureId} rows after rollback`,
        ).toEqual(expected.rowCountsAfterRollback);
        expect(
          result.afterRollback!.uncommittedPreview,
          `${spec.fixtureId} rollback capture is committed`,
        ).toBe(false);
      } else {
        expect(result.rolledBack).toBe(false);
        expect(result.afterRollback).toBeNull();
      }
      expect(
        committedAfter.rowCounts,
        `${spec.fixtureId} committed row counts`,
      ).toEqual(expected.rowCountsAfter);

      // Row diff over the runner's captures matches the oracle.
      const [deleted, inserted, changed] = rowDiff(
        result.before!,
        committedAfter,
        spec,
      );
      expect(deleted, `${spec.fixtureId} rowsDeleted`).toBe(
        expected.rowsDeleted,
      );
      expect(inserted, `${spec.fixtureId} rowsInserted`).toBe(
        expected.rowsInserted,
      );
      expect(changed, `${spec.fixtureId} rowsChanged`).toBe(
        expected.rowsChanged,
      );
      expect(
        columnValuesDropped(result.before!, committedAfter, spec),
        `${spec.fixtureId} columnValuesDropped`,
      ).toEqual(expected.columnValuesDropped ?? {});

      // FK check + contract orphans (both axes, never one alone).
      expect(
        result.after!.foreignKeyViolations.length,
        `${spec.fixtureId} foreign_key_check`,
      ).toBe(expected.foreignKeyViolations);
      const orphans = result.after!.contractChecks.reduce(
        (sum, c) => sum + (c.orphanCount ?? 0),
        0,
      );
      expect(orphans, `${spec.fixtureId} contract orphans`).toBe(
        expected.orphanReferences,
      );

      // Tables dropped / added, judged on the committed view.
      const beforeTables = result
        .before!.tables.map((t) => t.name)
        .sort();
      const afterTables = committedAfter.tables.map((t) => t.name).sort();
      expect(
        beforeTables.filter((t) => !afterTables.includes(t)),
        `${spec.fixtureId} tablesDropped`,
      ).toEqual([...expected.tablesDropped].sort());
      expect(
        afterTables.filter((t) => !beforeTables.includes(t)),
        `${spec.fixtureId} tablesAdded`,
      ).toEqual([...expected.tablesAdded].sort());

      // Temp tables left behind at failure (MDD-28).
      if (expected.tempTablesAtFailure) {
        for (const [tempTable, rows] of Object.entries(
          expected.tempTablesAtFailure,
        )) {
          const found = result.after!.tempTables.find(
            (t) => t.name === tempTable,
          );
          expect(found, `${spec.fixtureId} temp table ${tempTable}`).toBeDefined();
          expect(found!.rowCount).toBe(rows);
        }
      }

      // Witnesses resolve to before-snapshot rows; DATA_LOSS witnesses
      // must be gone in the committed view (or their table lost
      // non-null column values).
      const beforeKeys = rowsByKey(result.before!, spec).rows;
      const afterKeys = rowsByKey(committedAfter, spec).rows;
      const dropped = columnValuesDropped(
        result.before!,
        committedAfter,
        spec,
      );
      for (const wid of expected.expectedWitnessIds) {
        const [table, pkstr] = wid.split(":");
        const pk = spec.primaryKeys[table];
        const key = `${table}\0${JSON.stringify(pkstr.split(","))}`;
        expect(
          beforeKeys.has(key),
          `${spec.fixtureId} witness ${wid} in before`,
        ).toBe(true);
        if (expected.expectedImpact === "DATA_LOSS") {
          const gone =
            !afterKeys.has(key) ||
            committedAfter.rowCounts[table] === undefined;
          const colLoss = Object.keys(dropped).some((k) =>
            k.startsWith(`${table}.`),
          );
          expect(
            gone || colLoss,
            `${spec.fixtureId} witness ${wid} proves loss`,
          ).toBe(true);
        }
      }

      // Cleanup: the run's database is destroyed, nothing leaks.
      expect(result.dbDestroyed, `${spec.fixtureId} db destroyed`).toBe(true);
      expect(getLiveDbCount(), `${spec.fixtureId} live DBs`).toBe(0);
    },
    30000,
  );
});

// --- Timeout / cancellation --------------------------------------------------

/** Long pure-computation SQL: 50M recursive-CTE iterations, ~21s uninterrupted, no storage growth. */
const LONG_SQL =
  "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c WHERE x < 50000000) SELECT COUNT(*) FROM c;";

describe("timeout and cancellation fail closed to INCOMPLETE", () => {
  const spec = getFixtureSpec("MDD-30")!;

  it("run timeout interrupts the statement: INCOMPLETE, never NO_KNOWN_DAMAGE", async () => {
    const sqlite3 = await initForTest();
    const result = runMigration(sqlite3, spec, LONG_SQL, {
      runId: "timeout-probe",
      timeoutMs: 200,
    });
    expect(result.executionStatus).toBe("INCOMPLETE");
    expect(result.timedOut).toBe(true);
    expect(result.cancelled).toBe(false);
    expect(result.incompleteReason).toBe("timeout");
    expect(result.sqliteError).toMatch(/interrupt/i);
    expect(result.progressHandlerCalls).toBeGreaterThan(0);
    // Far quicker than the ~21s the query takes uninterrupted.
    expect(result.durationMs).toBeLessThan(10000);
    expect(result.dbDestroyed).toBe(true);
    expect(getLiveDbCount()).toBe(0);
  });

  it("cancel token trips mid-run: INCOMPLETE with cancelled=true", async () => {
    const sqlite3 = await initForTest();
    let handlerCalls = 0;
    const token = {
      isCancelled: () => {
        handlerCalls += 1;
        return handlerCalls > 5;
      },
    };
    const result = runMigration(sqlite3, spec, LONG_SQL, {
      runId: "cancel-probe",
      timeoutMs: 60000,
      cancelToken: token,
    });
    expect(result.executionStatus).toBe("INCOMPLETE");
    expect(result.cancelled).toBe(true);
    expect(result.timedOut).toBe(false);
    expect(result.incompleteReason).toBe("cancelled");
    expect(result.sqliteError).toMatch(/interrupt/i);
    expect(result.durationMs).toBeLessThan(10000);
    expect(result.dbDestroyed).toBe(true);
    expect(getLiveDbCount()).toBe(0);
  });

  // FIX-R2 (T013 P2-1): the after-capture runs AFTER the progress
  // handler is cleared, so a timeout mid-migration must not break
  // the failure-time evidence on a large table. 2000 rows is the
  // MAX_ROWS cap: every row is captured, and the capture SELECT is
  // long enough (pre-fix) for the still-installed handler to
  // interrupt it once the deadline has passed.
  it("timeout on a 2000-row table: after-capture still completes, reason names the timeout", async () => {
    const sqlite3 = await initForTest();
    const bigSpec: FixtureSpec = {
      fixtureId: "TEST-BIG-01",
      title: "2000-row table for the P2-1 timeout probe",
      family: "constraints",
      schemaSql: "CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT);",
      seedSql:
        "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c WHERE x < 2000) " +
        "INSERT INTO t SELECT x, 'v' FROM c;",
      migrationSql: "",
      primaryKeys: { t: ["id"] },
      relationshipContracts: [],
      invariants: [],
      expectedExecution: "SUCCEEDED",
      expectedImpact: "NO_KNOWN_DAMAGE",
      expectedWitnessIds: [],
    };
    const result = runMigration(sqlite3, bigSpec, LONG_SQL, {
      runId: "timeout-big-table",
      timeoutMs: 1000,
    });
    expect(result.executionStatus).toBe("INCOMPLETE");
    expect(result.timedOut).toBe(true);
    expect(result.cancelled).toBe(false);
    // The cause is the timeout, not a capture failure.
    expect(result.incompleteReason).toBe("timeout");
    expect(result.sqliteError).toMatch(/interrupt/i);
    // Failure-time evidence survived: the after-capture ran without
    // the (expired) progress handler and captured all 2000 rows.
    expect(result.after).not.toBeNull();
    expect(result.after!.captured).toBe(true);
    expect(result.after!.captureError).toBeNull();
    expect(result.after!.rowCounts).toEqual({ t: 2000 });
    expect(result.after!.tables).toHaveLength(1);
    expect(result.after!.tables[0].rows).toHaveLength(2000);
    expect(result.after!.tables[0].rowsTruncated).toBe(false);
    expect(result.before!.rowCounts).toEqual({ t: 2000 });
    expect(result.durationMs).toBeLessThan(10000);
    expect(result.dbDestroyed).toBe(true);
    expect(getLiveDbCount()).toBe(0);
  }, 30000);
});

// --- Index capture (T006-FIX-1, book §10.3) ---------------------------------
//
// Real SQLite WASM: PRAGMA index_list / index_info plus the
// sqlite_master index entries, cross-checked, on before and after
// captures. The diff-side consumption is in tests/unit/index-diff.test.ts.

describe("index capture (T006-FIX-1)", () => {
  const spec = getFixtureSpec("MDD-30")!; // items(id TEXT PK, name, price_cents)

  it("captures a standalone CREATE INDEX in after, with ordered columns and origin 'c'", async () => {
    const sqlite3 = await initForTest();
    const result = runMigration(
      sqlite3,
      spec,
      "CREATE INDEX idx_items_name ON items(name);",
      { runId: "idx-create" },
    );
    expect(result.executionStatus).toBe("SUCCEEDED");
    expect(result.before!.captured).toBe(true);
    expect(result.after!.captured).toBe(true);
    // Before has only the TEXT PRIMARY KEY autoindex of items(id);
    // the created index appears only after.
    expect((result.before!.indexes ?? []).map((i) => i.name)).not.toContain(
      "idx_items_name",
    );
    expect(
      (result.before!.indexes ?? []).filter((i) => i.origin === "pk"),
    ).toHaveLength(1);
    const created = (result.after!.indexes ?? []).filter(
      (i) => i.name === "idx_items_name",
    );
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      table: "items",
      columns: ["name"],
      unique: false,
      origin: "c",
      partial: false,
    });
    expect(created[0].createSql).toMatch(/CREATE INDEX idx_items_name ON items\(name\)/);
    expect(getLiveDbCount()).toBe(0);
  });

  it("captures CREATE UNIQUE INDEX with unique=true", async () => {
    const sqlite3 = await initForTest();
    const result = runMigration(
      sqlite3,
      spec,
      "CREATE UNIQUE INDEX idx_items_name_u ON items(name);",
      { runId: "idx-unique" },
    );
    expect(result.executionStatus).toBe("SUCCEEDED");
    const created = (result.after!.indexes ?? []).filter(
      (i) => i.name === "idx_items_name_u",
    );
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      table: "items",
      columns: ["name"],
      unique: true,
      origin: "c",
    });
    expect(getLiveDbCount()).toBe(0);
  });

  it("captures a composite index with column order preserved", async () => {
    const sqlite3 = await initForTest();
    const result = runMigration(
      sqlite3,
      spec,
      "CREATE INDEX idx_items_pn ON items(price_cents, name);",
      { runId: "idx-composite" },
    );
    expect(result.executionStatus).toBe("SUCCEEDED");
    const created = (result.after!.indexes ?? []).filter(
      (i) => i.name === "idx_items_pn",
    );
    expect(created).toHaveLength(1);
    expect(created[0].columns).toEqual(["price_cents", "name"]);
    expect(getLiveDbCount()).toBe(0);
  });

  it("captures UNIQUE-constraint and PRIMARY KEY autoindexes with their origins", async () => {
    const sqlite3 = await initForTest();
    // MDD-12: users.email has a UNIQUE constraint, members has a
    // composite PRIMARY KEY — both imply SQLite autoindexes.
    const mdd12 = getFixtureSpec("MDD-12")!;
    const result = runMigration(sqlite3, mdd12, "SELECT 1;", {
      runId: "idx-autoindex",
    });
    expect(result.executionStatus).toBe("SUCCEEDED");
    const before = result.before!.indexes ?? [];
    const uniqueAuto = before.filter((i) => i.origin === "u");
    expect(uniqueAuto).toHaveLength(1);
    expect(uniqueAuto[0]).toMatchObject({
      table: "users",
      columns: ["email"],
      unique: true,
    });
    expect(uniqueAuto[0].name).toMatch(/^sqlite_autoindex_users_/);
    expect(uniqueAuto[0].createSql).toBeNull();
    const pkAutos = before.filter((i) => i.origin === "pk");
    expect(pkAutos.length).toBeGreaterThanOrEqual(1);
    expect(pkAutos.map((i) => i.table).sort()).toContain("members");
    expect(getLiveDbCount()).toBe(0);
  });

  it("a dropped index disappears from the after capture", async () => {
    const sqlite3 = await initForTest();
    const result = runMigration(
      sqlite3,
      spec,
      "CREATE INDEX idx_a ON items(name);" +
        "CREATE INDEX idx_b ON items(price_cents);" +
        "DROP INDEX idx_a;",
      { runId: "idx-drop" },
    );
    expect(result.executionStatus).toBe("SUCCEEDED");
    const names = (result.after!.indexes ?? []).map((i) => i.name);
    expect(names).toContain("idx_b");
    expect(names).not.toContain("idx_a");
    expect(getLiveDbCount()).toBe(0);
  });

  it("captures TEMP-table indexes separately from main indexes", async () => {
    const sqlite3 = await initForTest();
    const result = runMigration(
      sqlite3,
      spec,
      "CREATE TEMP TABLE tmp_items AS SELECT * FROM items;" +
        "CREATE INDEX idx_tmp ON tmp_items(name);",
      { runId: "idx-temp" },
    );
    expect(result.executionStatus).toBe("SUCCEEDED");
    const temp = (result.after!.tempIndexes ?? []).filter(
      (i) => i.name === "idx_tmp",
    );
    expect(temp).toHaveLength(1);
    expect(temp[0]).toMatchObject({ table: "tmp_items", columns: ["name"] });
    expect((result.after!.indexes ?? []).map((i) => i.name)).not.toContain(
      "idx_tmp",
    );
    expect(getLiveDbCount()).toBe(0);
  });

  it("keeps an expression index's definition in createSql (no plain columns)", async () => {
    const sqlite3 = await initForTest();
    const result = runMigration(
      sqlite3,
      spec,
      "CREATE INDEX idx_lower ON items(lower(name));",
      { runId: "idx-expr" },
    );
    expect(result.executionStatus).toBe("SUCCEEDED");
    const created = (result.after!.indexes ?? []).filter(
      (i) => i.name === "idx_lower",
    );
    expect(created).toHaveLength(1);
    expect(created[0].columns).toEqual([]);
    expect(created[0].createSql).toMatch(/lower\(name\)/);
    expect(getLiveDbCount()).toBe(0);
  });

  it("an index created inside a failed explicit transaction shows in the uncommitted preview only", async () => {
    const sqlite3 = await initForTest();
    const result = runMigration(
      sqlite3,
      spec,
      "BEGIN;" +
        "CREATE INDEX idx_txn ON items(name);" +
        "INSERT INTO missing_table VALUES (1);",
      { runId: "idx-txn" },
    );
    expect(result.executionStatus).toBe("FAILED");
    expect(result.transactionOpenAfterError).toBe(true);
    expect((result.after!.indexes ?? []).map((i) => i.name)).toContain("idx_txn");
    expect(result.afterRollback).not.toBeNull();
    expect(
      (result.afterRollback!.indexes ?? []).map((i) => i.name),
    ).not.toContain("idx_txn");
    expect(getLiveDbCount()).toBe(0);
  });

  it("never reports an index on the probe table", async () => {
    const sqlite3 = await initForTest();
    const result = runMigration(
      sqlite3,
      spec,
      "CREATE INDEX idx_items_name ON items(name);",
      { runId: "idx-probe" },
    );
    expect(result.executionStatus).toBe("SUCCEEDED");
    for (const capture of [result.before!, result.after!]) {
      expect(
        [...(capture.indexes ?? []), ...(capture.tempIndexes ?? [])].map(
          (i) => i.table,
        ),
      ).not.toContain(PROBE_TABLE);
    }
    expect(getLiveDbCount()).toBe(0);
  });
});

// --- TEMP shadowing keeps main/temp schema identity (FIX-FR1-01, GPT R1 P0) --
//
// Before the fix, captureTable / captureIndexes / the contract checks
// issued unqualified `PRAGMA table_info` / `PRAGMA index_list` /
// `PRAGMA index_info` / `SELECT ... FROM "name"` queries, which resolve
// a TEMP table first: a TEMP table named `users` made the main `users`
// capture return the TEMP table's columns and rows, so a committed
// `DELETE FROM main.users` was reported as 0 rows deleted /
// NO_KNOWN_DAMAGE. Every capture query is now qualified with the
// table's own schema (`main.` / `temp.`); these tests pin that on the
// real WASM engine, at capture level and at report level.

describe("TEMP shadowing keeps main/temp schema identity (FIX-FR1-01)", () => {
  /** GPT R1 P0 repro, verbatim: TEMP users shadows main users. */
  const SHADOW_SPEC: FixtureSpec = {
    fixtureId: "FIX-FR1-01-SHADOW",
    title: "TEMP users shadows main users; committed delete must be seen",
    family: "transactions",
    schemaSql: [
      "PRAGMA foreign_keys = ON;",
      "CREATE TABLE users (",
      "  id TEXT PRIMARY KEY,",
      "  email TEXT NOT NULL UNIQUE",
      ");",
    ].join("\n"),
    seedSql: [
      "INSERT INTO users (id, email) VALUES ('user_001', 'demo@example.invalid');",
      "INSERT INTO users (id, email) VALUES ('user_002', 'second@example.invalid');",
    ].join("\n"),
    migrationSql: [
      "CREATE TEMP TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE);",
      "INSERT INTO temp.users SELECT * FROM main.users;",
      "DELETE FROM main.users WHERE id = 'user_001';",
    ].join("\n"),
    primaryKeys: { users: ["id"] },
    relationshipContracts: [],
    invariants: [],
    expectedExecution: "SUCCEEDED",
    expectedImpact: "DATA_LOSS",
    expectedWitnessIds: ["users:user_001"],
  };

  it("GPT R1 P0 repro: the committed delete of main.users is DATA_LOSS with a user_001 witness", async () => {
    const sqlite3 = await initForTest();
    const result = runMigration(sqlite3, SHADOW_SPEC, SHADOW_SPEC.migrationSql, {
      runId: "fix-fr1-01-shadow",
    });
    expect(result.executionStatus).toBe("SUCCEEDED");
    expect(result.sqliteError).toBeNull();
    expect(result.after).not.toBeNull();
    expect(result.after!.captured).toBe(true);
    // Capture level: main capture read main.users (1 row, user_002),
    // not the shadowing temp.users (2 rows).
    const mainUsers = result.after!.tables.find((t) => t.name === "users");
    expect(mainUsers).toBeDefined();
    expect(mainUsers!.columns).toEqual(["id", "email"]);
    expect(mainUsers!.rowCount).toBe(1);
    expect(mainUsers!.rows).toEqual([
      { id: "user_002", email: "second@example.invalid" },
    ]);
    const tempUsers = result.after!.tempTables.find((t) => t.name === "users");
    expect(tempUsers).toBeDefined();
    expect(tempUsers!.rowCount).toBe(2);
    expect(result.after!.rowCounts).toEqual({ users: 1 });
    // Report level: the delete is damage, with the user_001 witness.
    const report = await assembleReportForSql({
      result,
      spec: SHADOW_SPEC,
      migrationSql: SHADOW_SPEC.migrationSql,
      sqliteVersion: EXPECTED_SQLITE_VERSION,
      runId: result.runId,
      startedAt: new Date().toISOString(),
    });
    expect(report.impactStatus).toBe("DATA_LOSS");
    expect(report.rowDiffSummary.rowsDeleted).toBe(1);
    expect(report.witnesses.map((w) => witnessId(w))).toContain(
      "users:user_001",
    );
    expect(getLiveDbCount()).toBe(0);
  });

  it("variant: TEMP table with different columns + TEMP index shadowing the main index name", async () => {
    const sqlite3 = await initForTest();
    const spec = getFixtureSpec("MDD-28")!; // users(id TEXT PK, email UNIQUE), user_001/user_002
    const result = runMigration(
      sqlite3,
      spec,
      "CREATE INDEX idx_users_email ON users(email);" +
        "CREATE TEMP TABLE users (id TEXT PRIMARY KEY, othercol INT);" +
        "INSERT INTO temp.users VALUES ('t1', 7);" +
        "CREATE INDEX idx_users_email ON users(othercol);" +
        "DELETE FROM main.users WHERE id = 'user_001';",
      { runId: "fix-fr1-01-variant-index" },
    );
    expect(result.executionStatus).toBe("SUCCEEDED");
    expect(result.after).not.toBeNull();
    expect(result.after!.captured).toBe(true);
    // Main snapshot is the main table, not the shadowing TEMP table.
    const mainUsers = result.after!.tables.find((t) => t.name === "users");
    expect(mainUsers).toBeDefined();
    expect(mainUsers!.columns).toEqual(["id", "email"]);
    expect(mainUsers!.rowCount).toBe(1);
    expect(mainUsers!.rows).toEqual([
      { id: "user_002", email: "second@example.invalid" },
    ]);
    const tempUsers = result.after!.tempTables.find((t) => t.name === "users");
    expect(tempUsers).toBeDefined();
    expect(tempUsers!.columns).toEqual(["id", "othercol"]);
    expect(tempUsers!.rowCount).toBe(1);
    expect(tempUsers!.rows).toEqual([{ id: "t1", othercol: 7 }]);
    // Same index name in both schemas: each capture reports its own
    // schema's columns — the main index is on (email), not (othercol).
    const mainIdx = (result.after!.indexes ?? []).filter(
      (i) => i.name === "idx_users_email",
    );
    expect(mainIdx).toHaveLength(1);
    expect(mainIdx[0]).toMatchObject({ table: "users", columns: ["email"] });
    const tempIdx = (result.after!.tempIndexes ?? []).filter(
      (i) => i.name === "idx_users_email",
    );
    expect(tempIdx).toHaveLength(1);
    expect(tempIdx[0]).toMatchObject({
      table: "users",
      columns: ["othercol"],
    });
    const report = await assembleReportForSql({
      result,
      spec,
      migrationSql:
        "CREATE INDEX idx_users_email ON users(email);" +
        "CREATE TEMP TABLE users (id TEXT PRIMARY KEY, othercol INT);" +
        "INSERT INTO temp.users VALUES ('t1', 7);" +
        "CREATE INDEX idx_users_email ON users(othercol);" +
        "DELETE FROM main.users WHERE id = 'user_001';",
      sqliteVersion: EXPECTED_SQLITE_VERSION,
      runId: result.runId,
      startedAt: new Date().toISOString(),
    });
    expect(report.impactStatus).toBe("DATA_LOSS");
    expect(report.rowDiffSummary.rowsDeleted).toBe(1);
    expect(report.witnesses.map((w) => witnessId(w))).toContain(
      "users:user_001",
    );
    expect(getLiveDbCount()).toBe(0);
  });

  it("variant: TEMP table shadowing main.users without the declared PK column still captures", async () => {
    const sqlite3 = await initForTest();
    const spec = getFixtureSpec("MDD-28")!;
    const result = runMigration(
      sqlite3,
      spec,
      "CREATE TEMP TABLE users (othercol INT);" +
        "INSERT INTO temp.users VALUES (7);" +
        "DELETE FROM main.users WHERE id = 'user_001';",
      { runId: "fix-fr1-01-variant-nopk" },
    );
    // The TEMP table has no `id` column, so the fixture PK cannot order
    // its rows; the capture must omit ORDER BY for it rather than throw
    // and fail the whole run closed.
    expect(result.executionStatus).toBe("SUCCEEDED");
    expect(result.after).not.toBeNull();
    expect(result.after!.captured).toBe(true);
    const mainUsers = result.after!.tables.find((t) => t.name === "users");
    expect(mainUsers).toBeDefined();
    expect(mainUsers!.rowCount).toBe(1);
    expect(mainUsers!.rows).toEqual([
      { id: "user_002", email: "second@example.invalid" },
    ]);
    const tempUsers = result.after!.tempTables.find((t) => t.name === "users");
    expect(tempUsers).toBeDefined();
    expect(tempUsers!.columns).toEqual(["othercol"]);
    expect(tempUsers!.rows).toEqual([{ othercol: 7 }]);
    const report = await assembleReportForSql({
      result,
      spec,
      migrationSql:
        "CREATE TEMP TABLE users (othercol INT);" +
        "INSERT INTO temp.users VALUES (7);" +
        "DELETE FROM main.users WHERE id = 'user_001';",
      sqliteVersion: EXPECTED_SQLITE_VERSION,
      runId: result.runId,
      startedAt: new Date().toISOString(),
    });
    expect(report.impactStatus).toBe("DATA_LOSS");
    expect(report.rowDiffSummary.rowsDeleted).toBe(1);
    expect(getLiveDbCount()).toBe(0);
  });
});

// --- NOT IN misses orphans when the parent key contains NULL (FIX-FR1-03, GPT R1 P1) --
//
// `'user_999' NOT IN (NULL, ...)` is UNKNOWN, not TRUE, so a child row
// referencing a missing parent key was filtered out of the contract
// check whenever any parent key value was NULL. The check is now a
// correlated NOT EXISTS with per-column `=`; the NULL-child guard is
// unchanged (a NULL child FK means "no reference", not an orphan),
// and COUNT and sampling share one FROM/WHERE so they cannot disagree.
// These tests pin the fix on the real WASM engine, at capture level
// and at report level. The frozen MDD-25 golden is untouched: the
// repro runs against the MDD-25 schema/seed with its own migration
// SQL, never against MDD-25's own migration.

describe("NULL parent key no longer hides orphans (FIX-FR1-03)", () => {
  /** GPT R1 P1 repro, verbatim: NULL parent PK + orphan session_004. */
  const NULL_PARENT_SQL = [
    "PRAGMA foreign_keys=OFF;",
    "CREATE TABLE new_sessions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL);",
    "INSERT INTO new_sessions SELECT * FROM sessions;",
    "DROP TABLE sessions;",
    "ALTER TABLE new_sessions RENAME TO sessions;",
    "INSERT INTO users(id,email) VALUES (NULL,'null@example.invalid');",
    "INSERT INTO sessions VALUES ('session_004','user_999');",
  ].join("\n");

  it("GPT R1 P1 repro: session_004 -> user_999 is an orphan with a witness, RELATIONSHIP_BREAK", async () => {
    const sqlite3 = await initForTest();
    const spec = getFixtureSpec("MDD-25")!;
    const result = runMigration(sqlite3, spec, NULL_PARENT_SQL, {
      runId: "fix-fr1-03-repro",
    });
    expect(result.executionStatus).toBe("SUCCEEDED");
    expect(result.sqliteError).toBeNull();
    expect(result.after).not.toBeNull();
    expect(result.after!.captured).toBe(true);
    // Before state: no orphans (all three seeded sessions are valid).
    expect(result.before!.contractChecks[0].orphanCount).toBe(0);
    // Capture level: exactly one orphan, witnessed by session_004.
    expect(result.after!.contractChecks).toHaveLength(1);
    expect(result.after!.contractChecks[0].orphanCount).toBe(1);
    expect(result.after!.contractChecks[0].sampleOrphans).toEqual([
      { id: "session_004", user_id: "user_999" },
    ]);
    // Report level: ORPHAN_REFERENCE, not NO_KNOWN_DAMAGE.
    const report = await assembleReportForSql({
      result,
      spec,
      migrationSql: NULL_PARENT_SQL,
      sqliteVersion: EXPECTED_SQLITE_VERSION,
      runId: result.runId,
      startedAt: new Date().toISOString(),
    });
    expect(report.impactStatus).toBe("RELATIONSHIP_BREAK");
    expect(
      report.findings.filter((f) => f.kind === "ORPHAN_REFERENCE"),
    ).toHaveLength(1);
    expect(report.findings[0].findingId).toBe(
      "ORPHAN_REFERENCE:contract:sessions->users",
    );
    expect(report.findings[0].severity).toBe("high");
    expect(report.findings[0].witness).toEqual([
      {
        table: "sessions",
        pk: { id: "session_004" },
        after: { id: "session_004", user_id: "user_999" },
      },
    ]);
    expect(report.witnesses.map((w) => witnessId(w))).toContain(
      "sessions:session_004",
    );
    expect(getLiveDbCount()).toBe(0);
  });

  it("variant: NULL parent key + several orphan children — count and sample agree", async () => {
    const sqlite3 = await initForTest();
    const spec = getFixtureSpec("MDD-25")!;
    const sql =
      NULL_PARENT_SQL +
      "INSERT INTO sessions VALUES ('session_005','user_998');" +
      "INSERT INTO sessions VALUES ('session_006','user_999');";
    const result = runMigration(sqlite3, spec, sql, {
      runId: "fix-fr1-03-variant-multi",
    });
    expect(result.executionStatus).toBe("SUCCEEDED");
    expect(result.after!.contractChecks[0].orphanCount).toBe(3);
    expect(
      result.after!.contractChecks[0].sampleOrphans.map((r) => r["id"]),
    ).toEqual(["session_004", "session_005", "session_006"]);
    // The valid seeded sessions are not orphans.
    expect(
      result.after!.contractChecks[0].sampleOrphans.map((r) => r["id"]),
    ).not.toContain("session_001");
    const report = await assembleReportForSql({
      result,
      spec,
      migrationSql: sql,
      sqliteVersion: EXPECTED_SQLITE_VERSION,
      runId: result.runId,
      startedAt: new Date().toISOString(),
    });
    expect(report.impactStatus).toBe("RELATIONSHIP_BREAK");
    // T009 minimises each ORPHAN_REFERENCE:contract finding (and the
    // flat witness list) to one witness row, so the report proves the
    // break with the first orphan; the full count and sample live in
    // the capture-level contract check asserted above. The finding
    // summary still states the full count.
    const orphanFinding = report.findings.find(
      (f) => f.kind === "ORPHAN_REFERENCE",
    );
    expect(orphanFinding).toBeDefined();
    expect(orphanFinding!.summary).toMatch(/3 row\(s\) in sessions/);
    expect(orphanFinding!.witness).toEqual([
      {
        table: "sessions",
        pk: { id: "session_004" },
        after: { id: "session_004", user_id: "user_999" },
      },
    ]);
    expect(report.witnesses.map((w) => witnessId(w))).toContain(
      "sessions:session_004",
    );
    expect(getLiveDbCount()).toBe(0);
  });

  it("variant: a child FK column that is NULL is not an orphan (guard still works)", async () => {
    const sqlite3 = await initForTest();
    // Nullable FK column, no declared FK (contract-only, as in the
    // rebuilt-sessions repro): the NULL child row and the orphan row
    // are distinguished by the guard, not by FK enforcement.
    const spec: FixtureSpec = {
      fixtureId: "FIX-FR1-03-NULL-CHILD",
      title: "NULL child FK is no reference; only the missing-key row is an orphan",
      family: "transactions",
      schemaSql: [
        "PRAGMA foreign_keys = ON;",
        "CREATE TABLE users (",
        "  id TEXT PRIMARY KEY,",
        "  email TEXT NOT NULL UNIQUE",
        ");",
        "CREATE TABLE events (",
        "  id TEXT PRIMARY KEY,",
        "  user_id TEXT",
        ");",
      ].join("\n"),
      seedSql: [
        "INSERT INTO users (id, email) VALUES ('user_001', 'demo@example.invalid');",
        "INSERT INTO events (id, user_id) VALUES ('event_001', 'user_001');",
        "INSERT INTO events (id, user_id) VALUES ('event_002', NULL);",
      ].join("\n"),
      migrationSql: "",
      primaryKeys: { users: ["id"], events: ["id"] },
      relationshipContracts: [
        {
          childTable: "events",
          childColumns: ["user_id"],
          parentTable: "users",
          parentColumns: ["id"],
          onDelete: "CASCADE",
        },
      ],
      invariants: [],
      expectedExecution: "SUCCEEDED",
      expectedImpact: "RELATIONSHIP_BREAK",
      expectedWitnessIds: ["events:event_003"],
    };
    const sql =
      "INSERT INTO users(id,email) VALUES (NULL,'null@example.invalid');" +
      "INSERT INTO events VALUES ('event_003','user_999');";
    const result = runMigration(sqlite3, spec, sql, {
      runId: "fix-fr1-03-variant-nullchild",
    });
    expect(result.executionStatus).toBe("SUCCEEDED");
    // Before state: the NULL child row (event_002) is not an orphan.
    expect(result.before!.contractChecks[0].orphanCount).toBe(0);
    // After: only event_003 counts; event_002 stays excluded even
    // though the parent table now contains a NULL key.
    expect(result.after!.contractChecks[0].orphanCount).toBe(1);
    expect(result.after!.contractChecks[0].sampleOrphans).toEqual([
      { id: "event_003", user_id: "user_999" },
    ]);
    const report = await assembleReportForSql({
      result,
      spec,
      migrationSql: sql,
      sqliteVersion: EXPECTED_SQLITE_VERSION,
      runId: result.runId,
      startedAt: new Date().toISOString(),
    });
    expect(report.impactStatus).toBe("RELATIONSHIP_BREAK");
    expect(report.witnesses.map((w) => witnessId(w))).toContain(
      "events:event_003",
    );
    expect(report.witnesses.map((w) => witnessId(w))).not.toContain(
      "events:event_002",
    );
    expect(getLiveDbCount()).toBe(0);
  });

  it("variant: composite key — one column matching and the other NULL/unmatched is an orphan", async () => {
    const sqlite3 = await initForTest();
    // Composite parent key (a, b); the contract pairs both columns.
    // Parent gains a NULL-key row (NULL, '9'); children link_002
    // (a matches, b does not) and link_003 (neither matches) are
    // orphans, link_004 (exact match) is not.
    const spec: FixtureSpec = {
      fixtureId: "FIX-FR1-03-COMPOSITE",
      title: "Composite-key contract with a NULL parent key row",
      family: "many_to_many",
      schemaSql: [
        "PRAGMA foreign_keys = ON;",
        "CREATE TABLE pairs (",
        "  a TEXT,",
        "  b TEXT,",
        "  PRIMARY KEY (a, b)",
        ");",
        "CREATE TABLE links (",
        "  id TEXT PRIMARY KEY,",
        "  a TEXT NOT NULL,",
        "  b TEXT NOT NULL,",
        "  note TEXT NOT NULL",
        ");",
      ].join("\n"),
      seedSql: [
        "INSERT INTO pairs (a, b) VALUES ('1', '1');",
        "INSERT INTO pairs (a, b) VALUES ('1', '2');",
        "INSERT INTO links (id, a, b, note) VALUES ('link_001', '1', '1', 'valid');",
      ].join("\n"),
      migrationSql: "",
      primaryKeys: { pairs: ["a", "b"], links: ["id"] },
      relationshipContracts: [
        {
          childTable: "links",
          childColumns: ["a", "b"],
          parentTable: "pairs",
          parentColumns: ["a", "b"],
          onDelete: "CASCADE",
        },
      ],
      invariants: [],
      expectedExecution: "SUCCEEDED",
      expectedImpact: "RELATIONSHIP_BREAK",
      expectedWitnessIds: ["links:link_002"],
    };
    const sql =
      "INSERT INTO pairs VALUES (NULL, '9');" +
      "INSERT INTO links VALUES ('link_002', '1', '9', 'a matches, b does not');" +
      "INSERT INTO links VALUES ('link_003', '2', '2', 'neither matches');" +
      "INSERT INTO links VALUES ('link_004', '1', '2', 'exact match');";
    const result = runMigration(sqlite3, spec, sql, {
      runId: "fix-fr1-03-variant-composite",
    });
    expect(result.executionStatus).toBe("SUCCEEDED");
    expect(result.before!.contractChecks[0].orphanCount).toBe(0);
    expect(result.after!.contractChecks[0].orphanCount).toBe(2);
    expect(
      result.after!.contractChecks[0].sampleOrphans.map((r) => r["id"]),
    ).toEqual(["link_002", "link_003"]);
    const report = await assembleReportForSql({
      result,
      spec,
      migrationSql: sql,
      sqliteVersion: EXPECTED_SQLITE_VERSION,
      runId: result.runId,
      startedAt: new Date().toISOString(),
    });
    expect(report.impactStatus).toBe("RELATIONSHIP_BREAK");
    // T009 minimises each ORPHAN_REFERENCE:contract finding (and the
    // flat witness list) to one witness row; the full count and sample
    // live in the capture-level contract check asserted above.
    const orphanFinding = report.findings.find(
      (f) => f.kind === "ORPHAN_REFERENCE",
    );
    expect(orphanFinding).toBeDefined();
    expect(orphanFinding!.summary).toMatch(/2 row\(s\) in links/);
    expect(orphanFinding!.witness).toEqual([
      {
        table: "links",
        pk: { id: "link_002" },
        after: { id: "link_002", a: "1", b: "9", note: "a matches, b does not" },
      },
    ]);
    expect(report.witnesses.map((w) => witnessId(w))).toContain(
      "links:link_002",
    );
    expect(report.witnesses.map((w) => witnessId(w))).not.toContain(
      "links:link_004",
    );
    expect(getLiveDbCount()).toBe(0);
  });
});

describe("FIX-FR1-04: index-only change, PK removal, rename + uncommitted success", () => {
  it("P2-R1-02 (MDD-30 variant): a pure CREATE INDEX is TABLE_CHANGED, not TABLE_UNCHANGED", async () => {
    const sqlite3 = await initForTest();
    const spec = getFixtureSpec("MDD-30")!;
    const sql = "CREATE INDEX idx_only ON items(name);";
    const result = runMigration(sqlite3, spec, sql, {
      runId: "fix-fr1-04-r1-02",
    });
    expect(result.executionStatus).toBe("SUCCEEDED");
    expect(result.sqliteError).toBeNull();
    const beforeSnap = normalizeSnapshot(result.before, spec);
    const committedSnap = normalizeSnapshot(
      committedAfterCapture(result),
      spec,
    );
    const schemaDiff = diffSchema(beforeSnap, committedSnap, spec);
    const items = schemaDiff.tables.find((t) => t.table === "items");
    expect(items?.indexesAdded).toEqual(["index:idx_only on items(name)"]);
    expect(items?.indexesRemoved).toEqual([]);
    expect(items?.change).toBe("TABLE_CHANGED");
    const report = await assembleReportForSql({
      result,
      spec,
      migrationSql: sql,
      sqliteVersion: EXPECTED_SQLITE_VERSION,
      runId: result.runId,
      startedAt: new Date().toISOString(),
    });
    expect(report.impactStatus).toBe("NO_KNOWN_DAMAGE");
    expect(report.tableDiffs).toEqual([
      {
        table: "items",
        change: "TABLE_CHANGED",
        columnsAdded: [],
        columnsRemoved: [],
      },
    ]);
    expect(getLiveDbCount()).toBe(0);
  });

  it("P2-R1-02 (MDD-09): a rebuilt table without its PK reports primaryKeyChanged, keeps its CONSTRAINT_REGRESSION verdict", async () => {
    const sqlite3 = await initForTest();
    const spec = getFixtureSpec("MDD-09")!;
    const result = runMigration(sqlite3, spec, spec.migrationSql, {
      runId: "fix-fr1-04-r1-02-mdd09",
    });
    expect(result.executionStatus).toBe("SUCCEEDED");
    const beforeSnap = normalizeSnapshot(result.before, spec);
    const committedSnap = normalizeSnapshot(
      committedAfterCapture(result),
      spec,
    );
    const schemaDiff = diffSchema(beforeSnap, committedSnap, spec);
    const members = schemaDiff.tables.find((t) => t.table === "members");
    // The PK constraint is gone: parsed PK is null on the after side.
    expect(members?.primaryKeyBefore).toEqual(["org_id", "user_id"]);
    expect(members?.primaryKeyAfter).toBeNull();
    expect(members?.primaryKeyChanged).toBe(true);
    // ...but the declared PK columns still identify rows, so the
    // duplicate pair is still detected (not misreported as deletions)
    // and no identity uncertainty is raised.
    expect(schemaDiff.identityUncertain).toBe(false);
    const report = await assembleReportForSql({
      result,
      spec,
      migrationSql: spec.migrationSql,
      sqliteVersion: EXPECTED_SQLITE_VERSION,
      runId: result.runId,
      startedAt: new Date().toISOString(),
    });
    expect(report.impactStatus).toBe("CONSTRAINT_REGRESSION");
    expect(report.rowDiffSummary.rowsDeleted).toBe(0);
    expect(report.rowDiffSummary.rowsInserted).toBe(1);
    expect(report.witnesses.map((w) => witnessId(w))).toContain(
      "members:org_001,user_001",
    );
    expect(getLiveDbCount()).toBe(0);
  });

  it("P2-R1-03 (MDD-26 variant): table + PK column renamed together reports IDENTITY_MAPPING_UNCERTAIN, not DATA_LOSS", async () => {
    const sqlite3 = await initForTest();
    const spec = getFixtureSpec("MDD-26")!;
    const sql = [
      "ALTER TABLE legacy_items RENAME COLUMN id TO item_id;",
      "ALTER TABLE legacy_items RENAME TO migrated_items;",
    ].join("\n");
    const result = runMigration(sqlite3, spec, sql, {
      runId: "fix-fr1-04-r1-03",
    });
    expect(result.executionStatus).toBe("SUCCEEDED");
    expect(result.sqliteError).toBeNull();
    const report = await assembleReportForSql({
      result,
      spec,
      migrationSql: sql,
      sqliteVersion: EXPECTED_SQLITE_VERSION,
      runId: result.runId,
      startedAt: new Date().toISOString(),
    });
    // Rows are still reported separately (no rename inference), but
    // the impact is UNPROVABLE — never a 3-deleted/3-inserted
    // DATA_LOSS claim.
    expect(report.rowDiffSummary.rowsDeleted).toBe(3);
    expect(report.rowDiffSummary.rowsInserted).toBe(3);
    expect(
      report.findings.some(
        (f) =>
          f.kind === "IDENTITY_MAPPING_UNCERTAIN" &&
          f.findingId ===
            "IDENTITY_MAPPING_UNCERTAIN:legacy_items~migrated_items",
      ),
    ).toBe(true);
    expect(report.impactStatus).toBe("UNPROVABLE");
    expect(getLiveDbCount()).toBe(0);
  });

  it("P2-R1-04 (MDD-26 variant): SUCCEEDED with an explicit transaction left open reports the uncommitted state", async () => {
    const sqlite3 = await initForTest();
    const spec = getFixtureSpec("MDD-26")!;
    const sql = "BEGIN; DROP TABLE legacy_items;";
    const result = runMigration(sqlite3, spec, sql, {
      runId: "fix-fr1-04-r1-04",
    });
    expect(result.executionStatus).toBe("SUCCEEDED");
    expect(result.sqliteError).toBeNull();
    expect(result.transactionOpenAfterRun).toBe(true);
    expect(result.transactionOpenAfterError).toBe(false);
    // Cleanup rolled the open transaction back: committed state is intact.
    expect(result.afterRollback).not.toBeNull();
    expect(result.afterRollback!.rowCounts).toEqual({ legacy_items: 3 });
    const report = await assembleReportForSql({
      result,
      spec,
      migrationSql: sql,
      sqliteVersion: EXPECTED_SQLITE_VERSION,
      runId: result.runId,
      startedAt: new Date().toISOString(),
    });
    expect(report.impactStatus).toBe("NO_KNOWN_DAMAGE");
    expect(report.rowDiffSummary.rowsDeleted).toBe(0);
    expect(report.transactionOpenAfterError).toBe(false);
    expect(
      report.limitations.some((l) => l.startsWith("uncommitted:")),
    ).toBe(true);
    expect(getLiveDbCount()).toBe(0);
  });
});
