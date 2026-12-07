// P041 MigrationDrill — fixture MDD-16: Table rebuilt correctly, every row and value copied (T005).
//
// Expected outcome is hand-computed from SQLite semantics and recorded in the
// sibling .expected.json; see docs/FIXTURE_CATALOG.md. All data is
// fictional identifiers and fictional content (*.example.invalid);
// no real personal information.

import type { FixtureSpec } from "../../core/types";

export const MDD_16: FixtureSpec = {
  fixtureId: "MDD-16",
  title: "Table rebuilt correctly, every row and value copied",
  family: "rebuild",
  schemaSql: [
    "PRAGMA foreign_keys = ON;",
    "CREATE TABLE items (",
    "  id TEXT PRIMARY KEY,",
    "  name TEXT NOT NULL,",
    "  price_cents INTEGER NOT NULL",
    ");",
  ].join("\n"),
  seedSql: [
    "INSERT INTO items (id, name, price_cents) VALUES ('item_001', 'First Widget', 100);",
    "INSERT INTO items (id, name, price_cents) VALUES ('item_002', 'Second Widget', 250);",
    "INSERT INTO items (id, name, price_cents) VALUES ('item_003', 'Third Widget', 700);",
  ].join("\n"),
  migrationSql: [
    "CREATE TABLE items_new (",
    "  id TEXT PRIMARY KEY,",
    "  name TEXT NOT NULL,",
    "  price_cents INTEGER NOT NULL",
    ");",
    "INSERT INTO items_new SELECT * FROM items;",
    "DROP TABLE items;",
    "ALTER TABLE items_new RENAME TO items;",
  ].join("\n"),
  primaryKeys: {
    "items": ["id"],
  },
  relationshipContracts: [],
  invariants: [
    {
      "invariantId": "INV-01",
      "kind": "NOT_NULL",
      "table": "items",
      "columns": ["name"],
      "description": "items.name is never null.",
    },
  ],
  expectedExecution: "SUCCEEDED",
  expectedImpact: "NO_KNOWN_DAMAGE",
  expectedWitnessIds: [],
};
