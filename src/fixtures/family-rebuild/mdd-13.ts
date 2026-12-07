// P041 MigrationDrill — fixture MDD-13: INSERT SELECT omits a column and its values are lost (T005).
//
// Expected outcome is hand-computed from SQLite semantics and recorded in the
// sibling .expected.json; see docs/FIXTURE_CATALOG.md. All data is
// fictional identifiers and fictional content (*.example.invalid);
// no real personal information.

import type { FixtureSpec } from "../../core/types";

export const MDD_13: FixtureSpec = {
  fixtureId: "MDD-13",
  title: "INSERT SELECT omits a column and its values are lost",
  family: "rebuild",
  schemaSql: [
    "PRAGMA foreign_keys = ON;",
    "CREATE TABLE profiles (",
    "  id TEXT PRIMARY KEY,",
    "  display_name TEXT NOT NULL,",
    "  bio TEXT,",
    "  avatar_url TEXT",
    ");",
  ].join("\n"),
  seedSql: [
    "INSERT INTO profiles (id, display_name, bio, avatar_url) VALUES ('profile_001', 'First User', 'Hello', 'https://cdn.example.invalid/a1.png');",
    "INSERT INTO profiles (id, display_name, bio, avatar_url) VALUES ('profile_002', 'Second User', 'Hi', NULL);",
    "INSERT INTO profiles (id, display_name, bio, avatar_url) VALUES ('profile_003', 'Third User', NULL, 'https://cdn.example.invalid/a3.png');",
  ].join("\n"),
  migrationSql: [
    "CREATE TABLE profiles_new (",
    "  id TEXT PRIMARY KEY,",
    "  display_name TEXT NOT NULL,",
    "  bio TEXT",
    ");",
    "INSERT INTO profiles_new (id, display_name, bio) SELECT id, display_name, bio FROM profiles;",
    "DROP TABLE profiles;",
    "ALTER TABLE profiles_new RENAME TO profiles;",
  ].join("\n"),
  primaryKeys: {
    "profiles": ["id"],
  },
  relationshipContracts: [],
  invariants: [
    {
      "invariantId": "INV-01",
      "kind": "NOT_NULL",
      "table": "profiles",
      "columns": ["display_name"],
      "description": "profiles.display_name is never null.",
    },
  ],
  expectedExecution: "SUCCEEDED",
  expectedImpact: "DATA_LOSS",
  expectedWitnessIds: ["profiles:profile_001"],
};
