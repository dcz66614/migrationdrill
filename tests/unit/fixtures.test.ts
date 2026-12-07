// P041-T005 — 30 fixed fixtures + golden oracle tests (vitest, node).
//
// Runs every formal scenario against the REAL SQLite WASM module via the
// T003 adapter (initSqlite / createMemoryDb / readTransactionState): no
// mocks, no stubs. For each fixture it replays schema + seed + migration
// statement by statement (the T006 runner does not exist yet, so the test
// splits statements itself with a quote-aware splitter) and compares the
// live result against the hand-computed golden oracle in the sibling
// .expected.json:
//   - execution status (SUCCEEDED / FAILED) and SQLite error presence;
//   - transaction state after an error (open vs autocommit);
//   - per-table row counts before / after (and at failure + after
//     rollback for the explicit-transaction fixture MDD-26);
//   - PK-matched row diff (deleted / inserted / changed, common columns
//     only — a dropped or added column is not a value change; column
//     loss is checked separately as columnValuesDropped);
//   - PRAGMA foreign_key_check violations and fixture relationship
//     contract orphans (both axes: the check alone never proves a
//     retargeted FK safe, book section 10.4);
//   - temp tables left behind at failure (MDD-28);
//   - every expected witness id resolves to a row in the before snapshot,
//     and for DATA_LOSS at least one witness row is gone (or its table
//     lost non-null column values) after the migration.
//
// The oracle numbers themselves were first verified against real SQLite
// semantics with an independent Python sqlite3 differential check
// (plan section 7.2); this suite re-verifies them against the product's
// own WASM engine, so a mismatch here is a real failure, never a reason
// to edit the expected values.

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Database } from "@sqlite.org/sqlite-wasm";
import { createHash } from "node:crypto";
import { isFixtureSpec, type FixtureSpec } from "../../src/core/types";
import {
  BASE_FIXTURES,
  FIXTURE_MANIFEST,
  FIXTURES_BY_FAMILY,
  FORMAL_FIXTURES,
  getFixtureSpec,
  getFixtureFamiliesPresent,
  getFixturesByFamily,
  listFixtureIds,
  validateManifest,
} from "../../src/fixtures/manifest";
import { initSqlite } from "../../src/worker/sqlite-bootstrap";
import {
  createMemoryDb,
  destroyDb,
  readTransactionState,
} from "../../src/worker/db-factory";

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
    TEST_DIR, "..", "..", "src", "fixtures",
    FAMILY_DIR[spec.family], `${slug}.expected.json`,
  );
  return JSON.parse(readFileSync(path, "utf8")) as ExpectedOracle;
}

/** Split SQL on `;` outside single-quoted strings ('' is an escaped quote). */
function splitStatements(sql: string): string[] {
  const out: string[] = [];
  let current = "";
  let inString = false;
  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    if (ch === "'") {
      if (inString && sql[i + 1] === "'") {
        current += "''";
        i += 1;
        continue;
      }
      inString = !inString;
      current += ch;
      continue;
    }
    if (ch === ";" && !inString) {
      if (current.trim().length > 0) out.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim().length > 0) out.push(current.trim());
  return out;
}

type RowMap = Map<string, Record<string, unknown>[]>;
type Snapshot = {
  counts: Record<string, number>;
  rows: RowMap;
  columns: Record<string, string[]>;
};

function rowKey(table: string, pk: string[], row: Record<string, unknown>): string {
  return `${table}\0${JSON.stringify(pk.map((c) => row[c]))}`;
}

function snapshot(db: Database, spec: FixtureSpec): Snapshot {
  const counts: Record<string, number> = {};
  const rows: RowMap = new Map();
  const columns: Record<string, string[]> = {};
  // Only tables that exist RIGHT NOW are read: the migration may have
  // dropped a declared table (MDD-01/02 users, MDD-14/26 legacy_items),
  // and querying it would throw "no such table". Tables the migration
  // added (e.g. MDD-07 people, MDD-12 invites, MDD-14 new_items) are
  // read too, so counts/tablesAdded stay exact.
  const existing = db
    .selectObjects(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
    )
    .map((r) => String(r["name"]));
  const declared = Object.keys(spec.primaryKeys).sort();
  const tables = [
    ...declared.filter((t) => existing.includes(t)),
    ...existing.filter((t) => !declared.includes(t)).sort(),
  ];
  for (const table of tables) {
    const info = db.selectObjects(`PRAGMA table_info("${table}")`);
    const cols = info.map((r) => String(r["name"]));
    columns[table] = cols;
    const pk = spec.primaryKeys[table] ?? cols;
    const orderBy = pk.map((c) => `"${c}"`).join(", ");
    const data = db.selectObjects(`SELECT * FROM "${table}" ORDER BY ${orderBy}`);
    counts[table] = data.length;
    for (const row of data) {
      const key = rowKey(table, pk, row as Record<string, unknown>);
      const list = rows.get(key) ?? [];
      list.push(row as Record<string, unknown>);
      rows.set(key, list);
    }
  }
  return { counts, rows, columns };
}

