// P041 MigrationDrill — fixture MDD-30: Safe multi-statement script: column, backfill, index, insert (T005).
//
// Expected outcome is hand-computed from SQLite semantics and recorded in the
// sibling .expected.json; see docs/FIXTURE_CATALOG.md. All data is
// fictional identifiers and fictional content (*.example.invalid);
// no real personal information.

import type { FixtureSpec } from "../../core/types";

export const MDD_30: FixtureSpec = {
  fixtureId: "MDD-30",
  title: "Safe multi-statement script: column, backfill, index, insert",
  family: "transactions",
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
    "ALTER TABLE items ADD COLUMN stock INTEGER NOT NULL DEFAULT 0;",
    "UPDATE items SET stock = 10 WHERE id = 'item_001';",
    "CREATE INDEX idx_items_name ON items(name);",
    "INSERT INTO items (id, name, price_cents, stock) VALUES ('item_004', 'Fourth Widget', 400, 5);",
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
