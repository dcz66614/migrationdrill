// P041-T007 — schema / row diff tests (vitest, node).
//
// Two layers:
//   1. Unit tests over synthetic StateCaptures: table/column/FK/PK
//      diff, PK-matched row delete/insert/change, composite PKs,
//      column-value loss, rename fail-closed behaviour, and the
//      incomplete-capture fail-closed path. No WASM here.
//   2. Golden对照: all 30 formal fixtures through the REAL T006
//      runner (runMigration, real SQLite WASM) with the T007 diff
//      applied to the runner's before / committed-after captures,
//      compared against the hand-computed .expected.json oracle:
//      execution, committed row counts, tables dropped/added, PK-
//      matched rows deleted/inserted/changed, columnValuesDropped,
//      FK-check violations, contract orphans, and the
//      IDENTITY_MAPPING_UNCERTAIN flag (false for all 30 — no
//      fixture contains rename evidence, so a firing flag here
//      would be a false positive).

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { FixtureSpec } from "../../src/core/types";
import { FORMAL_FIXTURES } from "../../src/fixtures/manifest";
import {
  committedAfterCapture,
  normalizeSnapshot,
  PROBE_TABLE_NAME,
} from "../../src/core/snapshot";
import { diffSchema } from "../../src/core/schema-diff";
import { diffRows } from "../../src/core/row-diff";
import { initSqlite } from "../../src/worker/sqlite-bootstrap";
import {
  runMigration,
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

// --- Synthetic-capture builders (unit layer) -------------------------------

const SPEC: FixtureSpec = {
  fixtureId: "TEST-01",
  title: "test",
  family: "cascade",
  schemaSql: "",
  seedSql: "",
  migrationSql: "",
  primaryKeys: {
    users: ["id"],
    members: ["org_id", "user_id"],
    profiles: ["id"],
  },
  relationshipContracts: [],
  invariants: [],
  expectedExecution: "SUCCEEDED",
  expectedImpact: "NO_KNOWN_DAMAGE",
  expectedWitnessIds: [],
};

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

const USERS_SQL =
  "CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE)";

// --- schema-diff unit tests -------------------------------------------------

describe("diffSchema (synthetic captures)", () => {
  it("classifies TABLE_ADDED / TABLE_DROPPED / TABLE_CHANGED / TABLE_UNCHANGED", () => {
    const before = normalizeSnapshot(
      capture({
        tables: [
          tableCapture({ name: "users", columns: ["id", "email"], createSql: USERS_SQL, rowCount: 2 }),
          tableCapture({ name: "gone", columns: ["id"], rowCount: 0 }),
          tableCapture({ name: "same", columns: ["id"], createSql: "CREATE TABLE same (id TEXT PRIMARY KEY)", rowCount: 1 }),
        ],
      }),
      SPEC,
    );
    const after = normalizeSnapshot(
      capture({
        tables: [
          tableCapture({ name: "users", columns: ["id", "email", "name"], createSql: "CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT)", rowCount: 2 }),
          tableCapture({ name: "new", columns: ["id"], rowCount: 0 }),
          tableCapture({ name: "same", columns: ["id"], createSql: "CREATE TABLE same (id TEXT PRIMARY KEY)", rowCount: 1 }),
        ],
      }),
      SPEC,
    );
    const diff = diffSchema(before, after, SPEC);
    const byName = new Map(diff.tables.map((t) => [t.table, t]));
    expect(byName.get("users")?.change).toBe("TABLE_CHANGED");
    expect(byName.get("users")?.columnsAdded).toEqual(["name"]);
    expect(byName.get("gone")?.change).toBe("TABLE_DROPPED");
    expect(byName.get("new")?.change).toBe("TABLE_ADDED");
    expect(byName.get("same")?.change).toBe("TABLE_UNCHANGED");
    expect(diff.tablesAdded).toEqual(["new"]);
    expect(diff.tablesDropped).toEqual(["gone"]);
    expect(diff.identityUncertain).toBe(false);
  });

  it("diffs foreign keys from CREATE TABLE text", () => {
    const before = normalizeSnapshot(
      capture({
        tables: [
          tableCapture({
            name: "sessions",
            columns: ["id", "user_id"],
            createSql:
              "CREATE TABLE sessions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE)",
          }),
        ],
      }),
      SPEC,
    );
    const after = normalizeSnapshot(
      capture({
        tables: [
          tableCapture({
            name: "sessions",
            columns: ["id", "user_id"],
            createSql: "CREATE TABLE sessions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL)",
          }),
        ],
      }),
      SPEC,
    );
    const diff = diffSchema(before, after, SPEC);
    const t = diff.tables.find((x) => x.table === "sessions");
    expect(t?.change).toBe("TABLE_CHANGED");
    expect(t?.foreignKeysRemoved).toEqual([
      "user_id -> users(id) ON DELETE CASCADE ON UPDATE NO ACTION",
    ]);
    expect(t?.foreignKeysAdded).toEqual([]);
  });

  it("emits TABLE_DATA_DROPPED with beforeCount and a representative witness", () => {
    const before = normalizeSnapshot(
      capture({
        tables: [
          tableCapture({
            name: "users",
            columns: ["id"],
            rowCount: 2,
            rows: [{ id: "user_001" }, { id: "user_002" }],
          }),
        ],
      }),
      SPEC,
    );
    const after = normalizeSnapshot(capture({ tables: [] }), SPEC);
    const diff = diffSchema(before, after, SPEC);
    const finding = diff.findings.find((f) => f.kind === "TABLE_DATA_DROPPED");
    expect(finding?.table).toBe("users");
    expect(finding?.beforeCount).toBe(2);
    expect(finding?.afterCount).toBe(0);
    expect(finding?.witness).toHaveLength(1);
    expect(finding?.witness[0].pk).toEqual({ id: "user_001" });
  });

  it("flags IDENTITY_MAPPING_UNCERTAIN when a dropped and an added table share PK values", () => {
    const before = normalizeSnapshot(
      capture({
        tables: [
          tableCapture({
            name: "users",
            columns: ["id"],
            rowCount: 1,
            rows: [{ id: "user_001" }],
          }),
        ],
      }),
      SPEC,
    );
    const after = normalizeSnapshot(
      capture({
        tables: [
          tableCapture({
            name: "users_new",
            columns: ["id"],
            rowCount: 1,
            rows: [{ id: "user_001" }],
          }),
        ],
      }),
      { ...SPEC, primaryKeys: { users: ["id"], users_new: ["id"] } },
    );
    const diff = diffSchema(before, after, { ...SPEC, primaryKeys: { users: ["id"], users_new: ["id"] } });
    expect(diff.identityUncertain).toBe(true);
    expect(
      diff.findings.some((f) => f.kind === "IDENTITY_MAPPING_UNCERTAIN"),
    ).toBe(true);
    // Both sides are still reported separately — no rename inference.
    expect(diff.tablesDropped).toEqual(["users"]);
    expect(diff.tablesAdded).toEqual(["users_new"]);
  });

  it("does NOT flag a rename when the added table holds no overlapping rows (MDD-14 shape)", () => {
    const before = normalizeSnapshot(
      capture({
        tables: [
          tableCapture({
            name: "legacy_items",
            columns: ["id", "name"],
            rowCount: 3,
            rows: [{ id: "item_001", name: "a" }, { id: "item_002", name: "b" }, { id: "item_003", name: "c" }],
          }),
        ],
      }),
      { ...SPEC, primaryKeys: { legacy_items: ["id"] } },
    );
    const after = normalizeSnapshot(
      capture({
        tables: [
          tableCapture({ name: "new_items", columns: ["id", "name"], rowCount: 0, rows: [] }),
        ],
      }),
      { ...SPEC, primaryKeys: { legacy_items: ["id"], new_items: ["id"] } },
    );
    const diff = diffSchema(before, after, { ...SPEC, primaryKeys: { legacy_items: ["id"], new_items: ["id"] } });
    expect(diff.identityUncertain).toBe(false);
    expect(diff.findings.filter((f) => f.kind === "IDENTITY_MAPPING_UNCERTAIN")).toEqual([]);
    expect(diff.findings.some((f) => f.kind === "TABLE_DATA_DROPPED" && f.table === "legacy_items")).toBe(true);
  });

  it("flags a primary-key change as identity-uncertain", () => {
    const before = normalizeSnapshot(
      capture({
        tables: [
          tableCapture({
            name: "users",
            columns: ["id", "email"],
            createSql: "CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT)",
            rowCount: 1,
            rows: [{ id: "user_001", email: "a@example.invalid" }],
          }),
        ],
      }),
      SPEC,
    );
    const after = normalizeSnapshot(
      capture({
        tables: [
          tableCapture({
            name: "users",
            columns: ["id", "email"],
            createSql: "CREATE TABLE users (id TEXT, email TEXT PRIMARY KEY)",
            rowCount: 1,
            rows: [{ id: "user_001", email: "a@example.invalid" }],
          }),
        ],
      }),
      SPEC,
    );
    const diff = diffSchema(before, after, SPEC);
    const t = diff.tables.find((x) => x.table === "users");
    expect(t?.primaryKeyChanged).toBe(true);
    expect(diff.identityUncertain).toBe(true);
    expect(
      diff.findings.some((f) => f.kind === "IDENTITY_MAPPING_UNCERTAIN"),
    ).toBe(true);
  });

  it("flags a wholly removed primary key as primaryKeyChanged (FIX-FR1-04, P2-R1-02 / old P3-1)", () => {
    const before = normalizeSnapshot(
      capture({
        tables: [
          tableCapture({
            name: "users",
            columns: ["id", "email"],
            createSql: "CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT)",
            rowCount: 1,
            rows: [{ id: "user_001", email: "a@example.invalid" }],
          }),
        ],
      }),
      SPEC,
    );
    const after = normalizeSnapshot(
      capture({
        tables: [
          tableCapture({
            name: "users",
            columns: ["id", "email"],
            // Rebuilt without any PRIMARY KEY — the old code fell back
            // to the fixture's declared PK and reported no change.
            createSql: "CREATE TABLE users (id TEXT, email TEXT)",
            rowCount: 1,
            rows: [{ id: "user_001", email: "a@example.invalid" }],
          }),
        ],
      }),
      SPEC,
    );
    const diff = diffSchema(before, after, SPEC);
    const t = diff.tables.find((x) => x.table === "users");
    expect(t?.primaryKeyBefore).toEqual(["id"]);
    expect(t?.primaryKeyAfter).toBeNull();
    expect(t?.primaryKeyChanged).toBe(true);
    expect(t?.change).toBe("TABLE_CHANGED");
    // The declared PK columns still exist, so rows keep matching on
    // them deterministically (MDD-09 behaviour): the removal is
    // reported as a PK change, but identity is NOT uncertain and no
    // IDENTITY_MAPPING_UNCERTAIN finding fires.
    expect(diff.identityUncertain).toBe(false);
    expect(
      diff.findings.filter((f) => f.kind === "IDENTITY_MAPPING_UNCERTAIN"),
    ).toEqual([]);
  });

  it("flags identity-uncertain when a wholly removed PK leaves no declared PK to match on (FIX-FR1-04, P2-R1-02)", () => {
    const before = normalizeSnapshot(
      capture({
        tables: [
          tableCapture({
            name: "users",
            columns: ["id", "email"],
            createSql: "CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT)",
            rowCount: 1,
            rows: [{ id: "user_001", email: "a@example.invalid" }],
          }),
        ],
      }),
      // No declared PK anywhere: after the removal there is nothing
      // left to identify rows by, so identity is genuinely unusable.
      { ...SPEC, primaryKeys: {} },
    );
    const after = normalizeSnapshot(
      capture({
        tables: [
          tableCapture({
            name: "users",
            columns: ["id", "email"],
            createSql: "CREATE TABLE users (id TEXT, email TEXT)",
            rowCount: 1,
            rows: [{ id: "user_001", email: "a@example.invalid" }],
          }),
        ],
      }),
      { ...SPEC, primaryKeys: {} },
    );
    const diff = diffSchema(before, after, { ...SPEC, primaryKeys: {} });
    const t = diff.tables.find((x) => x.table === "users");
    expect(t?.primaryKeyBefore).toEqual(["id"]);
    expect(t?.primaryKeyAfter).toBeNull();
    expect(t?.primaryKeyChanged).toBe(true);
    expect(diff.identityUncertain).toBe(true);
    expect(
      diff.findings.some(
        (f) =>
          f.kind === "IDENTITY_MAPPING_UNCERTAIN" &&
          f.findingId === "IDENTITY_MAPPING_UNCERTAIN:users:primary-key-changed",
      ),
    ).toBe(true);
  });

  it("flags a wholly added primary key as primaryKeyChanged (FIX-FR1-04, P2-R1-02)", () => {
    const before = normalizeSnapshot(
      capture({
        tables: [
          tableCapture({
            name: "users",
            columns: ["id", "email"],
            createSql: "CREATE TABLE users (id TEXT, email TEXT)",
            rowCount: 1,
            rows: [{ id: "user_001", email: "a@example.invalid" }],
          }),
        ],
      }),
      // No declared PK for users: the before side genuinely has none.
      { ...SPEC, primaryKeys: {} },
    );
    const after = normalizeSnapshot(
      capture({
        tables: [
          tableCapture({
            name: "users",
            columns: ["id", "email"],
            createSql: "CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT)",
            rowCount: 1,
            rows: [{ id: "user_001", email: "a@example.invalid" }],
          }),
        ],
      }),
      { ...SPEC, primaryKeys: {} },
    );
    const diff = diffSchema(before, after, { ...SPEC, primaryKeys: {} });
    const t = diff.tables.find((x) => x.table === "users");
    expect(t?.primaryKeyBefore).toBeNull();
    expect(t?.primaryKeyAfter).toEqual(["id"]);
    expect(t?.primaryKeyChanged).toBe(true);
    expect(diff.identityUncertain).toBe(true);
  });

  it("flags IDENTITY_MAPPING_UNCERTAIN when a table and its PK column are renamed together (FIX-FR1-04, P2-R1-03)", () => {
    const rows = [
      { id: "item_001", name: "a" },
      { id: "item_002", name: "b" },
      { id: "item_003", name: "c" },
    ];
    const before = normalizeSnapshot(
      capture({
        tables: [
          tableCapture({
            name: "legacy_items",
            columns: ["id", "name"],
            createSql: "CREATE TABLE legacy_items (id TEXT PRIMARY KEY, name TEXT)",
            rowCount: 3,
            rows,
          }),
        ],
      }),
      { ...SPEC, primaryKeys: { legacy_items: ["id"] } },
    );
    const after = normalizeSnapshot(
      capture({
        tables: [
          tableCapture({
            name: "migrated_items",
            columns: ["item_id", "name"],
            createSql: "CREATE TABLE migrated_items (item_id TEXT PRIMARY KEY, name TEXT)",
            rowCount: 3,
            rows: rows.map((r) => ({ item_id: r.id, name: r.name })),
          }),
        ],
      }),
      { ...SPEC, primaryKeys: { legacy_items: ["id"] } },
    );
    const diff = diffSchema(before, after, {
      ...SPEC,
      primaryKeys: { legacy_items: ["id"] },
    });
    expect(diff.identityUncertain).toBe(true);
    expect(
      diff.findings.some(
        (f) =>
          f.kind === "IDENTITY_MAPPING_UNCERTAIN" &&
          f.findingId === "IDENTITY_MAPPING_UNCERTAIN:legacy_items~migrated_items",
      ),
    ).toBe(true);
    // Both sides are still reported separately — no rename inference.
    expect(diff.tablesDropped).toEqual(["legacy_items"]);
    expect(diff.tablesAdded).toEqual(["migrated_items"]);
  });

  it("does NOT flag a rename when the renamed-PK table holds no overlapping values (FIX-FR1-04, P2-R1-03)", () => {
    const before = normalizeSnapshot(
      capture({
        tables: [
          tableCapture({
            name: "legacy_items",
            columns: ["id", "name"],
            createSql: "CREATE TABLE legacy_items (id TEXT PRIMARY KEY, name TEXT)",
            rowCount: 2,
            rows: [
              { id: "item_001", name: "a" },
              { id: "item_002", name: "b" },
            ],
          }),
        ],
      }),
      { ...SPEC, primaryKeys: { legacy_items: ["id"] } },
    );
    const after = normalizeSnapshot(
      capture({
        tables: [
          tableCapture({
            name: "migrated_items",
            columns: ["item_id", "name"],
            createSql: "CREATE TABLE migrated_items (item_id TEXT PRIMARY KEY, name TEXT)",
            rowCount: 2,
            rows: [
              { item_id: "item_101", name: "x" },
              { item_id: "item_102", name: "y" },
            ],
          }),
        ],
      }),
      { ...SPEC, primaryKeys: { legacy_items: ["id"] } },
    );
    const diff = diffSchema(before, after, {
      ...SPEC,
      primaryKeys: { legacy_items: ["id"] },
    });
    expect(diff.identityUncertain).toBe(false);
    expect(
      diff.findings.filter((f) => f.kind === "IDENTITY_MAPPING_UNCERTAIN"),
    ).toEqual([]);
  });

  it("reports index coverage honestly: UNIQUE-derived only, never complete", () => {
    const before = normalizeSnapshot(
      capture({
        tables: [
          tableCapture({ name: "users", columns: ["id", "email"], createSql: USERS_SQL }),
        ],
      }),
      SPEC,
    );
    const after = normalizeSnapshot(
      capture({
        tables: [
          tableCapture({
            name: "users",
            columns: ["id", "email"],
            createSql: "CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL)",
          }),
        ],
      }),
      SPEC,
    );
    const diff = diffSchema(before, after, SPEC);
    expect(diff.indexCoverage).toBe("unique-constraints-only");
    expect(diff.indexDiffComplete).toBe(false);
    expect(diff.limitations.join(" ")).toMatch(/CREATE INDEX/);
    const t = diff.tables.find((x) => x.table === "users");
    expect(t?.indexesRemoved).toEqual(["unique:users(email)"]);
  });

  it("fails closed when a capture failed outright", () => {
    const before = normalizeSnapshot(
      capture({ tables: [tableCapture({ name: "users", columns: ["id"] })] }),
      SPEC,
    );
    const after = normalizeSnapshot(
      capture({ captured: false, captureError: "boom", tables: [] }),
      SPEC,
    );
    const diff = diffSchema(before, after, SPEC);
    expect(diff.complete).toBe(false);
    expect(diff.tables).toEqual([]);
    expect(diff.limitations.join(" ")).toMatch(/unprovable/);
  });
});

// --- row-diff unit tests ----------------------------------------------------

describe("diffRows (synthetic captures)", () => {
  it("matches by PK: deleted / inserted / value-changed on common columns only", () => {
    const before = normalizeSnapshot(
      capture({
        tables: [
          tableCapture({
            name: "users",
            columns: ["id", "email"],
            createSql: USERS_SQL,
            rowCount: 3,
            rows: [
              { id: "user_001", email: "a@example.invalid" },
              { id: "user_002", email: "b@example.invalid" },
              { id: "user_003", email: "c@example.invalid" },
            ],
          }),
        ],
      }),
      SPEC,
    );
    const after = normalizeSnapshot(
      capture({
        tables: [
          tableCapture({
            name: "users",
            columns: ["id", "email", "name"],
            createSql:
              "CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT)",
            rowCount: 3,
            rows: [
              { id: "user_001", email: "a2@example.invalid", name: "A" },
              { id: "user_002", email: "b@example.invalid", name: null },
              { id: "user_004", email: "d@example.invalid", name: null },
            ],
          }),
        ],
      }),
      SPEC,
    );
    const diff = diffRows(before, after, SPEC);
    expect(diff.summary).toEqual({
      rowsDeleted: 1,
      rowsInserted: 1,
      rowsChanged: 1,
      orphanReferences: 0,
    });
    const changed = diff.changes.find((c) => c.kind === "ROW_VALUE_CHANGED");
    expect(changed?.pk).toEqual({ id: "user_001" });
    expect(changed?.changedColumns).toEqual(["email"]);
    expect(diff.complete).toBe(true);
  });

  it("uses composite PK tuples: members (org_id, user_id)", () => {
    const before = normalizeSnapshot(
      capture({
        tables: [
          tableCapture({
            name: "members",
            columns: ["org_id", "user_id", "role"],
            rowCount: 2,
            rows: [
              { org_id: "org_001", user_id: "user_001", role: "admin" },
              { org_id: "org_001", user_id: "user_002", role: "member" },
            ],
          }),
        ],
      }),
      SPEC,
    );
    const after = normalizeSnapshot(
      capture({
        tables: [
          tableCapture({
            name: "members",
            columns: ["org_id", "user_id", "role"],
            rowCount: 1,
            rows: [{ org_id: "org_001", user_id: "user_001", role: "admin" }],
          }),
        ],
      }),
      SPEC,
    );
    const diff = diffRows(before, after, SPEC);
    expect(diff.summary.rowsDeleted).toBe(1);
    expect(diff.changes[0].pk).toEqual({ org_id: "org_001", user_id: "user_002" });
  });

  it("treats TEXT '10' and INTEGER 10 as different values", () => {
    const before = normalizeSnapshot(
      capture({
        tables: [
          tableCapture({
            name: "profiles",
            columns: ["id", "score"],
            rowCount: 1,
            rows: [{ id: "profile_001", score: "10" }],
          }),
        ],
      }),
      SPEC,
    );
    const after = normalizeSnapshot(
      capture({
        tables: [
          tableCapture({
            name: "profiles",
            columns: ["id", "score"],
            rowCount: 1,
            rows: [{ id: "profile_001", score: 10 }],
          }),
        ],
      }),
      SPEC,
    );
    expect(diffRows(before, after, SPEC).summary.rowsChanged).toBe(1);
  });

  it("counts dropped-table rows as deleted and added-table rows as inserted", () => {
    const before = normalizeSnapshot(
      capture({
        tables: [
          tableCapture({ name: "users", columns: ["id"], rowCount: 2, rows: [{ id: "u1" }, { id: "u2" }] }),
        ],
      }),
      SPEC,
    );
    const after = normalizeSnapshot(
      capture({
        tables: [
          tableCapture({ name: "people", columns: ["id"], rowCount: 2, rows: [{ id: "p1" }, { id: "p2" }] }),
        ],
      }),
      { ...SPEC, primaryKeys: { users: ["id"], people: ["id"] } },
    );
    const diff = diffRows(before, after, { ...SPEC, primaryKeys: { users: ["id"], people: ["id"] } });
    expect(diff.summary.rowsDeleted).toBe(2);
    expect(diff.summary.rowsInserted).toBe(2);
  });

  it("reports COLUMN_VALUE_DROPPED for non-null values in a removed column (MDD-13 shape)", () => {
    const before = normalizeSnapshot(
      capture({
        tables: [
          tableCapture({
            name: "profiles",
            columns: ["id", "avatar_url"],
            rowCount: 3,
            rows: [
              { id: "profile_001", avatar_url: "https://x.invalid/a.png" },
              { id: "profile_002", avatar_url: null },
              { id: "profile_003", avatar_url: "https://x.invalid/c.png" },
            ],
          }),
        ],
      }),
      SPEC,
    );
    const after = normalizeSnapshot(
      capture({
        tables: [
          tableCapture({
            name: "profiles",
            columns: ["id"],
            rowCount: 3,
            rows: [{ id: "profile_001" }, { id: "profile_002" }, { id: "profile_003" }],
          }),
        ],
      }),
      SPEC,
    );
    const diff = diffRows(before, after, SPEC);
    expect(diff.columnValuesDropped).toEqual({ "profiles.avatar_url": 2 });
    expect(diff.summary.rowsChanged).toBe(0);
    const finding = diff.findings.find((f) => f.kind === "COLUMN_VALUE_DROPPED");
    expect(finding?.witness[0].pk).toEqual({ id: "profile_001" });
  });

  it("withholds COLUMN_VALUE_DROPPED and flags uncertain when a column looks renamed", () => {
    const before = normalizeSnapshot(
      capture({
        tables: [
          tableCapture({
            name: "users",
            columns: ["id", "email"],
            rowCount: 1,
            rows: [{ id: "user_001", email: "a@example.invalid" }],
          }),
        ],
      }),
      SPEC,
    );
    const after = normalizeSnapshot(
      capture({
        tables: [
          tableCapture({
            name: "users",
            columns: ["id", "contact"],
            rowCount: 1,
            rows: [{ id: "user_001", contact: "a@example.invalid" }],
          }),
        ],
      }),
      SPEC,
    );
    const diff = diffRows(before, after, SPEC);
    expect(diff.identityUncertain).toBe(true);
    expect(diff.columnValuesDropped).toEqual({});
    expect(
      diff.findings.some((f) => f.kind === "IDENTITY_MAPPING_UNCERTAIN"),
    ).toBe(true);
    expect(diff.summary.rowsChanged).toBe(0);
  });

  it("reports PK-change rows as deleted/inserted, not as changed", () => {
    const before = normalizeSnapshot(
      capture({
        tables: [
          tableCapture({
            name: "users",
            columns: ["id", "email"],
            createSql: "CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT)",
            rowCount: 1,
            rows: [{ id: "user_001", email: "a@example.invalid" }],
          }),
        ],
      }),
      SPEC,
    );
    const after = normalizeSnapshot(
      capture({
        tables: [
          tableCapture({
            name: "users",
            columns: ["id", "email"],
            createSql: "CREATE TABLE users (id TEXT, email TEXT PRIMARY KEY)",
            rowCount: 1,
            rows: [{ id: "user_001", email: "a@example.invalid" }],
          }),
        ],
      }),
      SPEC,
    );
    const diff = diffRows(before, after, SPEC);
    expect(diff.identityUncertain).toBe(true);
    expect(diff.summary.rowsDeleted).toBe(1);
    expect(diff.summary.rowsInserted).toBe(1);
    expect(diff.summary.rowsChanged).toBe(0);
  });

  it("fails closed on an incomplete snapshot: zeroed counts, no findings", () => {
    const before = normalizeSnapshot(
      capture({ tables: [tableCapture({ name: "users", columns: ["id"] })] }),
      SPEC,
    );
    const after = normalizeSnapshot(
      capture({ captured: false, captureError: "boom", tables: [] }),
      SPEC,
    );
    const diff = diffRows(before, after, SPEC);
    expect(diff.complete).toBe(false);
    expect(diff.summary).toEqual({
      rowsDeleted: 0,
      rowsInserted: 0,
      rowsChanged: 0,
      orphanReferences: 0,
    });
    expect(diff.findings).toEqual([]);
    expect(diff.limitations.join(" ")).toMatch(/unprovable/);
  });
});

// --- Golden对照: 30 fixtures, real runner + T007 diff vs oracle -----------

describe("golden oracle: T007 diff over the real runner matches expected.json (30/30)", () => {
  it.each(FORMAL_FIXTURES)(
    "$fixtureId: diff matches oracle",
    async (spec) => {
      const expected = loadExpected(spec);
      const sqlite3 = await initForTest();
      const result = runMigration(sqlite3, spec, spec.migrationSql);
      try {
        expect(result.executionStatus, `${spec.fixtureId} execution`).toBe(
          expected.expectedExecution,
        );
        expect(result.before, `${spec.fixtureId} before capture`).not.toBeNull();
        expect(
          result.before?.tables.some((t) => t.name === PROBE_TABLE_NAME),
          `${spec.fixtureId} probe excluded from capture`,
        ).toBe(false);

        const beforeSnap = normalizeSnapshot(result.before, spec);
        const committedSnap = normalizeSnapshot(
          committedAfterCapture(result),
          spec,
        );
        expect(beforeSnap.rowCounts, `${spec.fixtureId} rowCountsBefore`).toEqual(
          expected.rowCountsBefore,
        );
        expect(committedSnap.rowCounts, `${spec.fixtureId} rowCountsAfter`).toEqual(
          expected.rowCountsAfter,
        );
        expect(committedSnap.complete, `${spec.fixtureId} committed snapshot complete`).toBe(true);

        const schema = diffSchema(beforeSnap, committedSnap, spec);
        const rows = diffRows(beforeSnap, committedSnap, spec);
        expect(schema.complete, `${spec.fixtureId} schema diff complete`).toBe(true);
        expect(rows.complete, `${spec.fixtureId} row diff complete`).toBe(true);
        expect(
          [...schema.tablesDropped].sort(),
          `${spec.fixtureId} tablesDropped`,
        ).toEqual([...expected.tablesDropped].sort());
        expect(
          [...schema.tablesAdded].sort(),
          `${spec.fixtureId} tablesAdded`,
        ).toEqual([...expected.tablesAdded].sort());
        expect(rows.summary.rowsDeleted, `${spec.fixtureId} rowsDeleted`).toBe(expected.rowsDeleted);
        expect(rows.summary.rowsInserted, `${spec.fixtureId} rowsInserted`).toBe(expected.rowsInserted);
        expect(rows.summary.rowsChanged, `${spec.fixtureId} rowsChanged`).toBe(expected.rowsChanged);
        expect(rows.summary.orphanReferences, `${spec.fixtureId} orphanReferences`).toBe(
          expected.orphanReferences,
        );
        expect(
          committedSnap.foreignKeyViolations.length,
          `${spec.fixtureId} foreignKeyViolations`,
        ).toBe(expected.foreignKeyViolations);
        expect(
          rows.columnValuesDropped,
          `${spec.fixtureId} columnValuesDropped`,
        ).toEqual(expected.columnValuesDropped ?? {});
        // No fixture contains rename evidence: a firing uncertainty
        // flag here would be a false positive.
        expect(schema.identityUncertain, `${spec.fixtureId} schema identityUncertain`).toBe(false);
        expect(rows.identityUncertain, `${spec.fixtureId} row identityUncertain`).toBe(false);
        // TABLE_DATA_DROPPED findings: exactly the dropped tables
        // that held rows before the migration.
        const dataDropped = schema.findings
          .filter((f) => f.kind === "TABLE_DATA_DROPPED")
          .map((f) => f.table)
          .sort();
        const droppedWithRows = expected.tablesDropped.filter(
          (t) => (expected.rowCountsBefore[t] ?? 0) > 0,
        ).sort();
        expect(dataDropped, `${spec.fixtureId} TABLE_DATA_DROPPED tables`).toEqual(droppedWithRows);
        for (const f of schema.findings.filter((f) => f.kind === "TABLE_DATA_DROPPED")) {
          expect(f.beforeCount, `${spec.fixtureId} ${f.table} beforeCount`).toBe(
            expected.rowCountsBefore[f.table],
          );
          expect(f.witness.length, `${spec.fixtureId} ${f.table} witness`).toBe(1);
        }
        // Index coverage is full for every fixture: the runner
        // captures index entries (T006-FIX-1), so standalone CREATE
        // INDEX / DROP INDEX changes are visible to this diff.
        expect(schema.indexDiffComplete).toBe(true);
        expect(schema.indexCoverage).toBe("full");
        // Diff is a pure function of the snapshots: same input,
        // byte-identical output.
        const schemaAgain = diffSchema(beforeSnap, committedSnap, spec);
        const rowsAgain = diffRows(beforeSnap, committedSnap, spec);
        expect(JSON.stringify(schemaAgain)).toBe(JSON.stringify(schema));
        expect(JSON.stringify(rowsAgain)).toBe(JSON.stringify(rows));

        // MDD-26 (explicit-transaction failure): the at-failure
        // snapshot is the UNCOMMITTED preview — it must match
        // rowCountsAtFailure and must not be confused with the
        // committed state judged above.
        if (expected.rowCountsAtFailure !== undefined) {
          expect(result.transactionOpenAfterError, `${spec.fixtureId} txn open after error`).toBe(true);
          expect(result.afterRollback, `${spec.fixtureId} afterRollback capture`).not.toBeNull();
          const atFailureSnap = normalizeSnapshot(result.after, spec);
          expect(atFailureSnap.uncommittedPreview, `${spec.fixtureId} at-failure is uncommitted`).toBe(true);
          const atFailureCounts: Record<string, number> = {};
          for (const [name, table] of atFailureSnap.tables) {
            atFailureCounts[name] = table.rowCount;
          }
          expect(atFailureCounts, `${spec.fixtureId} rowCountsAtFailure`).toEqual(
            expected.rowCountsAtFailure,
          );
          const atFailureRows = diffRows(beforeSnap, atFailureSnap, spec);
          expect(
            atFailureRows.summary.rowsDeleted,
            `${spec.fixtureId} at-failure rowsDeleted`,
          ).toBeGreaterThan(0);
        } else {
          expect(result.transactionOpenAfterError, `${spec.fixtureId} txn open after error`).toBe(
            expected.transactionOpenAfterError,
          );
        }

        // MDD-28: the TEMP staging table is snapshot evidence only —
        // it never enters the main row diff.
        if (expected.tempTablesAtFailure !== undefined) {
          const afterSnap = normalizeSnapshot(result.after, spec);
          for (const [tempTable, rowCount] of Object.entries(expected.tempTablesAtFailure)) {
            expect(
              afterSnap.tempTables.get(tempTable)?.rowCount,
              `${spec.fixtureId} temp ${tempTable}`,
            ).toBe(rowCount);
          }
          expect(committedSnap.tempTables.has("staging_users")).toBe(true);
        }
      } finally {
        // runMigration destroys its own DB; nothing to clean up here
        // except asserting the run left no live handle behind.
        expect(result.dbDestroyed, `${spec.fixtureId} db destroyed`).toBe(true);
      }
    },
    30000,
  );

  it("MDD-13: profiles TABLE_CHANGED drops avatar_url; MDD-15: users drops email", async () => {
    const sqlite3 = await initForTest();
    for (const [id, table, column] of [
      ["MDD-13", "profiles", "avatar_url"],
      ["MDD-15", "users", "email"],
    ] as const) {
      const spec = FORMAL_FIXTURES.find((s) => s.fixtureId === id);
      expect(spec).toBeDefined();
      const result = runMigration(sqlite3, spec as FixtureSpec, (spec as FixtureSpec).migrationSql);
      const schema = diffSchema(
        normalizeSnapshot(result.before, spec as FixtureSpec),
        normalizeSnapshot(committedAfterCapture(result), spec as FixtureSpec),
        spec as FixtureSpec,
      );
      const t = schema.tables.find((x) => x.table === table);
      expect(t?.change).toBe("TABLE_CHANGED");
      expect(t?.columnsRemoved).toEqual([column]);
    }
  });

  it("MDD-12: invites TABLE_ADDED with its FK to organizations", async () => {
    const sqlite3 = await initForTest();
    const spec = FORMAL_FIXTURES.find((s) => s.fixtureId === "MDD-12");
    expect(spec).toBeDefined();
    const result = runMigration(sqlite3, spec as FixtureSpec, (spec as FixtureSpec).migrationSql);
    const schema = diffSchema(
      normalizeSnapshot(result.before, spec as FixtureSpec),
      normalizeSnapshot(committedAfterCapture(result), spec as FixtureSpec),
      spec as FixtureSpec,
    );
    const t = schema.tables.find((x) => x.table === "invites");
    expect(t?.change).toBe("TABLE_ADDED");
    expect(t?.foreignKeysAdded).toEqual([
      "org_id -> organizations(id) ON DELETE CASCADE ON UPDATE NO ACTION",
    ]);
  });
});
