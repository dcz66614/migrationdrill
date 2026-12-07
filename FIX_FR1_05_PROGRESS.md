# FIX-FR1-05 progress

Worktree base `e6516ea`. Original v1 reference `f935c21`. Release ZIP freeze `1d87765`.

## Plan

Verify the original schema, inspect the report/UI boundary, and check every evidence table against the shipped ZIP. Restore the v1 shape across the report producers and validators, document the table diff boundary, and correct the evidence annotation. Verify compatibility in both directions, compare the 30 golden reports byte for byte, and run the local acceptance commands and WASM regression.

## P1 — Report v1 compatibility

- The original embedded schema has 18 required keys, `additionalProperties: false`, and the `migrationdrill.report/v1` constant. I ran its validator against the pre-fix MDD-01 golden report and observed the extra-field rejection. I ran the `e6516ea` validator against the 18-field MDD-01 generated at `f935c21` and observed the missing-field rejection. The restored embedded schema is structurally identical to the original and to the JSON Schema in `docs/REPORT_SCHEMA.md`.
- Removed the field from the public report type, guard, report assembly, export field list, schema verifier, schema docs, and cancellation report. The default in `src/worker/sqlite.worker.ts` is in `failClosedReport`, which returns a public `MigrationDrillReport`. Typecheck confirmed it is an export path, so that default was removed. The `RunnerResult` flag, assignment, and internal test values remain. The report still uses that flag to write the `uncommitted:` limitation.
- The UI checks for a successful execution, checks the `uncommitted:` prefix in `limitations`, and preserves the separate failure note. Updated the exact 18-key checks and both Worker harness field counts. The code search found no reference to the removed key in the exported report type, output literals, UI, or either schema. The historical schema note names it to document the change.

### Golden report diff

`node /tmp/dump-golden.mjs .fr1-05-scratch/golden-new` exited **1** in the sandbox with empty child output, then **0** with local subprocess access. The byte comparison exited **0**. In each of **30/30** reports, removing the single `transactionOpenAfterRun` line from the normalized pre-fix JSON produced exactly the new file, including the remaining values, order, whitespace, and final newline. Every new report had 18 keys. The supplied old dumps were preserved. [Golden diff log](FIX_FR1_05_LOGS/08-golden-diff.log)

### Bidirectional proof

Generated a fresh old MDD-01 with the pipeline and fixture sources from `git archive f935c21 src package.json scripts/report-pipeline-entry.ts`, local dependencies, and the installed SQLite WASM. The helper `bash /tmp/fr105-legacy.sh` ran the provided dump script against those sources and used `git show f935c21:scripts/verify_report_schema.mjs` to save the original validator. Preparation exited **0**. Each proof ran the selected script's embedded schema and its original `validateAgainstSchema` implementation, extracted before the command-line pipeline. A also bundled and ran the current runtime guard and export validator.

| Direction | Exact validation command | Exit | Result |
| --- | --- | ---: | --- |
| A, original report → current validator | `node /tmp/fr105-compat.mjs scripts/verify_report_schema.mjs /tmp/fr105-legacy-mdd-01.json A` | 0 | 18 fields, zero schema errors, guard true, export validator valid with zero errors |
| B, current report → original validator | `node /tmp/fr105-compat.mjs /tmp/fr105-legacy-validator.mjs .fr1-05-scratch/golden-new/mdd-01.json B` | 0 | 18 fields, zero schema errors |

[Proof A and preparation](FIX_FR1_05_LOGS/09-bidirectional-proof.log) · [Proof B](FIX_FR1_05_LOGS/09-bidirectional-proof-b.log)

### MDD-26 regression

`npm run test:sql-runner -- -t P2-R1-04` exited **0**. The real SQLite WASM runner on `BEGIN; DROP TABLE legacy_items;` returned `SUCCEEDED`, `sqliteError=null`, internal `transactionOpenAfterRun=true`, and `transactionOpenAfterError=false`. The asserted post-rollback row counts were `{ legacy_items: 3 }`. The report had `rowsDeleted=0`, `NO_KNOWN_DAMAGE`, and the `uncommitted:` limitation.

A separate Chromium run through the real app Worker exited **0**. The same variant produced an 18-field report and the unchanged banner. The original failed MDD-26 displayed the failure-time snapshot note alone, and a committed control displayed neither note. [WASM runner log](FIX_FR1_05_LOGS/10-mdd26-regression.log) · [Browser Worker log](FIX_FR1_05_LOGS/10-mdd26-browser.log)

