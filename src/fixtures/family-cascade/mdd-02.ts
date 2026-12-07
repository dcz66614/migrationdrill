// P041 MigrationDrill — fixture MDD-02: Dropping the parent table cascades into child tables (T005).
//
// Expected outcome is hand-computed from SQLite semantics and recorded in the
// sibling .expected.json; see docs/FIXTURE_CATALOG.md. All data is
// fictional identifiers and fictional content (*.example.invalid);
// no real personal information.

import type { FixtureSpec } from "../../core/types";

export const MDD_02: FixtureSpec = {
  fixtureId: "MDD-02",
  title: "Dropping the parent table cascades into child tables",
  family: "cascade",
  schemaSql: [
    "PRAGMA foreign_keys = ON;",
    "CREATE TABLE users (",
    "  id TEXT PRIMARY KEY,",
    "  email TEXT NOT NULL UNIQUE",
    ");",
    "CREATE TABLE sessions (",
    "  id TEXT PRIMARY KEY,",
    "  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE",
    ");",
    "CREATE TABLE accounts (",
    "  id TEXT PRIMARY KEY,",
    "  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE",
    ");",
  ].join("\n"),
  seedSql: [
    "INSERT INTO users (id, email) VALUES ('user_001', 'demo@example.invalid');",
    "INSERT INTO users (id, email) VALUES ('user_002', 'second@example.invalid');",
    "INSERT INTO sessions (id, user_id) VALUES ('session_001', 'user_001');",
    "INSERT INTO sessions (id, user_id) VALUES ('session_002', 'user_001');",
    "INSERT INTO sessions (id, user_id) VALUES ('session_003', 'user_002');",
    "INSERT INTO accounts (id, user_id) VALUES ('account_001', 'user_001');",
    "INSERT INTO accounts (id, user_id) VALUES ('account_002', 'user_002');",
  ].join("\n"),
  migrationSql: [
    "DROP TABLE users;",
  ].join("\n"),
  primaryKeys: {
    "users": ["id"],
    "sessions": ["id"],
    "accounts": ["id"],
  },
  relationshipContracts: [
    {
      "childTable": "sessions",
      "childColumns": ["user_id"],
      "parentTable": "users",
      "parentColumns": ["id"],
      "onDelete": "CASCADE",
    },
    {
      "childTable": "accounts",
      "childColumns": ["user_id"],
      "parentTable": "users",
      "parentColumns": ["id"],
      "onDelete": "CASCADE",
    },
  ],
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
      "kind": "NOT_NULL",
      "table": "sessions",
      "columns": ["user_id"],
      "description": "sessions.user_id is never null.",
    },
  ],
  expectedExecution: "SUCCEEDED",
  expectedImpact: "DATA_LOSS",
  expectedWitnessIds: ["users:user_001", "sessions:session_001"],
};
