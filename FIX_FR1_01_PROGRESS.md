# FIX-FR1-01 Progress — qualify schema in snapshot/index/contract queries (P0-R1-01)

- Base: f935c21 (GPT final-review R1 FAIL frozen version).
- Task: GPT R1 §三 P0 — `captureTable` PRAGMA/COUNT/SELECT unqualified;
  TEMP same-name table shadows main table, committed delete missed.
- Status: fix + regression tests done; full acceptance green (all
  commands exit 0).

## 1. Reproduction (personal, real SQLite WASM 3.54.1 — not GPT's word)

Temporary probe (deleted after use) ran GPT's verbatim repro SQL
(`CREATE TEMP TABLE users ...; INSERT INTO temp.users SELECT * FROM
main.users; DELETE FROM main.users WHERE id='user_001';`) through
`runMigration` + `assembleReportForSql`:

- BEFORE fix: main `users` capture rowCount **2** (rows user_001 +
  user_002 — read from temp.users), `impactStatus`
  **NO_KNOWN_DAMAGE**, `rowDiffSummary.rowsDeleted` undefined/0,
  witnesses []. Defect confirmed exactly as GPT described.
- AFTER fix: main `users` rowCount **1** (user_002 only), temp `users`
  rowCount **2**, `impactStatus` **DATA_LOSS**,
  `rowDiffSummary.rowsDeleted` **1**, witness **users:user_001**.

## 2. Engine semantics verified on real WASM (probe 2, deleted)

- `PRAGMA main.table_info("users")` → main columns [id, email];
  `PRAGMA temp.table_info("users")` → temp columns [id, othercol];
  bare `PRAGMA table_info` → TEMP columns (shadowing confirmed).
- `PRAGMA main.index_list` / `PRAGMA temp.index_list` and
  `PRAGMA main.index_info` / `PRAGMA temp.index_info` all work.
- `PRAGMA foreign_key_check` (bare) returned **[]** even with a live
  TEMP-table FK violation present; `PRAGMA temp.foreign_key_check`
  returned that violation, `PRAGMA main.foreign_key_check` returned
  []. So the bare form already behaves main-only on this engine — the
  fix qualifies it `main.` anyway so the scope is explicit, not
  engine-dependent.
- SQLite has no `CREATE TEMP INDEX` and rejects a schema-qualified
  table in `CREATE INDEX`'s ON clause (`ON temp.users` → syntax
  error); the shadowing-index form is an unqualified
  `CREATE INDEX idx ON users(...)` after the TEMP table exists
  (temp-first resolution). A same-name index CAN exist in both
  schemas; the variant regression test uses that form.

## 3. Fix (src/worker/sql-runner.ts only)

Grep inventory of every unqualified table reference in src/ first:
only `captureTable`, `captureIndexes`, `captureState` contract
checks and the bare `foreign_key_check` were unqualified. The rest
were already schema-separated (`sqlite_master` vs
`sqlite_temp_master` catalog queries) or safe (`db-factory`
probe-table read-back runs before any user SQL; `PRAGMA foreign_keys`
is connection-level). Downstream (`snapshot.ts` tables/tempTables
maps, `row-diff.ts`, `relationship-check.ts`, `witness.ts`) already
keeps main/temp identity separate — no changes needed there.

- `captureTable`: `PRAGMA ${schema}.table_info`, `SELECT COUNT(*) FROM
  ${schema}."name"`, `SELECT * FROM ${schema}."name"` with schema =
  `main`/`temp`. ORDER BY uses the fixture PK only when every PK
  column exists in the captured columns — a shadowing TEMP table with
  a different column set (e.g. no `id`) must not throw and fail the
  whole capture over a legitimate migration intermediate; row order
  is only a determinism aid (diff keys rows by PK).
- `captureIndexes`: `PRAGMA ${schema}.index_list` /
  `PRAGMA ${schema}.index_info`; catalog cross-check unchanged
  (already per-schema).
- `captureState`: `PRAGMA main.foreign_key_check`; contract checks
  qualify `main.` on child scan, parent subquery, COUNT and sample
  SELECT. NOT IN logic untouched (NOT IN → NOT EXISTS is FIX-FR1-03).
- TEMP FK violations are NOT newly captured: `StateCapture` has no
  temp-violations field and the report schema is frozen; the oracle
  is main-schema. Noted here, not smuggled in.

## 4. Regression tests (real WASM, Node + real Worker)

`tests/integration/sql-runner.test.ts` — new describe
"TEMP shadowing keeps main/temp schema identity (FIX-FR1-01)", 3 tests:
1. GPT R1 P0 repro verbatim (capture + full report: DATA_LOSS,
   rowsDeleted 1, witness users:user_001).
2. Variant: TEMP table same name, different columns + TEMP index
   with the SAME name as the main index — main snapshot/index
   unaffected (main idx columns [email], temp idx [othercol]).
3. Variant: shadowing TEMP table without the declared PK column —
   capture still succeeds (ORDER BY guard), main delete still seen.

`tests/integration/worker-harness.ts` — new check 9
`9-fix-fr1-01-shadow`: same repro through a fresh real headless
Chromium Worker (MDD-28 spec + GPT migration SQL): DATA_LOSS,
rowsDeleted 1, witness users:user_001.

## 5. Acceptance (logs in FIX_FR1_01_LOGS/)

| command | exit | result |
|---|---|---|
| npm run typecheck | 0 | clean |
| npm run test:sql-runner | 0 | 78/78 (75 + 3 new) |
| npm test (full, 15 suites) | 0 | 516 tests (513 + 3 new), incl. worker check 9 PASS, S0 A–G PASS |
| npm run test:worker | 0 | node 8/8 + harness allPass true, check 9 PASS |
| npm run verify:fixtures | 0 | 30/30, 892 checks |
| npm run verify:report-schema | 0 | 243 checks passed |
| npm run test:e2e | 0 | 43/43 passed |
| npm run build | 0 | vite build clean (5.49s) |

## 6. Files changed (to be committed as ONE commit)

- src/worker/sql-runner.ts (fix)
- tests/integration/sql-runner.test.ts (3 regression tests)
- tests/integration/worker-harness.ts (check 9)
- FIX_FR1_01_PROGRESS.md (this file)
- FIX_FR1_01_LOGS/ (acceptance logs)

Generated files touched by test runs (evidence/ screenshots/traces,
tests/integration/worker-test.log) are restored with `git checkout`
before commit and are NOT included.

## 7. Open / leftover

- None in this task's scope. TEMP-schema FK violations remain
  uncaptured by design (frozen report schema; see §3).