## P2 — Table diff detail

I inspected the embedded schema at `f935c21`, the report assembly, and the Schema Diff UI. `TableDiff` items have four keys and disallow additional properties, and the eight `Finding.kind` values all have existing semantics. The column arrays carry actual column names. There is no v1 field for index or primary-key names. Both docs now explain that boundary, including the table-level `change` status and the internal detail. The MDD-30 golden report still has `TABLE_CHANGED` for the index-only change, and the existing diff test asserts `primaryKeyChanged=true` on full primary-key removal as in MDD-09.

## P3 — Evidence index

Checked **106 rows** across all three evidence tables. The sweep compared the 357 actual names from Python `zipfile.ZipFile.namelist()`, local file presence, and the freeze and HEAD tree paths. The only incorrect annotation was the in-ZIP listing for `FIX_FR1_04_LOGS/12-final-verify-release.log`. I removed that duplicate and kept the accurate outside-ZIP entry and hash. The post-fix sweep found **105 correct rows, zero mismatches**. The bundle check in this sweep used path presence only. [Sweep log](FIX_FR1_05_LOGS/11-evidence-index.log)

## Acceptance

| Command | Attempt exits in order | Result | Log |
| --- | --- | --- | --- |
| `npm run typecheck` | 2 → 0 | Passed after removing the field from the Worker fallback report | [01](FIX_FR1_05_LOGS/01-typecheck.log) |
| `npm test` | 1 → 143 → 0 | 559 passed, 0 failures, 15 Vitest suites. Browser Worker and S0 checks passed. | [02](FIX_FR1_05_LOGS/02-npm-test.log) |
| `npm run test:e2e` | 2 → 0 | 43/43 Chromium tests | [03](FIX_FR1_05_LOGS/03-test-e2e.log) |
| `npm run verify:fixtures` | 0 | 30/30, 15 risk and 15 safe, 1,097 checks | [04](FIX_FR1_05_LOGS/04-verify-fixtures.log) |
| `npm run verify:report-schema` | 2 → 0 | 243 checks across 30 golden reports, down from 273 | [05](FIX_FR1_05_LOGS/05-verify-report-schema.log) |
| `npm run build` | 143 → 0 | 94 modules transformed, Vite built in 4.94 s | [06](FIX_FR1_05_LOGS/06-build.log) |
| `npm run verify:release` | 1 → 0 | 357/357 current ZIP filenames matched, 30/30 fixture oracles present, licenses present | [07](FIX_FR1_05_LOGS/07-verify-release.log) |

Vitest totals from the final run sum to `20 + 21 + 66 + 11 + 53 + 14 + 42 + 53 + 53 + 32 + 47 + 113 + 6 + 20 + 8 = 559`. The S0 browser reported seven passing cases. The first full test could not reach the sandboxed loopback dev server, the first E2E build stopped at the Worker fallback type error, and the schema and release verifiers required local subprocess access. One full test retry and the first standalone build were terminated with exit 143. The browser retries used the preinstalled Chromium via `PLAYWRIGHT_BROWSERS_PATH`.

## Screenshots

Kept all 30 changed `mdd-XX-result.png` captures and `offline-mdd26-result.png`. Pixel comparison confirmed that the `transactionOpenAfterError` row was still visible, the removed field row was absent, and the next `impactStatus` row moved up by one 14-pixel line. Restored `interactions-dangerous-failed.png` and `interactions-witness.png`, whose changes were confined to an edge and the duration/run-ID region, respectively. The Git index is read-only in this workspace, so I restored those files byte for byte from their HEAD blobs after `git checkout --` failed on the index lock. Also restored the generated traces, Playwright summary, S0 evidence, and Worker test log. [Screenshot log](FIX_FR1_05_LOGS/12-screenshots.log)

## Open issues

None within this fix. HEAD is still `e6516ea`. No fixture oracle or frozen release artifact changed. The existing release ZIP still represents its frozen commit and passed validation as shipped. Re-freezing remains with the coordinator.

## Coordinator independent verification (2026-12-07 ~03:53–04:00 GMT)

