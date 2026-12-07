// P041 MigrationDrill — many-to-many fixture base template (T004).
//
// organizations <-> users through the `members` join table
// (PROJECT_BOOK.md §10.1/§10.2 family F2, IMPLEMENTATION_PLAN.md §12 Day 3).
// The join table carries a COMPOSITE primary key (org_id, user_id): the
// same user may belong to many organizations and the same organization may
// have many users, but one (org, user) pair exists at most once.
//
// All data is fictional identifiers and fictional content (org_001,
// user_001, *.example.invalid addresses); no real personal information.
// This is a BASE template only; the 30 formal scenarios belong to T005.

import type { FixtureSpec } from "../../core/types";

/**
 * organizations <-> users via members (composite PK, CASCADE both sides).
 * Deleting a user removes that user's membership rows but leaves the
 * organizations — and the other users' memberships — intact.
 */
export const MANY_TO_MANY_TEMPLATE: FixtureSpec = {
  fixtureId: "BASE-MANY-TO-MANY",
  title: "Base template: organizations and users linked by a join table",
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
  migrationSql: "DELETE FROM users WHERE id = 'user_001';",
  primaryKeys: {
    organizations: ["id"],
    users: ["id"],
    members: ["org_id", "user_id"],
  },
  relationshipContracts: [
    {
      childTable: "members",
      childColumns: ["org_id"],
      parentTable: "organizations",
      parentColumns: ["id"],
      onDelete: "CASCADE",
    },
    {
      childTable: "members",
      childColumns: ["user_id"],
      parentTable: "users",
      parentColumns: ["id"],
      onDelete: "CASCADE",
    },
  ],
  invariants: [
    {
      invariantId: "INV-01",
      kind: "UNIQUE",
      table: "users",
      columns: ["email"],
      description: "users.email is unique.",
    },
    {
      invariantId: "INV-02",
      kind: "NOT_NULL",
      table: "members",
      columns: ["role"],
      description: "members.role is never null.",
    },
  ],
  expectedExecution: "SUCCEEDED",
  expectedImpact: "RELATIONSHIP_BREAK",
  expectedWitnessIds: ["members:org_001,user_001"],
};

/** The many-to-many base template (single entry; T005 adds the F2 family). */
export const MANY_TO_MANY_TEMPLATES: readonly FixtureSpec[] = [
  MANY_TO_MANY_TEMPLATE,
];
