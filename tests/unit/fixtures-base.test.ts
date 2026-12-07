// P041-T004 — fixture base-model tests (vitest, node environment).
//
// Runs the REAL base templates against the REAL SQLite WASM module via
// the T003 adapter (initSqlite / createMemoryDb): no mocks, no stubs.
// Covers the T004 acceptance criteria (plan §5 T004, §12 Day 3):
//   - every table has a stable PK; the members join table expresses a
//     composite PK (org_id, user_id);
//   - relationship contracts are complete and machine-readable
//     (frozen isFixtureSpec guard + per-field checks);
//   - seed is repeatable: the same seed SQL in a fresh database always
//     produces the same rows;
//   - completion: the same fixture initialised 10 consecutive times
//     yields an identical before-state hash every time.
//
// The "before snapshot hash" here is a TEST-LOCAL row dump hash
// (per-table SELECT * ordered by PK, JSON, SHA-256). The formal snapshot
// module is T007's and is deliberately NOT built here.
//
// Vitest note: same locateFile pattern as tests/integration/worker.test.ts
// (the `?url` transform path cannot be opened by the Emscripten Node
// loader, so the test passes the real filesystem path of the pinned
// .wasm file on the first init call).

import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import type { Database } from "@sqlite.org/sqlite-wasm";
import { isFixtureSpec, type FixtureSpec } from "../../src/core/types";
import {
  BASE_FIXTURES,
  FIXTURE_MANIFEST,
  FORMAL_FIXTURES,
  FIXTURES_BY_FAMILY,
  getFixtureSpec,
  getFixtureFamiliesPresent,
  getFixturesByFamily,
  listFixtureIds,
  validateManifest,
} from "../../src/fixtures/manifest";
import { MANY_TO_MANY_TEMPLATE } from "../../src/fixtures/templates/many-to-many";
import {
  CASCADE_TEMPLATE,
  RESTRICT_TEMPLATE,
  SET_NULL_TEMPLATE,
} from "../../src/fixtures/templates/parent-child";
import { initSqlite } from "../../src/worker/sqlite-bootstrap";
import { createMemoryDb, destroyDb } from "../../src/worker/db-factory";

// Real filesystem path of the pinned WASM file (package exports
// "./sqlite3.wasm" -> "./dist/sqlite3.wasm").
const wasmFsPath = createRequire(import.meta.url).resolve(
  "@sqlite.org/sqlite-wasm/sqlite3.wasm",
);

/** First-call init with the vitest locateFile override (cached after). */
function initForTest() {
  return initSqlite({ locateFile: () => wasmFsPath });
}

const ALL_TEMPLATES: readonly FixtureSpec[] = [
  CASCADE_TEMPLATE,
  RESTRICT_TEMPLATE,
  SET_NULL_TEMPLATE,
  MANY_TO_MANY_TEMPLATE,
];

/**
 * Test-local before-state dump: every fixture table's rows, ordered by
 * that table's declared PK columns, serialised as JSON. Table order is
 * alphabetical so the dump is independent of spec field order. This is
 * NOT the T007 snapshot module — a local determinism probe only.
 */