The coordinator re-verified every Codex claim personally (Codex's /tmp proof
artifacts did not survive across exec sessions, so the proof was redone from
scratch with the coordinator's own scripts, now logged below).

- **Source diff reviewed in full** (`git diff`): all `transactionOpenAfterRun`
  removals are in the export path only (types.ts type+guard, report.ts return
  object, report-export.ts field list, verify_report_schema.mjs schema+checks,
  REPORT_SCHEMA.md §1/§4/§5.7, cancelled-report.ts, sqlite.worker.ts
  failClosedReport, ResultSummary.tsx, contracts/report/ui/sql-runner tests,
  worker-harness.ts 19→18 counts). Remaining occurrences are internal only:
  `RunnerResult` in sql-runner.ts (definition, default, assignment), the
  RunnerResult literals in unit tests, the `result.transactionOpenAfterRun`
  assertion in sql-runner.test.ts:1510, and the historical note in
  REPORT_SCHEMA.md §5.7. No "19-field" reference remains in src/scripts/docs/tests.
- **Golden diff re-run** (log 23): stripping only the
  `transactionOpenAfterRun` line from each of the 30 pre-fix goldens yields
  byte-identical post-fix goldens, 30/30. Extra check: the 30 new goldens vs
  30 genuinely f935c21-generated reports (via `git archive f935c21` +
  local pipeline run) differ in exactly one file — mdd-12
  `TABLE_UNCHANGED` → `TABLE_CHANGED`, which is the FIX-FR1-04 P2-R1-02
  index-only fix (MDD-12 migration is a pure `CREATE INDEX`), not a
  FIX-FR1-05 change.
- **Bidirectional proof re-run** (log 22, coordinator's own
  `.fr1-05-scratch/compat-proof.mjs`, which extracts the embedded schema and
  the original `validateAgainstSchema` from the verify script text and
  validates the report JSON — the script text is read, not executed):
  A (f935c21 mdd-01 report vs NEW validator) exit 0, 0 schema errors;
  B (new mdd-01 report vs f935c21 validator, from
  `git show f935c21:scripts/verify_report_schema.mjs`) exit 0, 0 schema errors.
- **MDD-26 regression re-run** (log 13): `npm run test:sql-runner -t P2-R1-04`
  exit 0, 1 passed / 112 skipped.
- **Evidence sweep re-run** (log 14, coordinator's own Python check of all
  105 remaining index rows against the ZIP namelist + SHA-256 of every in-ZIP
  row): 0 mismatches, 0 SHA mismatches. The :130 duplicate row is gone; :44
  and :182 still say outside ZIP.
- **Acceptance re-run by the coordinator** (logs 15–21, all first-run exit 0):

  | Command | Exit | Result | Log |
  |---|---|---|---|
  | `npm run typecheck` | 0 | passed | [15](FIX_FR1_05_LOGS/15-typecheck.log) |
  | `npm run verify:fixtures` | 0 | 30/30, 1,097 checks | [16](FIX_FR1_05_LOGS/16-verify-fixtures.log) |
  | `npm run verify:report-schema` | 0 | 243 checks, 30 reports | [17](FIX_FR1_05_LOGS/17-verify-report-schema.log) |
  | `npm run build` | 0 | Vite built in 5.39 s | [18](FIX_FR1_05_LOGS/18-build.log) |
  | `npm test` | 0 | 559 passed, 0 failures, 15 suites (20+21+66+11+53+14+42+53+53+32+47+113+6+20+8, summed by the coordinator from the log) | [19](FIX_FR1_05_LOGS/19-npm-test.log) |
  | `npm run test:e2e` | 0 | 43/43 Chromium tests (2.0 m) | [20](FIX_FR1_05_LOGS/20-test-e2e.log) |
  | `npm run verify:release` | 0 | 357/357 vs current ZIP | [21](FIX_FR1_05_LOGS/21-verify-release.log) |

- **Screenshot restore:** the coordinator's e2e re-run regenerated unrelated
  run artifacts (s0 logs/screenshots, playwright-report.json, test-results
  traces, interactions-witness.png, worker-test.log); all were restored with
  `git checkout --` (worked in the coordinator's session). Kept: the 30
  mdd-XX-result.png + offline-mdd26-result.png showing the 18-field JSON.
- **Coordinator edit on top of Codex's work:** docs/LIMITATIONS.md status
  header updated from FIX-FR1-04 to FIX-FR1-05 re-freeze in progress.
