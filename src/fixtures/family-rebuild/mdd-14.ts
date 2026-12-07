// P041 MigrationDrill — fixture MDD-14: DROP succeeds, then INSERT from a missing source fails (T005).
//
// Expected outcome is hand-computed from SQLite semantics and recorded in the
// sibling .expected.json; see docs/FIXTURE_CATALOG.md. All data is
// fictional identifiers and fictional content (*.example.invalid);
// no real personal information.

import type { FixtureSpec } from "../../core/types";

export const MDD_14: FixtureSpec = {
  fixtureId: "MDD-14",
  title: "DROP succeeds, then INSERT from a missing source fails",
  family: "rebuild",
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
    "DROP TABLE legacy_items;",
    "CREATE TABLE new_items (",
    "  id TEXT PRIMARY KEY,",
    "  name TEXT NOT NULL",
    ");",
    "INSERT INTO new_items (id, name) SELECT id, name FROM missing_source;",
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
  expectedImpact: "DATA_LOSS",
  expectedWitnessIds: ["legacy_items:item_001"],
};
