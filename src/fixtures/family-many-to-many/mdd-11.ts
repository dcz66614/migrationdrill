// P041 MigrationDrill — fixture MDD-11: Safe relationship migration: new column added to the join table (T005).
//
// Expected outcome is hand-computed from SQLite semantics and recorded in the
// sibling .expected.json; see docs/FIXTURE_CATALOG.md. All data is
// fictional identifiers and fictional content (*.example.invalid);
// no real personal information.

import type { FixtureSpec } from "../../core/types";

export const MDD_11: FixtureSpec = {
  fixtureId: "MDD-11",
  title: "Safe relationship migration: new column added to the join table",
  family: "many_to_many",
  schemaSql: [
    "PRAGMA foreign_keys = ON;",
    "CREATE TABLE organizations (",
    "  id TEXT PRIMARY KEY,",
    "  name TEXT NOT NULL",
    ");",
    "CREATE TABLE users (",
    "  id TEXT PRIMARY KEY,",
    "  email TEXT NOT NULL UNIQUE",
    ");",
    "CREATE TABLE members (",
    "  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,",
    "  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,",
    "  role TEXT NOT NULL,",
    "  PRIMARY KEY (org_id, user_id)",
    ");",
  ].join("\n"),
  seedSql: [
    "INSERT INTO organizations (id, name) VALUES ('org_001', 'Fictional Org One');",
    "INSERT INTO organizations (id, name) VALUES ('org_002', 'Fictional Org Two');",
    "INSERT INTO users (id, email) VALUES ('user_001', 'demo@example.invalid');",
    "INSERT INTO users (id, email) VALUES ('user_002', 'second@example.invalid');",
    "INSERT INTO members (org_id, user_id, role) VALUES ('org_001', 'user_001', 'admin');",
    "INSERT INTO members (org_id, user_id, role) VALUES ('org_001', 'user_002', 'member');",
    "INSERT INTO members (org_id, user_id, role) VALUES ('org_002', 'user_001', 'member');",
  ].join("\n"),
  migrationSql: [
    "CREATE TABLE members_new (",
    "  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,",
    "  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,",
    "  role TEXT NOT NULL,",
    "  joined_at TEXT NOT NULL DEFAULT '2026-01-01',",
    "  PRIMARY KEY (org_id, user_id)",
    ");",
    "INSERT INTO members_new (org_id, user_id, role) SELECT org_id, user_id, role FROM members;",
    "DROP TABLE members;",
    "ALTER TABLE members_new RENAME TO members;",
  ].join("\n"),
  primaryKeys: {
    "organizations": ["id"],
    "users": ["id"],
    "members": ["org_id", "user_id"],
  },
  relationshipContracts: [
    {
      "childTable": "members",
      "childColumns": ["org_id"],
      "parentTable": "organizations",
      "parentColumns": ["id"],
      "onDelete": "CASCADE",
    },
    {
      "childTable": "members",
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
      "table": "members",
      "columns": ["role"],
      "description": "members.role is never null.",
    },
  ],
  expectedExecution: "SUCCEEDED",
  expectedImpact: "NO_KNOWN_DAMAGE",
  expectedWitnessIds: [],
};
