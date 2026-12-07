// P041 MigrationDrill — fixture MDD-18: Value conversion done correctly: TEXT points become INTEGER points (T005).
//
// Expected outcome is hand-computed from SQLite semantics and recorded in the
// sibling .expected.json; see docs/FIXTURE_CATALOG.md. All data is
// fictional identifiers and fictional content (*.example.invalid);
// no real personal information.

import type { FixtureSpec } from "../../core/types";

export const MDD_18: FixtureSpec = {
  fixtureId: "MDD-18",
  title: "Value conversion done correctly: TEXT points become INTEGER points",
  family: "rebuild",
  schemaSql: [
    "PRAGMA foreign_keys = ON;",
    "CREATE TABLE scores (",
    "  id TEXT PRIMARY KEY,",
    "  points TEXT NOT NULL",
    ");",
  ].join("\n"),
  seedSql: [
    "INSERT INTO scores (id, points) VALUES ('score_001', '10');",
    "INSERT INTO scores (id, points) VALUES ('score_002', '25');",
    "INSERT INTO scores (id, points) VALUES ('score_003', '7');",
  ].join("\n"),
  migrationSql: [
    "CREATE TABLE scores_new (",
    "  id TEXT PRIMARY KEY,",
    "  points INTEGER NOT NULL",
    ");",
    "INSERT INTO scores_new (id, points) SELECT id, CAST(points AS INTEGER) FROM scores;",
    "DROP TABLE scores;",
    "ALTER TABLE scores_new RENAME TO scores;",
  ].join("\n"),
  primaryKeys: {
    "scores": ["id"],
  },
  relationshipContracts: [],
  invariants: [
    {
      "invariantId": "INV-01",
      "kind": "NOT_NULL",
      "table": "scores",
      "columns": ["points"],
      "description": "scores.points is never null.",
    },
  ],
  expectedExecution: "SUCCEEDED",
  expectedImpact: "NO_KNOWN_DAMAGE",
  expectedWitnessIds: [],
};