function dumpRows(db: Database, spec: FixtureSpec): string {
  const tables = Object.keys(spec.primaryKeys).sort();
  const parts: string[] = [];
  for (const table of tables) {
    const pk = spec.primaryKeys[table];
    const orderBy = pk.map((col) => `"${col}"`).join(", ");
    const rows = db.selectObjects(`SELECT * FROM "${table}" ORDER BY ${orderBy}`);
    parts.push(`${table}:${JSON.stringify(rows)}`);
  }
  return parts.join("\n");
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** Initialise one fresh :memory: DB from a spec, dump, destroy. */
async function initAndDump(spec: FixtureSpec): Promise<{
  hash: string;
  dump: string;
  counts: Record<string, number>;
}> {
  const sqlite3 = await initForTest();
  const handle = createMemoryDb(sqlite3);
  try {
    handle.db.exec(spec.schemaSql);
    handle.db.exec(spec.seedSql);
    const dump = dumpRows(handle.db, spec);
    const counts: Record<string, number> = {};
    for (const table of Object.keys(spec.primaryKeys)) {
      counts[table] = Number(
        handle.db.selectValue(`SELECT COUNT(*) FROM "${table}"`),
      );
    }
    return { hash: sha256Hex(dump), dump, counts };
  } finally {
    destroyDb(handle);
  }
}

// --- Manifest: registry skeleton -------------------------------------------

describe("manifest (registry skeleton)", () => {
  it("registers the four base templates plus the 30 formal scenarios (T005)", () => {
    expect(FIXTURE_MANIFEST).toHaveLength(34);
    expect(BASE_FIXTURES).toHaveLength(4);
    expect(FORMAL_FIXTURES).toHaveLength(30);
    expect(listFixtureIds()).toEqual([
      "BASE-CASCADE",
      "BASE-RESTRICT",
      "BASE-SET-NULL",
      "BASE-MANY-TO-MANY",
      ...Array.from(
        { length: 30 },
        (_, i) => `MDD-${String(i + 1).padStart(2, "0")}`,
      ),
    ]);
  });

  it("getFixtureSpec finds each template and returns undefined for unknown ids", () => {
    for (const spec of ALL_TEMPLATES) {
      expect(getFixtureSpec(spec.fixtureId)).toBe(spec);
    }
    expect(getFixtureSpec("MDD-01")?.fixtureId).toBe("MDD-01");
    expect(getFixtureSpec("")).toBeUndefined();
    expect(getFixtureSpec("base-cascade")).toBeUndefined();
  });

  it("groups fixtures by family: cascade x9, many_to_many x7, others x6 (T005)", () => {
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

  it("validateManifest passes: every spec is a frozen FixtureSpec, ids unique", () => {
    expect(() => validateManifest()).not.toThrow();
    for (const spec of FIXTURE_MANIFEST) {
      expect(isFixtureSpec(spec)).toBe(true);
    }
  });
});

// --- Contract: stable PKs, composite PK, machine-readable contracts --------

describe("base templates satisfy the frozen FixtureSpec contract", () => {
  it("every table has a non-empty stable PK", () => {
    for (const spec of ALL_TEMPLATES) {
      expect(isFixtureSpec(spec)).toBe(true);
      for (const [table, pk] of Object.entries(spec.primaryKeys)) {
        expect(pk.length, `${spec.fixtureId}.${table} PK`).toBeGreaterThan(0);
        expect(new Set(pk).size, `${spec.fixtureId}.${table} PK unique`).toBe(
          pk.length,
        );
      }
    }
  });

  it("the members join table expresses a composite PK (org_id, user_id)", () => {
    expect(MANY_TO_MANY_TEMPLATE.primaryKeys.members).toEqual([
      "org_id",
      "user_id",
    ]);
    expect(MANY_TO_MANY_TEMPLATE.primaryKeys.organizations).toEqual(["id"]);
    expect(MANY_TO_MANY_TEMPLATE.primaryKeys.users).toEqual(["id"]);
  });

  it("relationship contracts are complete and machine-readable", () => {
    for (const spec of ALL_TEMPLATES) {
      expect(spec.relationshipContracts.length).toBeGreaterThan(0);
      for (const c of spec.relationshipContracts) {
        expect(c.childTable.length).toBeGreaterThan(0);
        expect(c.childColumns.length).toBeGreaterThan(0);
        expect(c.parentTable.length).toBeGreaterThan(0);
        expect(c.parentColumns.length).toBeGreaterThan(0);
        expect(["CASCADE", "RESTRICT", "SET NULL", "NO ACTION", "SET DEFAULT"]).toContain(
          c.onDelete,
        );
        // The contract names tables the spec actually defines.
        expect(Object.keys(spec.primaryKeys)).toContain(c.childTable);
        expect(Object.keys(spec.primaryKeys)).toContain(c.parentTable);
      }
    }
    // One contract per ON DELETE action across the parent/child templates.
    expect(
      CASCADE_TEMPLATE.relationshipContracts.map((c) => c.onDelete),
    ).toEqual(["CASCADE"]);
    expect(
      RESTRICT_TEMPLATE.relationshipContracts.map((c) => c.onDelete),
    ).toEqual(["RESTRICT"]);
    expect(
      SET_NULL_TEMPLATE.relationshipContracts.map((c) => c.onDelete),
    ).toEqual(["SET NULL"]);
    // The join table declares both sides of the many-to-many link.
    expect(
      MANY_TO_MANY_TEMPLATE.relationshipContracts.map(
        (c) => `${c.childTable}.${c.childColumns[0]}->${c.parentTable}`,
      ),
    ).toEqual([
      "members.org_id->organizations",
      "members.user_id->users",
    ]);
  });

  it("all seed ids are fictional fixed identifiers (no real personal data)", () => {
    for (const spec of ALL_TEMPLATES) {
      expect(spec.seedSql).not.toMatch(/@gmail\.com|@outlook\.com|@hotmail\.com/);
      expect(spec.seedSql).toMatch(/user_00[12]/);
    }
  });
});

// --- Seed repeatability + 10x initialisation determinism -------------------

describe("seed repeatability and 10x initialisation determinism", () => {
  it.each(ALL_TEMPLATES)(
    "$fixtureId: same seed SQL in a fresh DB gives the same rows every time",
    async (spec) => {
      const first = await initAndDump(spec);
      // Row counts are the hand-computed seed sizes.
      const totalRows = Object.values(first.counts).reduce((a, b) => a + b, 0);
      expect(totalRows).toBeGreaterThan(0);
      expect(first.dump).toContain("user_001");
      // Re-running the seed in the SAME database must fail on the fixed
      // PKs: the seed is repeatable across fresh databases, not
      // idempotent inside one database.
      const sqlite3 = await initForTest();
      const handle = createMemoryDb(sqlite3);
      try {
        handle.db.exec(spec.schemaSql);
        handle.db.exec(spec.seedSql);
        expect(() => handle.db.exec(spec.seedSql)).toThrow();
      } finally {
        destroyDb(handle);
      }
    },
  );

  it.each(ALL_TEMPLATES)(
    "$fixtureId: 10 consecutive initialisations, before-state hash identical",
    async (spec) => {
      const hashes: string[] = [];
      for (let i = 0; i < 10; i += 1) {
        const { hash } = await initAndDump(spec);
        hashes.push(hash);
      }
      expect(new Set(hashes).size).toBe(1);
      expect(hashes[0]).toMatch(/^[0-9a-f]{64}$/);
    },
    60000,
  );

  it("seeded databases pass PRAGMA foreign_key_check with zero violations", async () => {
    const sqlite3 = await initForTest();
    for (const spec of ALL_TEMPLATES) {
      const handle = createMemoryDb(sqlite3);
      try {
        handle.db.exec(spec.schemaSql);
        handle.db.exec(spec.seedSql);
        const violations = handle.db.selectObjects(
          "PRAGMA foreign_key_check",
        );
        expect(violations).toEqual([]);
      } finally {
        destroyDb(handle);
      }
    }
  });
});

// --- Relationship semantics spot checks (real SQLite behaviour) ------------

describe("declared ON DELETE actions behave as contracted", () => {
  it("CASCADE: deleting user_001 removes only that user's sessions", async () => {
    const sqlite3 = await initForTest();
    const handle = createMemoryDb(sqlite3);
    try {
      handle.db.exec(CASCADE_TEMPLATE.schemaSql);
      handle.db.exec(CASCADE_TEMPLATE.seedSql);
      handle.db.exec("DELETE FROM users WHERE id = 'user_001';");
      const sessions = handle.db.selectObjects(
        "SELECT id FROM sessions ORDER BY id",
      );
      expect(sessions).toEqual([{ id: "session_003" }]);
      expect(
        handle.db.selectValue("SELECT COUNT(*) FROM users"),
      ).toBe(1);
    } finally {
      destroyDb(handle);
    }
  });

  it("RESTRICT: deleting user_001 fails and leaves every row untouched", async () => {
    const sqlite3 = await initForTest();
    const handle = createMemoryDb(sqlite3);
    try {
      handle.db.exec(RESTRICT_TEMPLATE.schemaSql);
      handle.db.exec(RESTRICT_TEMPLATE.seedSql);
      expect(() =>
        handle.db.exec("DELETE FROM users WHERE id = 'user_001';"),
      ).toThrow(/FOREIGN KEY constraint failed/);
      expect(handle.db.selectValue("SELECT COUNT(*) FROM users")).toBe(2);
      expect(handle.db.selectValue("SELECT COUNT(*) FROM accounts")).toBe(2);
    } finally {
      destroyDb(handle);
    }
  });

  it("SET NULL: deleting user_001 keeps the accounts with user_id NULL", async () => {
    const sqlite3 = await initForTest();
    const handle = createMemoryDb(sqlite3);
    try {
      handle.db.exec(SET_NULL_TEMPLATE.schemaSql);
      handle.db.exec(SET_NULL_TEMPLATE.seedSql);
      handle.db.exec("DELETE FROM users WHERE id = 'user_001';");
      const accounts = handle.db.selectObjects(
        "SELECT id, user_id FROM accounts ORDER BY id",
      );
      expect(accounts).toEqual([
        { id: "account_001", user_id: null },
        { id: "account_002", user_id: null },
        { id: "account_003", user_id: "user_002" },
      ]);
    } finally {
      destroyDb(handle);
    }
  });

  it("many-to-many: composite PK rejects a duplicate pair; user delete cascades memberships only", async () => {
    const sqlite3 = await initForTest();
    const handle = createMemoryDb(sqlite3);
    try {
      handle.db.exec(MANY_TO_MANY_TEMPLATE.schemaSql);
      handle.db.exec(MANY_TO_MANY_TEMPLATE.seedSql);
      // PRAGMA table_info proves the composite PK positions in SQLite.
      const info = handle.db.selectObjects("PRAGMA table_info(members)");
      const pkCols = info
        .filter((row) => Number(row["pk"]) > 0)
        .sort((a, b) => Number(a["pk"]) - Number(b["pk"]))
        .map((row) => row["name"]);
      expect(pkCols).toEqual(["org_id", "user_id"]);
      // A duplicate (org_id, user_id) pair is rejected by the composite PK.
      expect(() =>
        handle.db.exec(
          "INSERT INTO members (org_id, user_id, role) VALUES ('org_001', 'user_001', 'member');",
        ),
      ).toThrow(/UNIQUE constraint failed: members\.org_id, members\.user_id/);
      // Deleting user_001 removes that user's two memberships; the orgs
      // and user_002's membership survive.
      handle.db.exec("DELETE FROM users WHERE id = 'user_001';");
      expect(
        handle.db.selectObjects("SELECT * FROM members ORDER BY org_id, user_id"),
      ).toEqual([
        { org_id: "org_001", user_id: "user_002", role: "member" },
      ]);
      expect(
        handle.db.selectValue("SELECT COUNT(*) FROM organizations"),
      ).toBe(2);
    } finally {
      destroyDb(handle);
    }
  });
});
