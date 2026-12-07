// P041-T006-FIX-1 — index diff tests (vitest, node).
//
// Unit tests over synthetic StateCaptures with captured index entries:
// standalone CREATE/DROP INDEX visibility, UNIQUE-constraint autoindex
// recognition, composite-index column order, index-rename
// fail-closed behaviour, PK-autoindex exclusion, probe-table index
// filtering, the no-index-capture fallback, and determinism. No WASM
// here; the runner-side capture (real SQLite WASM) is in
// tests/integration/sql-runner.test.ts ("index capture").

import { describe, expect, it } from "vitest";
import type { FixtureSpec } from "../../src/core/types";
import {
  normalizeSnapshot,
  PROBE_TABLE_NAME,
} from "../../src/core/snapshot";
import { diffSchema } from "../../src/core/schema-diff";
import type {
  IndexCapture,
  StateCapture,
  TableCapture,
} from "../../src/worker/sql-runner";

const SPEC: FixtureSpec = {
  fixtureId: "TEST-IDX",
  title: "index diff test",
  family: "cascade",
  schemaSql: "",
  seedSql: "",
  migrationSql: "",
  primaryKeys: {
    users: ["id"],
    contacts: ["id"],
    items: ["id"],
    t: ["id"],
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

function idx(partial: Partial<IndexCapture> & { name: string; table: string }): IndexCapture {
  return {
    columns: [],
    unique: false,
    origin: "c",
    partial: false,
    createSql: null,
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
    indexes: [],
    tempIndexes: [],
    rowCounts: {},
    foreignKeyViolations: [],
    contractChecks: [],
    foreignKeysEnabled: true,
    ...partial,
  };
}

const USERS_SQL =
  "CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE)";
const USERS_NO_UNIQUE_SQL =
  "CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL)";

function usersTable(createSql: string): TableCapture {
  return tableCapture({
    name: "users",
    columns: ["id", "email"],
    createSql,
    rowCount: 1,
    rows: [{ id: "user_001", email: "a@example.invalid" }],
  });
}

describe("diffSchema index diff (captured indexes)", () => {
  it("reports a standalone CREATE INDEX on an otherwise unchanged table", () => {
    const before = normalizeSnapshot(
      capture({ tables: [usersTable(USERS_SQL)], indexes: [] }),
      SPEC,
    );
    const after = normalizeSnapshot(
      capture({
        tables: [usersTable(USERS_SQL)],
        indexes: [
          idx({
            name: "idx_users_email",
            table: "users",
            columns: ["email"],
            createSql: "CREATE INDEX idx_users_email ON users(email)",
          }),
        ],
      }),
      SPEC,
    );
    const diff = diffSchema(before, after, SPEC);
    expect(diff.indexCoverage).toBe("full");
    expect(diff.indexDiffComplete).toBe(true);
    expect(diff.limitations.join(" ")).not.toMatch(/CREATE INDEX/);
    const t = diff.tables.find((x) => x.table === "users");
    // FIX-FR1-04 (P2-R1-02): the table definition did not change, but
    // the table DID change — a new index exists. TABLE_UNCHANGED
    // would claim the table is untouched while its indexes differ;
    // the report schema has no index-only value, so TABLE_CHANGED.
    expect(t?.change).toBe("TABLE_CHANGED");
    expect(t?.indexesAdded).toEqual(["index:idx_users_email on users(email)"]);
    expect(t?.indexesRemoved).toEqual([]);
  });

  it("reports a standalone DROP INDEX", () => {
    const before = normalizeSnapshot(
      capture({
        tables: [usersTable(USERS_SQL)],
        indexes: [
          idx({
            name: "idx_users_email",
            table: "users",
            columns: ["email"],
            createSql: "CREATE INDEX idx_users_email ON users(email)",
          }),
        ],
      }),
      SPEC,
    );
    const after = normalizeSnapshot(
      capture({ tables: [usersTable(USERS_SQL)], indexes: [] }),
      SPEC,
    );
    const diff = diffSchema(before, after, SPEC);
    expect(diff.indexCoverage).toBe("full");
    expect(diff.indexDiffComplete).toBe(true);
    const t = diff.tables.find((x) => x.table === "users");
    // FIX-FR1-04 (P2-R1-02): losing an index is a structural change.
    expect(t?.change).toBe("TABLE_CHANGED");
    expect(t?.indexesAdded).toEqual([]);
    expect(t?.indexesRemoved).toEqual(["index:idx_users_email on users(email)"]);
  });

  it("carries the UNIQUE flag on a CREATE UNIQUE INDEX", () => {
    const before = normalizeSnapshot(
      capture({
        tables: [
          tableCapture({
            name: "contacts",
            columns: ["id", "email"],
            createSql: "CREATE TABLE contacts (id TEXT PRIMARY KEY, email TEXT NOT NULL)",
            rowCount: 0,
          }),
        ],
        indexes: [],
      }),
      SPEC,
    );
    const after = normalizeSnapshot(
      capture({
        tables: [
          tableCapture({
            name: "contacts",
            columns: ["id", "email"],
            createSql: "CREATE TABLE contacts (id TEXT PRIMARY KEY, email TEXT NOT NULL)",
            rowCount: 0,
          }),
        ],
        indexes: [
          idx({
            name: "idx_contacts_email",
            table: "contacts",
            columns: ["email"],
            unique: true,
            createSql: "CREATE UNIQUE INDEX idx_contacts_email ON contacts(email)",
          }),
        ],
      }),
      SPEC,
    );
    const diff = diffSchema(before, after, SPEC);
    const t = diff.tables.find((x) => x.table === "contacts");
    expect(t?.indexesAdded).toEqual([
      "index:idx_contacts_email on contacts(email) UNIQUE",
    ]);
  });

  it("still recognises a UNIQUE-constraint autoindex, distinct from an explicit index", () => {
    const autoIdx = idx({
      name: "sqlite_autoindex_users_1",
      table: "users",
      columns: ["email"],
      unique: true,
      origin: "u",
      createSql: null,
    });
    const explicitIdx = idx({
      name: "idx_users_email",
      table: "users",
      columns: ["email"],
      unique: true,
      createSql: "CREATE UNIQUE INDEX idx_users_email ON users(email)",
    });
    // Before: UNIQUE constraint (autoindex) AND an explicit unique
    // index on the same column. After: the constraint is dropped,
    // the explicit index stays.
    const before = normalizeSnapshot(
      capture({
        tables: [usersTable(USERS_SQL)],
        indexes: [autoIdx, explicitIdx],
      }),
      SPEC,
    );
    const after = normalizeSnapshot(
      capture({
        tables: [usersTable(USERS_NO_UNIQUE_SQL)],
        indexes: [explicitIdx],
      }),
      SPEC,
    );
    const diff = diffSchema(before, after, SPEC);
    expect(diff.indexCoverage).toBe("full");
    const t = diff.tables.find((x) => x.table === "users");
    expect(t?.indexesRemoved).toEqual(["unique:users(email)"]);
    expect(t?.indexesAdded).toEqual([]);
  });

  it("distinguishes composite-index column order", () => {
    const before = normalizeSnapshot(
      capture({
        tables: [
          tableCapture({ name: "t", columns: ["id", "a", "b"], createSql: "CREATE TABLE t (id TEXT PRIMARY KEY, a TEXT, b TEXT)" }),
        ],
        indexes: [
          idx({
            name: "idx_t_ab",
            table: "t",
            columns: ["a", "b"],
            createSql: "CREATE INDEX idx_t_ab ON t(a, b)",
          }),
        ],
      }),
      SPEC,
    );
    const after = normalizeSnapshot(
      capture({
        tables: [
          tableCapture({ name: "t", columns: ["id", "a", "b"], createSql: "CREATE TABLE t (id TEXT PRIMARY KEY, a TEXT, b TEXT)" }),
        ],
        indexes: [
          idx({
            name: "idx_t_ab",
            table: "t",
            columns: ["b", "a"],
            createSql: "CREATE INDEX idx_t_ab ON t(b, a)",
          }),
        ],
      }),
      SPEC,
    );
    const diff = diffSchema(before, after, SPEC);
    const t = diff.tables.find((x) => x.table === "t");
    expect(t?.indexesRemoved).toEqual(["index:idx_t_ab on t(a,b)"]);
    expect(t?.indexesAdded).toEqual(["index:idx_t_ab on t(b,a)"]);
  });

  it("does not infer an index rename: same columns, new name = removed + added", () => {
    const before = normalizeSnapshot(
      capture({
        tables: [usersTable(USERS_SQL)],
        indexes: [
          idx({
            name: "idx_old",
            table: "users",
            columns: ["email"],
            createSql: "CREATE INDEX idx_old ON users(email)",
          }),
        ],
      }),
      SPEC,
    );
    const after = normalizeSnapshot(
      capture({
        tables: [usersTable(USERS_SQL)],
        indexes: [
          idx({
            name: "idx_new",
            table: "users",
            columns: ["email"],
            createSql: "CREATE INDEX idx_new ON users(email)",
          }),
        ],
      }),
      SPEC,
    );
    const diff = diffSchema(before, after, SPEC);
    const t = diff.tables.find((x) => x.table === "users");
    expect(t?.indexesRemoved).toEqual(["index:idx_old on users(email)"]);
    expect(t?.indexesAdded).toEqual(["index:idx_new on users(email)"]);
    expect(diff.identityUncertain).toBe(false);
    expect(
      diff.findings.filter((f) => f.kind === "IDENTITY_MAPPING_UNCERTAIN"),
    ).toEqual([]);
  });

  it("carries explicit indexes on added and dropped tables", () => {
    const before = normalizeSnapshot(
      capture({
        tables: [
          usersTable(USERS_SQL),
          tableCapture({
            name: "gone",
            columns: ["id", "email"],
            createSql: "CREATE TABLE gone (id TEXT PRIMARY KEY, email TEXT)",
            rowCount: 0,
          }),
        ],
        indexes: [
          idx({
            name: "idx_gone_email",
            table: "gone",
            columns: ["email"],
            createSql: "CREATE INDEX idx_gone_email ON gone(email)",
          }),
        ],
      }),
      SPEC,
    );
    const after = normalizeSnapshot(
      capture({
        tables: [
          usersTable(USERS_SQL),
          tableCapture({
            name: "new",
            columns: ["id", "email"],
            createSql: "CREATE TABLE new (id TEXT PRIMARY KEY, email TEXT)",
            rowCount: 0,
          }),
        ],
        indexes: [
          idx({
            name: "idx_new_email",
            table: "new",
            columns: ["email"],
            createSql: "CREATE INDEX idx_new_email ON new(email)",
          }),
        ],
      }),
      SPEC,
    );
    const diff = diffSchema(before, after, SPEC);
    const gone = diff.tables.find((x) => x.table === "gone");
    const added = diff.tables.find((x) => x.table === "new");
    expect(gone?.indexesRemoved).toEqual(["index:idx_gone_email on gone(email)"]);
    expect(added?.indexesAdded).toEqual(["index:idx_new_email on new(email)"]);
  });

  it("does not diff PRIMARY KEY autoindexes through the index fields", () => {
    const pkAuto = idx({
      name: "sqlite_autoindex_users_1",
      table: "users",
      columns: ["id"],
      unique: true,
      origin: "pk",
      createSql: null,
    });
    const before = normalizeSnapshot(
      capture({ tables: [usersTable(USERS_SQL)], indexes: [pkAuto] }),
      SPEC,
    );
    const after = normalizeSnapshot(
      capture({ tables: [usersTable(USERS_SQL)], indexes: [pkAuto] }),
      SPEC,
    );
    const diff = diffSchema(before, after, SPEC);
    expect(diff.indexCoverage).toBe("full");
    const t = diff.tables.find((x) => x.table === "users");
    expect(t?.indexesAdded).toEqual([]);
    expect(t?.indexesRemoved).toEqual([]);
  });

  it("never lets a probe-table index reach the diff", () => {
    const before = normalizeSnapshot(
      capture({
        tables: [usersTable(USERS_SQL)],
        indexes: [
          idx({
            name: "idx_probe",
            table: PROBE_TABLE_NAME,
            columns: ["v"],
            createSql: "CREATE INDEX idx_probe ON __migrationdrill_probe(v)",
          }),
        ],
      }),
      SPEC,
    );
    const after = normalizeSnapshot(
      capture({ tables: [usersTable(USERS_SQL)], indexes: [] }),
      SPEC,
    );
    expect([...before.indexes]).toEqual([]);
    const diff = diffSchema(before, after, SPEC);
    expect(JSON.stringify(diff)).not.toContain("idx_probe");
    expect(JSON.stringify(diff)).not.toContain(PROBE_TABLE_NAME);
    expect(diff.indexCoverage).toBe("full");
  });

  it("falls back to UNIQUE-derived coverage when a capture has no index entries", () => {
    const before = normalizeSnapshot(
      capture({
        tables: [usersTable(USERS_SQL)],
        indexes: undefined,
        tempIndexes: undefined,
      }),
      SPEC,
    );
    const after = normalizeSnapshot(
      capture({
        tables: [usersTable(USERS_NO_UNIQUE_SQL)],
        indexes: undefined,
        tempIndexes: undefined,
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

  it("falls back when only one side captured indexes", () => {
    const before = normalizeSnapshot(
      capture({
        tables: [usersTable(USERS_SQL)],
        indexes: [
          idx({
            name: "idx_users_email",
            table: "users",
            columns: ["email"],
            createSql: "CREATE INDEX idx_users_email ON users(email)",
          }),
        ],
      }),
      SPEC,
    );
    const after = normalizeSnapshot(
      capture({
        tables: [usersTable(USERS_SQL)],
        indexes: undefined,
        tempIndexes: undefined,
      }),
      SPEC,
    );
    const diff = diffSchema(before, after, SPEC);
    expect(diff.indexCoverage).toBe("unique-constraints-only");
    expect(diff.indexDiffComplete).toBe(false);
    expect(diff.limitations.join(" ")).toMatch(/CREATE INDEX/);
    // The fallback still sees the UNIQUE constraint on both sides,
    // so it reports no index change rather than inventing one.
    const t = diff.tables.find((x) => x.table === "users");
    expect(t?.indexesAdded).toEqual([]);
    expect(t?.indexesRemoved).toEqual([]);
  });

  it("distinguishes an expression index by its CREATE INDEX text", () => {
    const before = normalizeSnapshot(
      capture({
        tables: [usersTable(USERS_SQL)],
        indexes: [
          idx({
            name: "idx_lower_email",
            table: "users",
            columns: [],
            createSql: "CREATE INDEX idx_lower_email ON users(lower(email))",
          }),
        ],
      }),
      SPEC,
    );
    const after = normalizeSnapshot(
      capture({
        tables: [usersTable(USERS_SQL)],
        indexes: [
          idx({
            name: "idx_lower_email",
            table: "users",
            columns: [],
            createSql: "CREATE INDEX idx_lower_email ON users(upper(email))",
          }),
        ],
      }),
      SPEC,
    );
    const diff = diffSchema(before, after, SPEC);
    const t = diff.tables.find((x) => x.table === "users");
    expect(t?.indexesRemoved).toEqual([
      "index:idx_lower_email on users() CREATE INDEX idx_lower_email ON users(lower(email))",
    ]);
    expect(t?.indexesAdded).toEqual([
      "index:idx_lower_email on users() CREATE INDEX idx_lower_email ON users(upper(email))",
    ]);
  });

  it("distinguishes a partial-index predicate change", () => {
    const before = normalizeSnapshot(
      capture({
        tables: [usersTable(USERS_SQL)],
        indexes: [
          idx({
            name: "idx_active",
            table: "users",
            columns: ["email"],
            partial: true,
            createSql: "CREATE INDEX idx_active ON users(email) WHERE email IS NOT NULL",
          }),
        ],
      }),
      SPEC,
    );
    const after = normalizeSnapshot(
      capture({
        tables: [usersTable(USERS_SQL)],
        indexes: [
          idx({
            name: "idx_active",
            table: "users",
            columns: ["email"],
            partial: true,
            createSql: "CREATE INDEX idx_active ON users(email) WHERE email LIKE '%@%'",
          }),
        ],
      }),
      SPEC,
    );
    const diff = diffSchema(before, after, SPEC);
    const t = diff.tables.find((x) => x.table === "users");
    expect(t?.indexesRemoved).toHaveLength(1);
    expect(t?.indexesAdded).toHaveLength(1);
    expect(t?.indexesRemoved[0]).toContain("WHERE email IS NOT NULL");
    expect(t?.indexesAdded[0]).toContain("WHERE email LIKE '%@%'");
  });

  it("is deterministic: same input, byte-identical output", () => {
    const mk = () => {
      const before = normalizeSnapshot(
        capture({
          tables: [usersTable(USERS_SQL)],
          indexes: [
            idx({
              name: "idx_b",
              table: "users",
              columns: ["email"],
              createSql: "CREATE INDEX idx_b ON users(email)",
            }),
            idx({
              name: "idx_a",
              table: "users",
              columns: ["email"],
              unique: true,
              createSql: "CREATE UNIQUE INDEX idx_a ON users(email)",
            }),
          ],
        }),
        SPEC,
      );
      const after = normalizeSnapshot(
        capture({ tables: [usersTable(USERS_SQL)], indexes: [] }),
        SPEC,
      );
      return diffSchema(before, after, SPEC);
    };
    expect(JSON.stringify(mk())).toBe(JSON.stringify(mk()));
  });
});
