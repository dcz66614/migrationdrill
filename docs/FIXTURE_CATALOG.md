# P041 MigrationDrill — Fixture Catalog (T005)

30 fixed synthetic scenarios, six per family, three risk and three safe
对照 per family (15 risk / 15 safe overall). Every expected outcome is
hand-computed from SQLite semantics and recorded in the sibling
`.expected.json` next to each fixture file; the numbers were checked
against real SQLite runs (Python `sqlite3` differential check, plan
§7.2) and are re-verified live against the SQLite WASM adapter by
`npm run test:fixtures`.

Risk means `expectedImpact` is not `NO_KNOWN_DAMAGE`; safe means the
migration is expected to cause no known damage (it may still FAIL —
execution status and impact are independent axes, book §0.1).
Row counts are `before -> after` per table; `rowsDeleted / rowsInserted /`
`rowsChanged` are PK-matched diffs (common columns only; a dropped or
added column is not itself a value change — column loss is recorded
separately as `columnValuesDropped`).

Sources: Drizzle ORM issue #5469 (SQLite/D1 cascade order, MDD-01) and
Prisma issue #29968 (MDD-08). The Prisma original is PostgreSQL 17;
MDD-08 is a SQLite analogy only and says so in its fixture note — it
does not claim to reproduce PostgreSQL behaviour.

All data is synthetic (`user_001`, `*.example.invalid`); no real
personal information. Every fixture seeds at most 7 rows per table.

## F1 — Parent/child relationships and cascading

