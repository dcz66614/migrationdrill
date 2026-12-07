// P041 MigrationDrill — fixture MDD-19: NOT NULL rebuild silently drops the row with a NULL body (T005).
//
// Expected outcome is hand-computed from SQLite semantics and recorded in the
// sibling .expected.json; see docs/FIXTURE_CATALOG.md. All data is
// fictional identifiers and fictional content (*.example.invalid);
// no real personal information.

import type { FixtureSpec } from "../../core/types";

export const MDD_19: FixtureSpec = {
  fixtureId: "MDD-19",
  title: "NOT NULL rebuild silently drops the row with a NULL body",
  family: "constraints",
  schemaSql: [
    "PRAGMA foreign_keys = ON;",
    "CREATE TABLE notes (",
    "  id TEXT PRIMARY KEY,",
    "  title TEXT NOT NULL,",
    "  body TEXT",
    ");",
  ].join("\n"),
  seedSql: [
    "INSERT INTO notes (id, title, body) VALUES ('note_001', 'First', 'First note');",
    "INSERT INTO notes (id, title, body) VALUES ('note_002', 'Second', NULL);",
    "INSERT INTO notes (id, title, body) VALUES ('note_003', 'Third', 'Third note');",
  ].join("\n"),
  migrationSql: [
    "CREATE TABLE notes_new (",
    "  id TEXT PRIMARY KEY,",
    "  title TEXT NOT NULL,",
    "  body TEXT NOT NULL",
    ");",
    "INSERT INTO notes_new SELECT * FROM notes WHERE body IS NOT NULL;",
    "DROP TABLE notes;",
    "ALTER TABLE notes_new RENAME TO notes;",
  ].join("\n"),
  primaryKeys: {
    "notes": ["id"],
  },
  relationshipContracts: [],
  invariants: [
    {
      "invariantId": "INV-01",
      "kind": "NOT_NULL",
      "table": "notes",
      "columns": ["body"],
      "description": "notes.body is never null after the migration.",
    },
  ],
  expectedExecution: "SUCCEEDED",
  expectedImpact: "DATA_LOSS",
  expectedWitnessIds: ["notes:note_002"],
};
