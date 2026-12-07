// P041 MigrationDrill — fixture MDD-29: Explicit transaction commits fully: update plus insert (T005).
//
// Expected outcome is hand-computed from SQLite semantics and recorded in the
// sibling .expected.json; see docs/FIXTURE_CATALOG.md. All data is
// fictional identifiers and fictional content (*.example.invalid);
// no real personal information.

import type { FixtureSpec } from "../../core/types";

export const MDD_29: FixtureSpec = {
  fixtureId: "MDD-29",
  title: "Explicit transaction commits fully: update plus insert",
  family: "transactions",
  schemaSql: [
    "PRAGMA foreign_keys = ON;",
    "CREATE TABLE users (",
    "  id TEXT PRIMARY KEY,",
    "  email TEXT NOT NULL UNIQUE",
    ");",
    "CREATE TABLE accounts (",
    "  id TEXT PRIMARY KEY,",
    "  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE",
    ");",
  ].join("\n"),
  seedSql: [
    "INSERT INTO users (id, email) VALUES ('user_001', 'demo@example.invalid');",
    "INSERT INTO users (id, email) VALUES ('user_002', 'second@example.invalid');",
    "INSERT INTO accounts (id, user_id) VALUES ('account_001', 'user_001');",
    "INSERT INTO accounts (id, user_id) VALUES ('account_002', 'user_002');",
  ].join("\n"),
  migrationSql: [
    "BEGIN;",
    "UPDATE users SET email = 'renamed@example.invalid' WHERE id = 'user_001';",
    "INSERT INTO accounts (id, user_id) VALUES ('account_003', 'user_002');",
    "COMMIT;",
  ].join("\n"),
  primaryKeys: {
    "users": ["id"],
    "accounts": ["id"],
  },
  relationshipContracts: [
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
    // FIX-FR1-04 (P2-R1-05): was sessions.user_id, but this fixture
    // creates only users + accounts — sessions does not exist here,
    // so the invariant was silently skipped. The only child FK
    // column in this fixture is accounts.user_id.
    {
      "invariantId": "INV-02",
      "kind": "NOT_NULL",
      "table": "accounts",
      "columns": ["user_id"],
      "description": "accounts.user_id is never null.",
    },
  ],
  expectedExecution: "SUCCEEDED",
  expectedImpact: "NO_KNOWN_DAMAGE",
  expectedWitnessIds: [],
};
