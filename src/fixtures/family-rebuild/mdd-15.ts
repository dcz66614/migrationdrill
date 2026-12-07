// P041 MigrationDrill — fixture MDD-15: DROP COLUMN discards every stored email value (T005).
//
// Expected outcome is hand-computed from SQLite semantics and recorded in the
// sibling .expected.json; see docs/FIXTURE_CATALOG.md. All data is
// fictional identifiers and fictional content (*.example.invalid);
// no real personal information.

import type { FixtureSpec } from "../../core/types";

export const MDD_15: FixtureSpec = {
  fixtureId: "MDD-15",
  title: "DROP COLUMN discards every stored email value",
  family: "rebuild",
  schemaSql: [
    "PRAGMA foreign_keys = ON;",
    "CREATE TABLE users (",
    "  id TEXT PRIMARY KEY,",
    "  email TEXT NOT NULL,",
    "  nickname TEXT",
    ");",
  ].join("\n"),
  seedSql: [
    "INSERT INTO users (id, email, nickname) VALUES ('user_001', 'demo@example.invalid', 'first');",
    "INSERT INTO users (id, email, nickname) VALUES ('user_002', 'second@example.invalid', NULL);",
  ].join("\n"),
  migrationSql: [
    "ALTER TABLE users DROP COLUMN email;",
  ].join("\n"),
  primaryKeys: {
    "users": ["id"],
  },
  relationshipContracts: [],
  invariants: [
    {
      "invariantId": "INV-01",
      "kind": "NOT_NULL",
      "table": "users",
      "columns": ["email"],
      "description": "users.email is never null.",
    },
  ],
  expectedExecution: "SUCCEEDED",
  expectedImpact: "DATA_LOSS",
  expectedWitnessIds: ["users:user_001"],
};