/**
 * Canonical row form for multiset matching: only columns present in both
 * snapshots, each value tagged with its JS type (TEXT '10' is not
 * INTEGER 10). Returns [deleted, inserted, changed].
 */
function rowDiff(before: Snapshot, after: Snapshot): [number, number, number] {
  let deleted = 0;
  let inserted = 0;
  let changed = 0;
  const canon = (
    snap: Snapshot,
    other: Snapshot,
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
  const keys = new Set([...before.rows.keys(), ...after.rows.keys()]);
  for (const key of keys) {
    const table = key.split("\0")[0];
    const b = (before.rows.get(key) ?? []).map((r) => canon(before, after, table, r));
    const a = (after.rows.get(key) ?? []).map((r) => canon(after, before, table, r));
    const bCount = new Map<string, number>();
    const aCount = new Map<string, number>();
    for (const v of b) bCount.set(v, (bCount.get(v) ?? 0) + 1);
    for (const v of a) aCount.set(v, (aCount.get(v) ?? 0) + 1);
    let matched = 0;
    for (const [v, n] of bCount) matched += Math.min(n, aCount.get(v) ?? 0);
    const rb = b.length - matched;
    const ra = a.length - matched;
    const ch = Math.min(rb, ra);
    changed += ch;
    deleted += rb - ch;
    inserted += ra - ch;
  }
  return [deleted, inserted, changed];
}

/** Non-null before values in columns that no longer exist after. */
function columnValuesDropped(before: Snapshot, after: Snapshot): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [key, rows] of before.rows) {
    const table = key.split("\0")[0];
    if (!after.rows.has(key)) continue; // whole row gone: row deletion, not column loss
    const dropped = (before.columns[table] ?? []).filter(
      (c) => !(after.columns[table] ?? []).includes(c),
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

function dumpHash(snap: Snapshot): string {
  const parts: string[] = [];
  for (const key of [...snap.rows.keys()].sort()) {
    parts.push(`${key}:${JSON.stringify(snap.rows.get(key))}`);
  }
  return createHash("sha256").update(parts.join("\n"), "utf8").digest("hex");
}

// --- Manifest ----------------------------------------------------------------

describe("manifest (4 base templates + 30 formal scenarios)", () => {
  it("registers 34 specs: 4 base + MDD-01..MDD-30 in order", () => {
    expect(FIXTURE_MANIFEST).toHaveLength(34);
    expect(BASE_FIXTURES).toHaveLength(4);
    expect(FORMAL_FIXTURES).toHaveLength(30);
    expect(listFixtureIds().slice(0, 4)).toEqual([
      "BASE-CASCADE",
      "BASE-RESTRICT",
      "BASE-SET-NULL",
      "BASE-MANY-TO-MANY",
    ]);
    expect(listFixtureIds().slice(4)).toEqual(
      Array.from({ length: 30 }, (_, i) => `MDD-${String(i + 1).padStart(2, "0")}`),
    );
    expect(getFixtureSpec("MDD-01")?.fixtureId).toBe("MDD-01");
    expect(getFixtureSpec("MDD-30")?.fixtureId).toBe("MDD-30");
    expect(getFixtureSpec("MDD-31")).toBeUndefined();
  });

  it("groups fixtures by family: cascade x9, many_to_many x7, others x6", () => {
    expect(getFixturesByFamily("cascade")).toHaveLength(9);
    expect(getFixturesByFamily("many_to_many")).toHaveLength(7);
    expect(getFixturesByFamily("rebuild")).toHaveLength(6);
    expect(getFixturesByFamily("constraints")).toHaveLength(6);
    expect(getFixturesByFamily("transactions")).toHaveLength(6);
    expect(FIXTURES_BY_FAMILY.cascade.map((s) => s.fixtureId)).toEqual([
      "BASE-CASCADE",
      "BASE-RESTRICT",
      "BASE-SET-NULL",
      "MDD-01",
      "MDD-02",
      "MDD-03",
      "MDD-04",
      "MDD-05",
      "MDD-06",
    ]);
    expect(getFixtureFamiliesPresent()).toEqual([
      "cascade",
      "many_to_many",
      "rebuild",
      "constraints",
      "transactions",
    ]);
  });

  it("validateManifest passes; every spec is a frozen FixtureSpec", () => {
    expect(() => validateManifest()).not.toThrow();
    for (const spec of FIXTURE_MANIFEST) {
      expect(isFixtureSpec(spec)).toBe(true);
    }
  });

  it("15 risk / 15 safe对照 across the 30 formal scenarios", () => {
    const oracles = FORMAL_FIXTURES.map(loadExpected);
    expect(oracles.filter((o) => o.risk === "risk")).toHaveLength(15);
    expect(oracles.filter((o) => o.risk === "safe")).toHaveLength(15);
    for (const family of Object.keys(FAMILY_DIR)) {
      const fam = oracles.filter((o) => o.family === family);
      expect(fam).toHaveLength(6);
      expect(fam.filter((o) => o.risk === "risk")).toHaveLength(3);
      expect(fam.filter((o) => o.risk === "safe")).toHaveLength(3);
    }
  });

  it("every expected.json agrees with its FixtureSpec", () => {
    for (const spec of FORMAL_FIXTURES) {
      const o = loadExpected(spec);
      expect(o.fixtureId).toBe(spec.fixtureId);
      expect(o.family).toBe(spec.family);
      expect(o.title).toBe(spec.title);
      expect(o.expectedExecution).toBe(spec.expectedExecution);
      expect(o.expectedImpact).toBe(spec.expectedImpact);
      expect(o.expectedWitnessIds).toEqual(spec.expectedWitnessIds);
    }
  });

  it("all seed data is synthetic; every fixture seeds at most 2000 rows", () => {
    for (const spec of FORMAL_FIXTURES) {
      expect(spec.seedSql).not.toMatch(/@gmail\.com|@outlook\.com|@hotmail\.com/);
      const total = Object.values(loadExpected(spec).rowCountsBefore).reduce(
        (a, b) => a + b,
        0,
      );
      expect(total).toBeLessThanOrEqual(2000);
      expect(total).toBeGreaterThan(0);
    }
  });
});

// --- Live oracle: every formal scenario against real SQLite WASM ------------

describe("golden oracle: live WASM run matches the hand-computed expected.json", () => {
  it.each(FORMAL_FIXTURES)(
    "$fixtureId: $expectedExecution / $expectedImpact",
    async (spec) => {
      const expected = loadExpected(spec);
      const sqlite3 = await initForTest();
      const handle = createMemoryDb(sqlite3);
      try {
        const db = handle.db;
        db.exec(spec.schemaSql);
        db.exec(spec.seedSql);
        const before = snapshot(db, spec);
        expect(db.selectObjects("PRAGMA foreign_key_check")).toEqual([]);
        expect(before.counts).toEqual(expected.rowCountsBefore);

        let failed = false;
        let sqliteError: string | null = null;
        for (const stmt of splitStatements(spec.migrationSql)) {
          try {
            db.exec(stmt);
          } catch (e) {
            failed = true;
            sqliteError = e instanceof Error ? e.message : String(e);
            break;
          }
        }
        const execution = failed ? "FAILED" : "SUCCEEDED";
        expect(execution, `${spec.fixtureId} execution`).toBe(expected.expectedExecution);
        if (failed) {
          expect(sqliteError, `${spec.fixtureId} sqlite error`).toMatch(/.+/);
        } else {
          expect(sqliteError).toBeNull();
        }

        const txn = readTransactionState(sqlite3, handle);
        if (expected.transactionOpenAfterError) {
          expect(txn.autocommit, `${spec.fixtureId} autocommit off after error`).toBe(0);
          expect(txn.txnStateName, `${spec.fixtureId} txn still open`).toBe("WRITE");
        } else {
          expect(txn.autocommit, `${spec.fixtureId} autocommit`).toBe(1);
          expect(txn.txnStateName, `${spec.fixtureId} txn state`).toBe("NONE");
        }

        let after = snapshot(db, spec);
        if (expected.rowCountsAtFailure) {
          // Explicit-transaction failure (MDD-26): the snapshot above is
          // the UNCOMMITTED preview; the oracle judges committed state.
          expect(after.counts, `${spec.fixtureId} rows at failure`).toEqual(
            expected.rowCountsAtFailure,
          );
          db.exec("ROLLBACK;");
          after = snapshot(db, spec);
          expect(after.counts, `${spec.fixtureId} rows after rollback`).toEqual(
            expected.rowCountsAfterRollback,
          );
        }
        expect(after.counts, `${spec.fixtureId} row counts after`).toEqual(
          expected.rowCountsAfter,
        );

        const [deleted, inserted, changed] = rowDiff(before, after);
        expect(deleted, `${spec.fixtureId} rowsDeleted`).toBe(expected.rowsDeleted);
        expect(inserted, `${spec.fixtureId} rowsInserted`).toBe(expected.rowsInserted);
        expect(changed, `${spec.fixtureId} rowsChanged`).toBe(expected.rowsChanged);

        const fkViolations = db.selectObjects("PRAGMA foreign_key_check");
        expect(fkViolations.length, `${spec.fixtureId} foreign_key_check`).toBe(
          expected.foreignKeyViolations,
        );

        let orphans = 0;
        for (const c of spec.relationshipContracts) {
          const childExists = after.counts[c.childTable] !== undefined;
          const parentExists = after.counts[c.parentTable] !== undefined;
          if (!childExists || !parentExists) continue;
          // Same shape as the runner's contract check (FIX-FR1-03):
          // correlated NOT EXISTS, not NOT IN — a NULL parent key
          // makes `x NOT IN (NULL, ...)` UNKNOWN and hides orphans.
          // The guard keeps NULL child FKs out (NULL = no reference).
          const guard = c.childColumns
            .map((x) => `c."${x}" IS NOT NULL`)
            .join(" AND ");
          const parentEq = c.childColumns
            .map((x, i) => `p."${c.parentColumns[i]}" = c."${x}"`)
            .join(" AND ");
          const n = db.selectValue(
            `SELECT COUNT(*) FROM "${c.childTable}" c WHERE ${guard} AND ` +
              `NOT EXISTS (SELECT 1 FROM "${c.parentTable}" p WHERE ${parentEq})`,
          );
          orphans += Number(n);
        }
        expect(orphans, `${spec.fixtureId} contract orphans`).toBe(expected.orphanReferences);

        expect(
          columnValuesDropped(before, after),
          `${spec.fixtureId} columnValuesDropped`,
        ).toEqual(expected.columnValuesDropped ?? {});

        expect(
          Object.keys(before.counts).filter((t) => after.counts[t] === undefined).sort(),
          `${spec.fixtureId} tablesDropped`,
        ).toEqual([...expected.tablesDropped].sort());
        expect(
          Object.keys(after.counts).filter((t) => before.counts[t] === undefined).sort(),
          `${spec.fixtureId} tablesAdded`,
        ).toEqual([...expected.tablesAdded].sort());

        if (expected.tempTablesAtFailure) {
          for (const [tempTable, rows] of Object.entries(expected.tempTablesAtFailure)) {
            expect(
              Number(db.selectValue(`SELECT COUNT(*) FROM "${tempTable}"`)),
              `${spec.fixtureId} temp table ${tempTable}`,
            ).toBe(rows);
          }
        }

        // Witnesses resolve to before-snapshot rows; DATA_LOSS witnesses
        // must be gone after (or their table lost non-null column values).
        const dropped = columnValuesDropped(before, after);
        for (const wid of expected.expectedWitnessIds) {
          const [table, pkstr] = wid.split(":");
          const pk = spec.primaryKeys[table];
          const key = `${table}\0${JSON.stringify(pkstr.split(","))}`;
          expect(before.rows.has(key), `${spec.fixtureId} witness ${wid} in before`).toBe(true);
          if (expected.expectedImpact === "DATA_LOSS") {
            const gone = !after.rows.has(key) || after.counts[table] === undefined;
            const colLoss = Object.keys(dropped).some((k) => k.startsWith(`${table}.`));
            expect(gone || colLoss, `${spec.fixtureId} witness ${wid} proves loss`).toBe(true);
          }
        }
      } finally {
        destroyDb(handle);
      }
    },
    30000,
  );

  it.each(FORMAL_FIXTURES)(
    "$fixtureId: seed is deterministic (two fresh inits, same before hash)",
    async (spec) => {
      const sqlite3 = await initForTest();
      const hashes: string[] = [];
      for (let i = 0; i < 2; i += 1) {
        const handle = createMemoryDb(sqlite3);
        try {
          handle.db.exec(spec.schemaSql);
          handle.db.exec(spec.seedSql);
          hashes.push(dumpHash(snapshot(handle.db, spec)));
        } finally {
          destroyDb(handle);
        }
      }
      expect(new Set(hashes).size).toBe(1);
      expect(hashes[0]).toMatch(/^[0-9a-f]{64}$/);
    },
    30000,
  );
});