| ID | Title | Risk | Execution | Impact | Rows before -> after | Witness IDs |
| --- | --- | --- | --- | --- | --- | --- |
| MDD-01 | Parent rebuild order triggers ON DELETE CASCADE (Drizzle #5469) | risk | SUCCEEDED | DATA_LOSS | accounts:2, sessions:3, users:2 -> accounts:0, sessions:0 | users:user_001, sessions:session_001 |
| MDD-02 | Dropping the parent table cascades into child tables | risk | SUCCEEDED | DATA_LOSS | accounts:2, sessions:3, users:2 -> accounts:0, sessions:0 | users:user_001, sessions:session_001 |
| MDD-03 | Deleting every parent row cascades into child rows | risk | SUCCEEDED | DATA_LOSS | accounts:2, sessions:3, users:2 -> accounts:0, sessions:0, users:0 | users:user_001, sessions:session_001 |
| MDD-04 | Safe parent rebuild with foreign keys off, data preserved | safe | SUCCEEDED | NO_KNOWN_DAMAGE | accounts:2, sessions:3, users:2 -> accounts:2, sessions:3, users:2 | — |
| MDD-05 | RESTRICT blocks deleting a parent that still has children | safe | FAILED | NO_KNOWN_DAMAGE | accounts:2, users:2 -> accounts:2, users:2 | — |
| MDD-06 | Deleting a parent with no children loses nothing | safe | SUCCEEDED | NO_KNOWN_DAMAGE | accounts:2, sessions:3, users:3 -> accounts:2, sessions:3, users:2 | — |

### MDD-01 — Parent rebuild order triggers ON DELETE CASCADE (Drizzle #5469)

- File: `src/fixtures/family-cascade/mdd-01.ts`
- Oracle: `src/fixtures/family-cascade/mdd-01.expected.json`
- Expected: SUCCEEDED / DATA_LOSS (rowsDeleted 1, rowsInserted 0, rowsChanged 0, foreignKeyViolations 0, orphanReferences 0)
- Safe对照: exactly one row is deleted and it is the intended target; user_003 has no sessions or accounts, so no cascade fires and no child data is lost.

### MDD-02 — Dropping the parent table cascades into child tables

- File: `src/fixtures/family-cascade/mdd-02.ts`
- Oracle: `src/fixtures/family-cascade/mdd-02.expected.json`
- Expected: SUCCEEDED / DATA_LOSS (rowsDeleted 1, rowsInserted 0, rowsChanged 0, foreignKeyViolations 0, orphanReferences 0)
- Safe对照: exactly one row is deleted and it is the intended target; user_003 has no sessions or accounts, so no cascade fires and no child data is lost.

### MDD-03 — Deleting every parent row cascades into child rows

- File: `src/fixtures/family-cascade/mdd-03.ts`
- Oracle: `src/fixtures/family-cascade/mdd-03.expected.json`
- Expected: SUCCEEDED / DATA_LOSS (rowsDeleted 1, rowsInserted 0, rowsChanged 0, foreignKeyViolations 0, orphanReferences 0)
- Safe对照: exactly one row is deleted and it is the intended target; user_003 has no sessions or accounts, so no cascade fires and no child data is lost.

### MDD-04 — Safe parent rebuild with foreign keys off, data preserved

- File: `src/fixtures/family-cascade/mdd-04.ts`
- Oracle: `src/fixtures/family-cascade/mdd-04.expected.json`
- Expected: SUCCEEDED / NO_KNOWN_DAMAGE (rowsDeleted 1, rowsInserted 0, rowsChanged 0, foreignKeyViolations 0, orphanReferences 0)
- Safe对照: exactly one row is deleted and it is the intended target; user_003 has no sessions or accounts, so no cascade fires and no child data is lost.

### MDD-05 — RESTRICT blocks deleting a parent that still has children

- File: `src/fixtures/family-cascade/mdd-05.ts`
- Oracle: `src/fixtures/family-cascade/mdd-05.expected.json`
- Expected: FAILED / NO_KNOWN_DAMAGE (rowsDeleted 1, rowsInserted 0, rowsChanged 0, foreignKeyViolations 0, orphanReferences 0)
- Safe对照: exactly one row is deleted and it is the intended target; user_003 has no sessions or accounts, so no cascade fires and no child data is lost.

### MDD-06 — Deleting a parent with no children loses nothing

- File: `src/fixtures/family-cascade/mdd-06.ts`
- Oracle: `src/fixtures/family-cascade/mdd-06.expected.json`
- Expected: SUCCEEDED / NO_KNOWN_DAMAGE (rowsDeleted 1, rowsInserted 0, rowsChanged 0, foreignKeyViolations 0, orphanReferences 0)
- Safe对照: exactly one row is deleted and it is the intended target; user_003 has no sessions or accounts, so no cascade fires and no child data is lost.

## F2 — Many-to-many relationships

| ID | Title | Risk | Execution | Impact | Rows before -> after | Witness IDs |
| --- | --- | --- | --- | --- | --- | --- |
| MDD-07 | Join-table foreign key retargeted to the wrong parent table | risk | SUCCEEDED | RELATIONSHIP_BREAK | members:3, organizations:2, users:2 -> members:3, organizations:2, people:2, users:1 | members:org_001,user_001 |
| MDD-08 | Destructive change first, re-created parent loses a member (Prisma #29968 analogy) | risk | SUCCEEDED | MIXED | members:3, organizations:2, users:2 -> members:3, organizations:2, users:1 | users:user_002, members:org_001,user_002 |
| MDD-09 | Join table rebuilt without its composite key accepts a duplicate pair | risk | SUCCEEDED | CONSTRAINT_REGRESSION | members:3, organizations:2, users:2 -> members:4, organizations:2, users:2 | members:org_001,user_001 |
| MDD-10 | Join table rebuilt correctly, composite key and FKs preserved | safe | SUCCEEDED | NO_KNOWN_DAMAGE | members:3, organizations:2, users:2 -> members:3, organizations:2, users:2 | — |
| MDD-11 | Safe relationship migration: new column added to the join table | safe | SUCCEEDED | NO_KNOWN_DAMAGE | members:3, organizations:2, users:2 -> members:3, organizations:2, users:2 | — |
| MDD-12 | Safe structural change: index plus a new empty table | safe | SUCCEEDED | NO_KNOWN_DAMAGE | members:3, organizations:2, users:2 -> invites:0, members:3, organizations:2, users:2 | — |

### MDD-07 — Join-table foreign key retargeted to the wrong parent table

- File: `src/fixtures/family-many-to-many/mdd-07.ts`
- Oracle: `src/fixtures/family-many-to-many/mdd-07.expected.json`
- Expected: SUCCEEDED / RELATIONSHIP_BREAK (rowsDeleted 0, rowsInserted 0, rowsChanged 0, foreignKeyViolations 0, orphanReferences 0)
- Safe对照: no existing row is touched; only an index and an empty invites table are added.

### MDD-08 — Destructive change first, re-created parent loses a member (Prisma #29968 analogy)

- File: `src/fixtures/family-many-to-many/mdd-08.ts`
- Oracle: `src/fixtures/family-many-to-many/mdd-08.expected.json`
- Expected: SUCCEEDED / MIXED (rowsDeleted 0, rowsInserted 0, rowsChanged 0, foreignKeyViolations 0, orphanReferences 0)
- Safe对照: no existing row is touched; only an index and an empty invites table are added.

### MDD-09 — Join table rebuilt without its composite key accepts a duplicate pair

- File: `src/fixtures/family-many-to-many/mdd-09.ts`
- Oracle: `src/fixtures/family-many-to-many/mdd-09.expected.json`
- Expected: SUCCEEDED / CONSTRAINT_REGRESSION (rowsDeleted 0, rowsInserted 0, rowsChanged 0, foreignKeyViolations 0, orphanReferences 0)
- Safe对照: no existing row is touched; only an index and an empty invites table are added.

### MDD-10 — Join table rebuilt correctly, composite key and FKs preserved

- File: `src/fixtures/family-many-to-many/mdd-10.ts`
- Oracle: `src/fixtures/family-many-to-many/mdd-10.expected.json`
- Expected: SUCCEEDED / NO_KNOWN_DAMAGE (rowsDeleted 0, rowsInserted 0, rowsChanged 0, foreignKeyViolations 0, orphanReferences 0)
- Safe对照: no existing row is touched; only an index and an empty invites table are added.

### MDD-11 — Safe relationship migration: new column added to the join table

- File: `src/fixtures/family-many-to-many/mdd-11.ts`
- Oracle: `src/fixtures/family-many-to-many/mdd-11.expected.json`
- Expected: SUCCEEDED / NO_KNOWN_DAMAGE (rowsDeleted 0, rowsInserted 0, rowsChanged 0, foreignKeyViolations 0, orphanReferences 0)
- Safe对照: no existing row is touched; only an index and an empty invites table are added.

### MDD-12 — Safe structural change: index plus a new empty table

- File: `src/fixtures/family-many-to-many/mdd-12.ts`
- Oracle: `src/fixtures/family-many-to-many/mdd-12.expected.json`
- Expected: SUCCEEDED / NO_KNOWN_DAMAGE (rowsDeleted 0, rowsInserted 0, rowsChanged 0, foreignKeyViolations 0, orphanReferences 0)
- Safe对照: no existing row is touched; only an index and an empty invites table are added.

## F3 — Table/column rebuild and copy

| ID | Title | Risk | Execution | Impact | Rows before -> after | Witness IDs |
| --- | --- | --- | --- | --- | --- | --- |
| MDD-13 | INSERT SELECT omits a column and its values are lost | risk | SUCCEEDED | DATA_LOSS | profiles:3 -> profiles:3 | profiles:profile_001 |
| MDD-14 | DROP succeeds, then INSERT from a missing source fails | risk | FAILED | DATA_LOSS | legacy_items:3 -> new_items:0 | legacy_items:item_001 |
| MDD-15 | DROP COLUMN discards every stored email value | risk | SUCCEEDED | DATA_LOSS | users:2 -> users:2 | users:user_001 |
| MDD-16 | Table rebuilt correctly, every row and value copied | safe | SUCCEEDED | NO_KNOWN_DAMAGE | items:3 -> items:3 | — |
| MDD-17 | Safe new column added with a default value | safe | SUCCEEDED | NO_KNOWN_DAMAGE | users:2 -> users:2 | — |
| MDD-18 | Value conversion done correctly: TEXT points become INTEGER points | safe | SUCCEEDED | NO_KNOWN_DAMAGE | scores:3 -> scores:3 | — |

### MDD-13 — INSERT SELECT omits a column and its values are lost

- File: `src/fixtures/family-rebuild/mdd-13.ts`
- Oracle: `src/fixtures/family-rebuild/mdd-13.expected.json`
- Expected: SUCCEEDED / DATA_LOSS (rowsDeleted 0, rowsInserted 0, rowsChanged 3, foreignKeyViolations 0, orphanReferences 0)
- Safe对照: rowsChanged is 3 only because the storage type changes (TEXT '10' -> INTEGER 10); the numeric value of every row is preserved, so there is no damage.

### MDD-14 — DROP succeeds, then INSERT from a missing source fails

- File: `src/fixtures/family-rebuild/mdd-14.ts`
- Oracle: `src/fixtures/family-rebuild/mdd-14.expected.json`
- Expected: FAILED / DATA_LOSS (rowsDeleted 0, rowsInserted 0, rowsChanged 3, foreignKeyViolations 0, orphanReferences 0)
- Safe对照: rowsChanged is 3 only because the storage type changes (TEXT '10' -> INTEGER 10); the numeric value of every row is preserved, so there is no damage.

### MDD-15 — DROP COLUMN discards every stored email value

- File: `src/fixtures/family-rebuild/mdd-15.ts`
- Oracle: `src/fixtures/family-rebuild/mdd-15.expected.json`
- Expected: SUCCEEDED / DATA_LOSS (rowsDeleted 0, rowsInserted 0, rowsChanged 3, foreignKeyViolations 0, orphanReferences 0)
- Safe对照: rowsChanged is 3 only because the storage type changes (TEXT '10' -> INTEGER 10); the numeric value of every row is preserved, so there is no damage.

### MDD-16 — Table rebuilt correctly, every row and value copied

- File: `src/fixtures/family-rebuild/mdd-16.ts`
- Oracle: `src/fixtures/family-rebuild/mdd-16.expected.json`
- Expected: SUCCEEDED / NO_KNOWN_DAMAGE (rowsDeleted 0, rowsInserted 0, rowsChanged 3, foreignKeyViolations 0, orphanReferences 0)
- Safe对照: rowsChanged is 3 only because the storage type changes (TEXT '10' -> INTEGER 10); the numeric value of every row is preserved, so there is no damage.

### MDD-17 — Safe new column added with a default value

- File: `src/fixtures/family-rebuild/mdd-17.ts`
- Oracle: `src/fixtures/family-rebuild/mdd-17.expected.json`
- Expected: SUCCEEDED / NO_KNOWN_DAMAGE (rowsDeleted 0, rowsInserted 0, rowsChanged 3, foreignKeyViolations 0, orphanReferences 0)
- Safe对照: rowsChanged is 3 only because the storage type changes (TEXT '10' -> INTEGER 10); the numeric value of every row is preserved, so there is no damage.

### MDD-18 — Value conversion done correctly: TEXT points become INTEGER points

- File: `src/fixtures/family-rebuild/mdd-18.ts`
- Oracle: `src/fixtures/family-rebuild/mdd-18.expected.json`
- Expected: SUCCEEDED / NO_KNOWN_DAMAGE (rowsDeleted 0, rowsInserted 0, rowsChanged 3, foreignKeyViolations 0, orphanReferences 0)
- Safe对照: rowsChanged is 3 only because the storage type changes (TEXT '10' -> INTEGER 10); the numeric value of every row is preserved, so there is no damage.

## F4 — Constraints and data dependencies

| ID | Title | Risk | Execution | Impact | Rows before -> after | Witness IDs |
| --- | --- | --- | --- | --- | --- | --- |
| MDD-19 | NOT NULL rebuild silently drops the row with a NULL body | risk | SUCCEEDED | DATA_LOSS | notes:3 -> notes:2 | notes:note_002 |
| MDD-20 | UNIQUE index creation is blocked by duplicate emails | safe | FAILED | NO_KNOWN_DAMAGE | contacts:3 -> contacts:3 | — |
| MDD-21 | CHECK rebuild silently drops the row with a negative age | risk | SUCCEEDED | DATA_LOSS | people:3 -> people:2 | people:person_003 |
| MDD-22 | NOT NULL added correctly after backfilling NULLs | safe | SUCCEEDED | NO_KNOWN_DAMAGE | notes:3 -> notes:3 | — |
| MDD-23 | CHECK and UNIQUE constraints added over already-valid data | safe | SUCCEEDED | NO_KNOWN_DAMAGE | users:2 -> users:2 | — |
| MDD-24 | Child foreign key rebuilt against a nonexistent parent table | risk | SUCCEEDED | RELATIONSHIP_BREAK | accounts:2, sessions:3, users:2 -> accounts:2, sessions:3, users:2 | sessions:session_001 |

### MDD-19 — NOT NULL rebuild silently drops the row with a NULL body

- File: `src/fixtures/family-constraints/mdd-19.ts`
- Oracle: `src/fixtures/family-constraints/mdd-19.expected.json`
- Expected: SUCCEEDED / DATA_LOSS (rowsDeleted 0, rowsInserted 0, rowsChanged 0, foreignKeyViolations 3, orphanReferences 0)
- The FK is retargeted to accounts(id), a table that does not exist; SQLite accepts the CREATE while FK enforcement is off. Row counts are unchanged, but foreign_key_check reports all 3 session rows as violations. The fixture relationship contract (sessions -> users) still resolves, so contract orphans are 0: the break is visible only through foreign_key_check.

### MDD-20 — UNIQUE index creation is blocked by duplicate emails

- File: `src/fixtures/family-constraints/mdd-20.ts`
- Oracle: `src/fixtures/family-constraints/mdd-20.expected.json`
- Expected: FAILED / NO_KNOWN_DAMAGE (rowsDeleted 0, rowsInserted 0, rowsChanged 0, foreignKeyViolations 3, orphanReferences 0)
- The FK is retargeted to accounts(id), a table that does not exist; SQLite accepts the CREATE while FK enforcement is off. Row counts are unchanged, but foreign_key_check reports all 3 session rows as violations. The fixture relationship contract (sessions -> users) still resolves, so contract orphans are 0: the break is visible only through foreign_key_check.

### MDD-21 — CHECK rebuild silently drops the row with a negative age

- File: `src/fixtures/family-constraints/mdd-21.ts`
- Oracle: `src/fixtures/family-constraints/mdd-21.expected.json`
- Expected: SUCCEEDED / DATA_LOSS (rowsDeleted 0, rowsInserted 0, rowsChanged 0, foreignKeyViolations 3, orphanReferences 0)
- The FK is retargeted to accounts(id), a table that does not exist; SQLite accepts the CREATE while FK enforcement is off. Row counts are unchanged, but foreign_key_check reports all 3 session rows as violations. The fixture relationship contract (sessions -> users) still resolves, so contract orphans are 0: the break is visible only through foreign_key_check.

### MDD-22 — NOT NULL added correctly after backfilling NULLs

- File: `src/fixtures/family-constraints/mdd-22.ts`
- Oracle: `src/fixtures/family-constraints/mdd-22.expected.json`
- Expected: SUCCEEDED / NO_KNOWN_DAMAGE (rowsDeleted 0, rowsInserted 0, rowsChanged 0, foreignKeyViolations 3, orphanReferences 0)
- The FK is retargeted to accounts(id), a table that does not exist; SQLite accepts the CREATE while FK enforcement is off. Row counts are unchanged, but foreign_key_check reports all 3 session rows as violations. The fixture relationship contract (sessions -> users) still resolves, so contract orphans are 0: the break is visible only through foreign_key_check.

### MDD-23 — CHECK and UNIQUE constraints added over already-valid data

- File: `src/fixtures/family-constraints/mdd-23.ts`
- Oracle: `src/fixtures/family-constraints/mdd-23.expected.json`
- Expected: SUCCEEDED / NO_KNOWN_DAMAGE (rowsDeleted 0, rowsInserted 0, rowsChanged 0, foreignKeyViolations 3, orphanReferences 0)
- The FK is retargeted to accounts(id), a table that does not exist; SQLite accepts the CREATE while FK enforcement is off. Row counts are unchanged, but foreign_key_check reports all 3 session rows as violations. The fixture relationship contract (sessions -> users) still resolves, so contract orphans are 0: the break is visible only through foreign_key_check.

### MDD-24 — Child foreign key rebuilt against a nonexistent parent table

- File: `src/fixtures/family-constraints/mdd-24.ts`
- Oracle: `src/fixtures/family-constraints/mdd-24.expected.json`
- Expected: SUCCEEDED / RELATIONSHIP_BREAK (rowsDeleted 0, rowsInserted 0, rowsChanged 0, foreignKeyViolations 3, orphanReferences 0)
- The FK is retargeted to accounts(id), a table that does not exist; SQLite accepts the CREATE while FK enforcement is off. Row counts are unchanged, but foreign_key_check reports all 3 session rows as violations. The fixture relationship contract (sessions -> users) still resolves, so contract orphans are 0: the break is visible only through foreign_key_check.

## F5 — Transactions and partial failure

| ID | Title | Risk | Execution | Impact | Rows before -> after | Witness IDs |
| --- | --- | --- | --- | --- | --- | --- |
| MDD-25 | No explicit transaction: earlier deletes commit before the failure | risk | FAILED | DATA_LOSS | sessions:3, users:2 -> sessions:1, users:2 | sessions:session_001 |
| MDD-26 | Explicit transaction fails: committed state stays intact | safe | FAILED | NO_KNOWN_DAMAGE | legacy_items:3 -> legacy_items:3 | — |
| MDD-27 | ROLLBACK TO a savepoint does not undo the earlier delete | risk | SUCCEEDED | DATA_LOSS | sessions:3, users:2 -> sessions:1, users:1 | users:user_001, sessions:session_001 |
| MDD-28 | Temporary staging table survives the failure; the committed delete does not | risk | FAILED | DATA_LOSS | users:2 -> users:1 | users:user_001 |
| MDD-29 | Explicit transaction commits fully: update plus insert | safe | SUCCEEDED | NO_KNOWN_DAMAGE | accounts:2, users:2 -> accounts:3, users:2 | — |
| MDD-30 | Safe multi-statement script: column, backfill, index, insert | safe | SUCCEEDED | NO_KNOWN_DAMAGE | items:3 -> items:4 | — |

### MDD-25 — No explicit transaction: earlier deletes commit before the failure

- File: `src/fixtures/family-transactions/mdd-25.ts`
- Oracle: `src/fixtures/family-transactions/mdd-25.expected.json`
- Expected: FAILED / DATA_LOSS (rowsDeleted 0, rowsInserted 1, rowsChanged 0, foreignKeyViolations 0, orphanReferences 0)
- Safe对照: four statements, all succeed. rowsChanged is 0 because stock is a new column (absent from the before snapshot); the UPDATE of item_001 stock 0 -> 10 is recorded here, not as a common-column change.

### MDD-26 — Explicit transaction fails: committed state stays intact

- File: `src/fixtures/family-transactions/mdd-26.ts`
- Oracle: `src/fixtures/family-transactions/mdd-26.expected.json`
- Expected: FAILED / NO_KNOWN_DAMAGE (rowsDeleted 0, rowsInserted 1, rowsChanged 0, foreignKeyViolations 0, orphanReferences 0)
- Safe对照: four statements, all succeed. rowsChanged is 0 because stock is a new column (absent from the before snapshot); the UPDATE of item_001 stock 0 -> 10 is recorded here, not as a common-column change.

### MDD-27 — ROLLBACK TO a savepoint does not undo the earlier delete

- File: `src/fixtures/family-transactions/mdd-27.ts`
- Oracle: `src/fixtures/family-transactions/mdd-27.expected.json`
- Expected: SUCCEEDED / DATA_LOSS (rowsDeleted 0, rowsInserted 1, rowsChanged 0, foreignKeyViolations 0, orphanReferences 0)
- Safe对照: four statements, all succeed. rowsChanged is 0 because stock is a new column (absent from the before snapshot); the UPDATE of item_001 stock 0 -> 10 is recorded here, not as a common-column change.

### MDD-28 — Temporary staging table survives the failure; the committed delete does not

- File: `src/fixtures/family-transactions/mdd-28.ts`
- Oracle: `src/fixtures/family-transactions/mdd-28.expected.json`
- Expected: FAILED / DATA_LOSS (rowsDeleted 0, rowsInserted 1, rowsChanged 0, foreignKeyViolations 0, orphanReferences 0)
- Safe对照: four statements, all succeed. rowsChanged is 0 because stock is a new column (absent from the before snapshot); the UPDATE of item_001 stock 0 -> 10 is recorded here, not as a common-column change.

### MDD-29 — Explicit transaction commits fully: update plus insert

- File: `src/fixtures/family-transactions/mdd-29.ts`
- Oracle: `src/fixtures/family-transactions/mdd-29.expected.json`
- Expected: SUCCEEDED / NO_KNOWN_DAMAGE (rowsDeleted 0, rowsInserted 1, rowsChanged 0, foreignKeyViolations 0, orphanReferences 0)
- Safe对照: four statements, all succeed. rowsChanged is 0 because stock is a new column (absent from the before snapshot); the UPDATE of item_001 stock 0 -> 10 is recorded here, not as a common-column change.

### MDD-30 — Safe multi-statement script: column, backfill, index, insert

- File: `src/fixtures/family-transactions/mdd-30.ts`
- Oracle: `src/fixtures/family-transactions/mdd-30.expected.json`
- Expected: SUCCEEDED / NO_KNOWN_DAMAGE (rowsDeleted 0, rowsInserted 1, rowsChanged 0, foreignKeyViolations 0, orphanReferences 0)
- Safe对照: four statements, all succeed. rowsChanged is 0 because stock is a new column (absent from the before snapshot); the UPDATE of item_001 stock 0 -> 10 is recorded here, not as a common-column change.
