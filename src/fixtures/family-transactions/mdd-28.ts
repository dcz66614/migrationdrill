// P041 MigrationDrill — fixture MDD-28: Temporary staging table survives the failure; the committed delete does not (T005).
//
// Expected outcome is hand-computed from SQLite semantics and recorded in the
// sibling .expected.json; see docs/FIXTURE_CATALOG.md. All data is
// fictional identifiers and fictional content (*.example.invalid);
// no real personal information.

import type { FixtureSpec } from "../../core/types";

export const MDD_28: FixtureSpec = {
  fixtureId: "MDD-28",
  title: "Temporary staging table survives the failure; the committed delete does not",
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
    "CREATE TEMP TABLE staging_users AS SELECT * FROM users;",
    "DELETE FROM users WHERE id = 'user_001';",
    "INSERT INTO users (id, email) SELECT id, email FROM missing_source;",
  ].join("\n"),
  primaryKeys: {
    "users": ["id"],
  },
  relationshipContracts: [],
  invariants: [
    {
      "invariantId": "INV-01",
      "kind": "UNIQUE",
      "table": "users",
      "columns": ["email"],
      "description": "users.email is unique.",
    },
  ],
  expectedExecution: "FAILED",
  expectedImpact: "DATA_LOSS",
  expectedWitnessIds: ["users:user_001"],
};
