// P041 MigrationDrill — fixture MDD-21: CHECK rebuild silently drops the row with a negative age (T005).
//
// Expected outcome is hand-computed from SQLite semantics and recorded in the
// sibling .expected.json; see docs/FIXTURE_CATALOG.md. All data is
// fictional identifiers and fictional content (*.example.invalid);
// no real personal information.

import type { FixtureSpec } from "../../core/types";

export const MDD_21: FixtureSpec = {
  fixtureId: "MDD-21",
  title: "CHECK rebuild silently drops the row with a negative age",
  family: "constraints",
  schemaSql: [
    "PRAGMA foreign_keys = ON;",
    "CREATE TABLE people (",
    "  id TEXT PRIMARY KEY,",
    "  name TEXT NOT NULL,",
    "  age INTEGER NOT NULL",
    ");",
  ].join("\n"),
  seedSql: [
    "INSERT INTO people (id, name, age) VALUES ('person_001', 'First Person', 34);",
    "INSERT INTO people (id, name, age) VALUES ('person_002', 'Second Person', 0);",
    "INSERT INTO people (id, name, age) VALUES ('person_003', 'Third Person', -5);",
  ].join("\n"),
  migrationSql: [
    "CREATE TABLE people_new (",
    "  id TEXT PRIMARY KEY,",
    "  name TEXT NOT NULL,",
    "  age INTEGER NOT NULL CHECK (age >= 0)",
    ");",
    "INSERT INTO people_new SELECT * FROM people WHERE age >= 0;",
    "DROP TABLE people;",
    "ALTER TABLE people_new RENAME TO people;",
  ].join("\n"),
  primaryKeys: {
    "people": ["id"],
  },
  relationshipContracts: [],
  invariants: [
    {
      "invariantId": "INV-01",
      "kind": "CHECK",
      "table": "people",
      "columns": ["age"],
      "description": "people.age is >= 0 after the migration.",
      "checkSql": "age >= 0",
    },
  ],
  expectedExecution: "SUCCEEDED",
  expectedImpact: "DATA_LOSS",
  expectedWitnessIds: ["people:person_003"],
};
