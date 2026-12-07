// P041 MigrationDrill — fixture MDD-20: UNIQUE index creation is blocked by duplicate emails (T005).
//
// Expected outcome is hand-computed from SQLite semantics and recorded in the
// sibling .expected.json; see docs/FIXTURE_CATALOG.md. All data is
// fictional identifiers and fictional content (*.example.invalid);
// no real personal information.

import type { FixtureSpec } from "../../core/types";

export const MDD_20: FixtureSpec = {
  fixtureId: "MDD-20",
  title: "UNIQUE index creation is blocked by duplicate emails",
  family: "constraints",
  schemaSql: [
    "PRAGMA foreign_keys = ON;",
    "CREATE TABLE contacts (",
    "  id TEXT PRIMARY KEY,",
    "  email TEXT NOT NULL",
    ");",
  ].join("\n"),
  seedSql: [
    "INSERT INTO contacts (id, email) VALUES ('contact_001', 'dup@example.invalid');",
    "INSERT INTO contacts (id, email) VALUES ('contact_002', 'dup@example.invalid');",
    "INSERT INTO contacts (id, email) VALUES ('contact_003', 'solo@example.invalid');",
  ].join("\n"),
  migrationSql: [
    "CREATE UNIQUE INDEX idx_contacts_email ON contacts(email);",
  ].join("\n"),
  primaryKeys: {
    "contacts": ["id"],
  },
  relationshipContracts: [],
  invariants: [
    {
      "invariantId": "INV-01",
      "kind": "UNIQUE",
      "table": "contacts",
      "columns": ["email"],
      "description": "contacts.email is unique after the migration.",
    },
  ],
  expectedExecution: "FAILED",
  expectedImpact: "NO_KNOWN_DAMAGE",
  expectedWitnessIds: [],
};
