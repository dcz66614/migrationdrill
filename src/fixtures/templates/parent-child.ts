// P041 MigrationDrill — parent/child fixture base templates (T004).
//
// Three minimal parent/child models, one per ON DELETE action in the frozen
// contract (PROJECT_BOOK.md §10.1/§10.4, IMPLEMENTATION_PLAN.md §12 Day 3):
//   users -> sessions   (ON DELETE CASCADE)
//   users -> accounts   (ON DELETE RESTRICT)
//   users -> accounts   (ON DELETE SET NULL)
//
// Each template is a complete, self-contained FixtureSpec (T002 frozen
// type): its own schemaSql + seedSql run in a fresh :memory: database, so
// templates never share tables. All data is fictional identifiers and
// fictional content (user_001, session_001, account_001, *.example.invalid
// addresses); no real personal information.
//
// These are BASE templates only. The 30 formal scenarios belong to T005
// and are not written here. The `migrationSql` on each template is the
// book's canonical drill statement for that relationship (§12.1 for
// CASCADE; a single-row parent delete for RESTRICT / SET NULL), with the
// expected outcome hand-computed from SQLite semantics — not a golden
// oracle for the full 30-scenario suite (that is T005's job).

import type { FixtureSpec } from "../../core/types";

/**
 * users -> sessions, ON DELETE CASCADE (book §12.1 sample shape).
 * Deleting / dropping the parent removes the child rows with it.
 */
export const CASCADE_TEMPLATE: FixtureSpec = {
  fixtureId: "BASE-CASCADE",
  title: "Base template: parent delete cascades to child rows",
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
  ].join("\n"),
  seedSql: [
    "INSERT INTO users (id, email) VALUES ('user_001', 'demo@example.invalid');",
    "INSERT INTO users (id, email) VALUES ('user_002', 'second@example.invalid');",
    "INSERT INTO sessions (id, user_id) VALUES ('session_001', 'user_001');",
    "INSERT INTO sessions (id, user_id) VALUES ('session_002', 'user_001');",
    "INSERT INTO sessions (id, user_id) VALUES ('session_003', 'user_002');",
  ].join("\n"),
  migrationSql: "DROP TABLE users;",
  primaryKeys: {
    users: ["id"],
    sessions: ["id"],
  },
  relationshipContracts: [
    {
      childTable: "sessions",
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
      table: "sessions",
      columns: ["user_id"],
      description: "sessions.user_id is never null.",
    },
  ],
  expectedExecution: "SUCCEEDED",
  expectedImpact: "DATA_LOSS",
  expectedWitnessIds: ["users:user_001", "sessions:session_001"],
};

/**
 * users -> accounts, ON DELETE RESTRICT.
 * Deleting a parent that still has child rows fails with a foreign-key
 * error; the child rows (and the parent) survive unchanged.
 */
export const RESTRICT_TEMPLATE: FixtureSpec = {
  fixtureId: "BASE-RESTRICT",
  title: "Base template: parent delete is restricted while children exist",
  family: "cascade",
  schemaSql: [
    "PRAGMA foreign_keys = ON;",
    "CREATE TABLE users (",
    "  id TEXT PRIMARY KEY,",
    "  email TEXT NOT NULL UNIQUE",
    ");",
    "CREATE TABLE accounts (",
    "  id TEXT PRIMARY KEY,",
    "  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT",
    ");",
  ].join("\n"),
  seedSql: [
    "INSERT INTO users (id, email) VALUES ('user_001', 'demo@example.invalid');",
    "INSERT INTO users (id, email) VALUES ('user_002', 'second@example.invalid');",
    "INSERT INTO accounts (id, user_id) VALUES ('account_001', 'user_001');",
    "INSERT INTO accounts (id, user_id) VALUES ('account_002', 'user_002');",
  ].join("\n"),
  migrationSql: "DELETE FROM users WHERE id = 'user_001';",
  primaryKeys: {
    users: ["id"],
    accounts: ["id"],
  },
  relationshipContracts: [
    {
      childTable: "accounts",
      childColumns: ["user_id"],
      parentTable: "users",
      parentColumns: ["id"],
      onDelete: "RESTRICT",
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
      table: "accounts",
      columns: ["user_id"],
      description: "accounts.user_id is never null.",
    },
  ],
  expectedExecution: "FAILED",
  expectedImpact: "NO_KNOWN_DAMAGE",
  expectedWitnessIds: [],
};

/**
 * users -> accounts, ON DELETE SET NULL.
 * The child key must be nullable for SET NULL to apply: deleting the
 * parent keeps the child rows and clears their reference to NULL.
 */
export const SET_NULL_TEMPLATE: FixtureSpec = {
  fixtureId: "BASE-SET-NULL",
  title: "Base template: parent delete clears the child reference to NULL",
  family: "cascade",
  schemaSql: [
    "PRAGMA foreign_keys = ON;",
    "CREATE TABLE users (",
    "  id TEXT PRIMARY KEY,",
    "  email TEXT NOT NULL UNIQUE",
    ");",
    "CREATE TABLE accounts (",
    "  id TEXT PRIMARY KEY,",
    "  user_id TEXT REFERENCES users(id) ON DELETE SET NULL",
    ");",
  ].join("\n"),
  seedSql: [
    "INSERT INTO users (id, email) VALUES ('user_001', 'demo@example.invalid');",
    "INSERT INTO users (id, email) VALUES ('user_002', 'second@example.invalid');",
    "INSERT INTO accounts (id, user_id) VALUES ('account_001', 'user_001');",
    "INSERT INTO accounts (id, user_id) VALUES ('account_002', 'user_001');",
    "INSERT INTO accounts (id, user_id) VALUES ('account_003', 'user_002');",
  ].join("\n"),
  migrationSql: "DELETE FROM users WHERE id = 'user_001';",
  primaryKeys: {
    users: ["id"],
    accounts: ["id"],
  },
  relationshipContracts: [
    {
      childTable: "accounts",
      childColumns: ["user_id"],
      parentTable: "users",
      parentColumns: ["id"],
      onDelete: "SET NULL",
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
  ],
  expectedExecution: "SUCCEEDED",
  expectedImpact: "RELATIONSHIP_BREAK",
  expectedWitnessIds: ["accounts:account_001"],
};

/** The three parent/child base templates, in contract order. */
export const PARENT_CHILD_TEMPLATES: readonly FixtureSpec[] = [
  CASCADE_TEMPLATE,
  RESTRICT_TEMPLATE,
  SET_NULL_TEMPLATE,
];
