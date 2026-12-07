// P041 MigrationDrill — fixture MDD-27: ROLLBACK TO a savepoint does not undo the earlier delete (T005).
//
// Expected outcome is hand-computed from SQLite semantics and recorded in the
// sibling .expected.json; see docs/FIXTURE_CATALOG.md. All data is
// fictional identifiers and fictional content (*.example.invalid);
// no real personal information.

import type { FixtureSpec } from "../../core/types";

export const MDD_27: FixtureSpec = {
  fixtureId: "MDD-27",
  title: "ROLLBACK TO a savepoint does not undo the earlier delete",
  family: "transactions",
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
  ].join("\n"),
  seedSql: [
    "INSERT INTO users (id, email) VALUES ('user_001', 'demo@example.invalid');",
    "INSERT INTO users (id, email) VALUES ('user_002', 'second@example.invalid');",
    "INSERT INTO sessions (id, user_id) VALUES ('session_001', 'user_001');",
    "INSERT INTO sessions (id, user_id) VALUES ('session_002', 'user_001');",
    "INSERT INTO sessions (id, user_id) VALUES ('session_003', 'user_002');",
  ].join("\n"),
  migrationSql: [
    "BEGIN;",
    "DELETE FROM users WHERE id = 'user_001';",
    "SAVEPOINT sp1;",
    "INSERT INTO users (id, email) VALUES ('user_001', 'demo@example.invalid');",
    "ROLLBACK TO sp1;",
    "COMMIT;",
  ].join("\n"),
  primaryKeys: {
    "users": ["id"],
    "sessions": ["id"],
  },
  relationshipContracts: [
    {
      "childTable": "sessions",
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
  ],
  expectedExecution: "SUCCEEDED",
  expectedImpact: "DATA_LOSS",
  expectedWitnessIds: ["users:user_001", "sessions:session_001"],
};
