# Known Limitations — MigrationDrill (P041)

- **Project:** MigrationDrill (P041), SPEC 1.0.0
- **Status at writing:** FIX-FR1-05 re-freeze in progress (Codex second-round
  review `FINAL_VERDICT: FAIL`, 2026-12-07: new P1 report-schema contract
  break, P2 report/UI boundary, P3 evidence-index typo — see §4 and
  `FIX_FR1_05_PROGRESS.md`). Supersedes the FIX-FR1-04 re-freeze (base
  commit `1d87765`, metadata `24918ae`/`e6516ea`).
- **Scope reminder:** `SYNTHETIC PREVIEW — NOT A PRODUCTION SAFETY CERTIFICATION`.
  A migration passing on these 30 fixed synthetic fixtures does not prove it is
  safe on a real production database.

This document records every known limitation found by the T013 independent reviews
and the T012 acceptance work. Items are recorded, not silently fixed, so a reader
of the release package sees exactly what the tool does not do.

## 1. Cold-load offline limitation (P2-6)

**The app cannot be loaded cold while offline.** There is no service worker (by
design, T011 scope), so the first load of the page requires network access to the
local dev/preview server (or to wherever the built app is served from). Once the
page and its local assets (including the SQLite WASM file) have loaded, the app
keeps working with the outside network cut: the loaded app runs rehearsals with
correct verdicts, because every resource it needs is local and it makes no
external requests.

In short:

- First load: **network to the local server is required** (no service worker).
- After load: **fully offline use works** (no external requests, no telemetry,
  no `localStorage`/`IndexedDB` writes).

This was previously recorded only in the T012 progress notes and in the offline
E2E test comments (`tests/e2e/offline.spec.ts`); it is a user-visible limitation
and belongs here and in the README.

## 2. Playwright `setOffline` test boundary

Playwright's `context.setOffline(true)` is harsher than real offline: it blocks
even loopback fetches, so a freshly loaded Worker cannot fetch its local WASM
file. A real machine with Wi-Fi off still serves localhost; Playwright cannot
simulate that. Under this harsher cut the app must fail closed to
`INCOMPLETE` / `UNPROVABLE` (never a false clean bill) — verified 2026-12-06
("Worker error: undefined", impact `UNPROVABLE`). Do not read the offline E2E
test as proof that a cold load works offline; it proves the opposite direction
(fail-closed), per §1.

## 3. Windows not tested

**`WINDOWS_NOT_TESTED`.** All acceptance runs (unit, integration, Playwright E2E,
build) were executed on Linux. Windows behaviour has not been run or verified.
The project book and plan require this to be stated, not assumed.

## 4. Known review findings (P3) — recorded, not fixed

T013 found no P0/P1/P2 items at the second round. Six P3 items remain open.
They are low-impact, fail-closed where they matter, and are recorded here rather
than fixed in the freeze (fixing any of them would change source code and require
a return to T013).

### P3-1 (new, T013 round 2) — `splitStatements` splits inside a `CREATE TRIGGER` body

`src/worker/sql-runner.ts` (`splitStatements`) splits statements on any `;`
outside quotes/comments, without recognising a `CREATE TRIGGER … BEGIN … END`
block. A legal trigger migration such as

```sql
CREATE TRIGGER trg AFTER INSERT ON t BEGIN
  UPDATE t SET v='x' WHERE id=NEW.id;
  DELETE FROM t WHERE v='gone';
END;
```

is split into three fragments, and the run fails with
`SQLITE_ERROR: sqlite3 result code 1: incomplete input`. The failure is
fail-closed (a false FAILED, not a missed danger), no fixture contains a
trigger, and the project book (§4.2) explicitly does not promise full
trigger/view/virtual-table semantics. Possible fixes (not applied): track
`CREATE TRIGGER` state and do not split inside `BEGIN…END`, or reject
`CREATE TRIGGER` explicitly in the validator with a readable reason instead of
letting it fail as `incomplete input`.

### P3-1 (old, T013 round 1) — FIXED in FIX-FR1-04 (P2-R1-02): primary key wholly removed now triggers `primaryKeyChanged`

Was: `src/core/schema-diff.ts` (`effectivePrimaryKey`) fell back to the
fixture's declared primary key when the parsed schema had no PK, so removing
a PK constraint outright did not raise `primaryKeyChanged`.

