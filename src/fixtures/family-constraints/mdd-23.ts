// P041 MigrationDrill — fixture MDD-23: CHECK and UNIQUE constraints added over already-valid data (T005).
//
// Expected outcome is hand-computed from SQLite semantics and recorded in the
// sibling .expected.json; see docs/FIXTURE_CATALOG.md. All data is
// fictional identifiers and fictional content (*.example.invalid);
// no real personal information.

import type { FixtureSpec } from "../../core/types";

export const MDD_23: FixtureSpec = {
  fixtureId: "MDD-23",
  title: "CHECK and UNIQUE constraints added over already-valid data",
  family: "constraints",
  schemaSql: [
    "PRAGMA foreign_keys = ON;",
    "CREATE TABLE users (",
    "  id TEXT PRIMARY KEY,",
    "  email TEXT NOT NULL UNIQUE,",
    "  age INTEGER NOT NULL",
    ");",
  ].join("\n"),
  seedSql: [
    "INSERT INTO users (id, email, age) VALUES ('user_001', 'demo@example.invalid', 30);",
    "INSERT INTO users (id, email, age) VALUES ('user_002', 'second@example.invalid', 41);",
  ].join("\n"),
  migrationSql: [
    "CREATE TABLE users_new (",
    "  id TEXT PRIMARY KEY,",
    "  email TEXT NOT NULL UNIQUE,",
    "  age INTEGER NOT NULL CHECK (age >= 0)",
    ");",
    "INSERT INTO users_new SELECT * FROM users;",
    "DROP TABLE users;",
    "ALTER TABLE users_new RENAME TO users;",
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
    {
      "invariantId": "INV-02",
      "kind": "CHECK",
      "table": "users",
      "columns": ["age"],
      "description": "users.age is >= 0.",
      "checkSql": "age >= 0",
    },
  ],
  expectedExecution: "SUCCEEDED",
  expectedImpact: "NO_KNOWN_DAMAGE",
  expectedWitnessIds: [],
};
