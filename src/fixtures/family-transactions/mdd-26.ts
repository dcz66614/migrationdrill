// P041 MigrationDrill — fixture MDD-26: Explicit transaction fails: committed state stays intact (T005).
//
// Expected outcome is hand-computed from SQLite semantics and recorded in the
// sibling .expected.json; see docs/FIXTURE_CATALOG.md. All data is
// fictional identifiers and fictional content (*.example.invalid);
// no real personal information.

import type { FixtureSpec } from "../../core/types";

export const MDD_26: FixtureSpec = {
  fixtureId: "MDD-26",
  title: "Explicit transaction fails: committed state stays intact",
  family: "transactions",
  schemaSql: [
    "PRAGMA foreign_keys = ON;",
    "CREATE TABLE legacy_items (",
    "  id TEXT PRIMARY KEY,",
    "  name TEXT NOT NULL",
    ");",
  ].join("\n"),
  seedSql: [
    "INSERT INTO legacy_items (id, name) VALUES ('item_001', 'First Widget');",
    "INSERT INTO legacy_items (id, name) VALUES ('item_002', 'Second Widget');",
    "INSERT INTO legacy_items (id, name) VALUES ('item_003', 'Third Widget');",
  ].join("\n"),
  migrationSql: [
    "BEGIN;",
    "DROP TABLE legacy_items;",
    "CREATE TABLE new_items (",
    "  id TEXT PRIMARY KEY,",
    "  name TEXT NOT NULL",
    ");",
    "INSERT INTO new_items (id, name) SELECT id, name FROM missing_source;",
    "COMMIT;",
  ].join("\n"),
  primaryKeys: {
    "legacy_items": ["id"],
  },
  relationshipContracts: [],
  invariants: [
    {
      "invariantId": "INV-01",
      "kind": "NOT_NULL",
      "table": "legacy_items",
      "columns": ["name"],
      "description": "legacy_items.name is never null.",
    },
  ],
  expectedExecution: "FAILED",
  expectedImpact: "NO_KNOWN_DAMAGE",
  expectedWitnessIds: [],
};