Fix: the PK *constraint* is now compared as parsed (`constraintPrimaryKey`),
null-aware — a wholly removed PK reports `primaryKeyBefore: [...], primaryKeyAfter: null,
primaryKeyChanged: true`. Row identity is unchanged: rows keep matching on the
declared PK columns deterministically (MDD-09 is the live case — members
rebuilt without its composite key still matches on `(org_id, user_id)`, so the
duplicate pair is still detected as a UNIQUE violation and the fixture keeps
its `CONSTRAINT_REGRESSION` verdict). The `IDENTITY_MAPPING_UNCERTAIN`
finding fires only when the PK change actually makes row identity unusable
(no declared PK survives the removal). Regression tests: unit tests in
`tests/unit/diff.test.ts` (removal with / without a declared PK; addition) and
a real-WASM MDD-09 test in `tests/integration/sql-runner.test.ts`.

### P3-2 (old) — FIXED in FIX-FR1-04 (P2-R1-03): cross-table move with a renamed PK column now raises uncertainty

Was: `src/core/witness.ts` (`rowMoved`) and the schema-diff table-rename
heuristic both required the PK column name to match. If a table and its PK
column were renamed together, rows were reported as deleted + inserted
(fail-closed, impact `DATA_LOSS`) without an `IDENTITY_MAPPING_UNCERTAIN`
finding.

Fix: the schema-diff rename suspicion now also compares the *effective*
primary keys' value multisets, so `legacy_items.id -> migrated_items.item_id`
with the same row values fires
`IDENTITY_MAPPING_UNCERTAIN:legacy_items~migrated_items` and the impact
becomes `UNPROVABLE` instead of a false `DATA_LOSS` (rows are still reported
separately — no rename is inferred). No general rename inference was added;
only the uncertainty is declared, per project book §10.3. Regression tests:
unit tests in `tests/unit/diff.test.ts` (overlap fires; disjoint values do
not) and a real-WASM MDD-26 variant test in
`tests/integration/sql-runner.test.ts`.

### P3-3 (old) — CHECK evaluator diverges from SQLite for arithmetic on TEXT

`src/core/invariant-check.ts` (`arithmetic()`) returns null for non-numeric
operands, while SQLite coerces TEXT to numbers (e.g. `'10' + 1 = 11`). No
fixture CHECK expression uses arithmetic; other unsupported constructs already
go to `UNPROVABLE`.

### P3-4 (old) — `protocol.ts` comment is imprecise

`src/worker/protocol.ts` (`RunResponse` docs) says the snapshots "describe
uncommitted state" when `transactionOpenAfterError` is set. In fact the report
judges committed state; the failure-time snapshot is only a preview of
uncommitted state. Documentation only; the report itself is correct.

### P3-5 (old) — witness `UPDATE` statement parsing edge cases

`src/core/witness.ts` (`statementFacts`) splits the SET clause on commas and
truncates at `\bWHERE\b`; a function call containing a comma in a SET value, or
a string literal containing the word WHERE, may parse incompletely. On parse
failure the column set is recorded as empty and the finding is judged as damage
(fail-closed). Fixtures are unaffected.

### v1 schema diff detail in the report and UI

The exported `tableDiffs` and the Schema Diff UI list column-level
details through `columnsAdded` and `columnsRemoved`. Index additions
and primary-key removals appear in the internal diff and are reflected
in the table’s `change` status. An index-only addition yields
`TABLE_CHANGED`. The report and UI omit the index and primary-key names
by design under v1. Each `TableDiff` item sets
`additionalProperties: false`, and `Finding.kind` is a closed
eight-value enum.

## 5. Out-of-scope by design (project book §4.2)

The following are not limitations discovered by review but frozen scope
boundaries. Do not expect the tool to do them:

- PostgreSQL, MySQL, SQL Server, MongoDB, libSQL-hosted or any non-SQLite dialect.
- Production database connections, production data import, backup/restore.
- Migration generation, migration history management, or ORM CLI invocation.
- Automatic SQL repair, automatic rollback, automatic deploy approval.
- Formal safety proof for arbitrary SQL; a general-purpose SQL AST analyser.
- Production concurrency, locking, crash recovery, disk I/O, WAL, or network
  failure simulation.
- Full semantics for triggers, views, virtual tables, extension loading and
  custom functions (see P3-1 above for triggers).
- Proof that application code is compatible after a migration.
- Any claim that a synthetic rehearsal certifies production safety (§0).

## 6. Resource limits (enforced, fail-closed)

- SQL input: at most 256 KiB (rejected with an explanation above that size).
- Each fixture: at most 2,000 rows.
- Single run timeout: 5,000 ms by default; on timeout the run reports
  `INCOMPLETE`, never a clean bill.
- One run = one fresh `:memory:` database, destroyed afterwards; no file is
  persisted and no database file is ever mounted.
