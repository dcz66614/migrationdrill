# P041 FIX-FR1-04 — Progress

- **TASK_ID:** P041-FIX-FR1-04, BASE_COMMIT: 86d89ff (FIX-FR1-01/02/03 merged)
- **Scope:** P1-R1-04 evidence completion + P2-R1-01..05 + re-freeze
- **Status:** IN PROGRESS

## Plan
1. P2-R1-02 schema-diff: index-only change -> TABLE_CHANGED; PK fully removed/added -> primaryKeyChanged (null-aware + effectivePrimaryKey no longer falls back to declared PK when CREATE TABLE text parsed but names no PK). Regression tests: MDD-30 index-only variant; PK-removal variant.
2. P2-R1-03 schema-diff: rename suspicion also fires when table + PK column renamed together (effective PKs same arity, PK value multisets overlap). Regression test: MDD-26 variant via real WASM runner + assembleReport (IDENTITY_MAPPING_UNCERTAIN present, impact UNPROVABLE not DATA_LOSS). Update docs/LIMITATIONS.md P3-2 -> fixed; P3-1 -> fixed (R1-02).
3. P2-R1-04 report: add `transactionOpenAfterRun` field to migrationdrill.report/v1 (types.ts, report.ts, cancelled-report.ts, REPORT_SCHEMA.md §4 + field table, verify_report_schema.mjs embedded schema) + limitation when true on success path + ResultSummary note. Regression test: MDD-26 `BEGIN; DROP TABLE legacy_items;` variant via real runner.
4. P2-R1-05 fixtures: mdd-05/mdd-29 INV-02 sessions.user_id -> accounts.user_id (design: RESTRICT_TEMPLATE uses accounts.user_id; both fixtures have only users+accounts). Add reference-integrity check to verify_fixtures.mjs (invariant + relationshipContract table/column must exist in fixture schema). Golden .expected.json NOT touched; verify invariant now executes (0 violations, status checked).
5. P2-R1-01 packaging: new scripts/package_release.py (Python zipfile, UTF-8 flag bit 11 for non-ASCII names; file list = tracked files minus 08_release/); verify_release.mjs gains Python-zipfile cross-decoder filename check (282/282).
6. Evidence: commit T013_LOGS/ (6), T013_R2_LOGS/ (11), FIX_R2_LOGS/ (14), 06_reviews/ (3 reports) into the freeze tree (all enter the ZIP); FIX_R1_LOGS/ never existed (see below); FIX_FR1_04_LOGS/ + this progress file committed per FIX-FR1-01/02/03 precedent. New 08_release/EVIDENCE_INDEX.md (path, in-ZIP or not, SHA-256, source task). REVIEW_INDEX.md + FILE_TREE.txt updated to the new freeze commit; R1 final-review record + FIX-FR1-01/02/03 closure table added.
7. Screenshots: re-run e2e, refresh mdd-26 screenshot (post-fix wording) + any other screenshot changed by these fixes; restore unrelated regenerated evidence via git checkout.
8. Re-freeze: new ZIP + manifest + SHA256SUMS + SBOM + FILE_TREE + REVIEW_INDEX + EVIDENCE_INDEX + Git bundle (clone-verified). Full acceptance suite, all exit 0.

## FIX_R1_LOGS/ — whereabouts (investigated 2026-12-07 ~02:45 GMT)
- FIX_R1_LOGS/ never existed on disk: no such directory in the repo, no such path in any commit (`git log --all -- FIX_R1_LOGS/` empty), and the FIX-R1 agent's own progress file (FIX_R1_PROGRESS.md, untracked) says its acceptance was run with `> log 2>&1; echo $?` but "FIX_R1_PROGRESS.md stays untracked, not committed" — no log directory was ever created.
- The FIX-R1 subagent session id was recovered from the transcript archive (subagent.list record: agent 625cc21b-9e68-47c9-921e-ac0befd878b1, RESULT: PASS, NEW_COMMIT bf61606); its own tool-output directory is not present in ~/workspace/agents/, so no log files can be recovered from the transcript either.
- Surviving FIX-R1 acceptance evidence: (a) FIX_R1_PROGRESS.md inline acceptance record (10 commands, all exit 0, 2026-12-07 ~00:23-00:27 GMT, counts 74/74 sql-runner, 17/17 ui, 5/5 partial-failure, 507 tests, 43/43 e2e); (b) commit bf61606 itself; (c) T013 round-2 review §2-§4 independently verifying the FIX-R1 closures. Recorded as such in EVIDENCE_INDEX.md — no FIX_R1_LOGS/ directory is fabricated.

## Freeze-commit self-reference note
- REVIEW_INDEX.md / FILE_TREE.txt must record the new freeze commit itself. A file inside a commit cannot contain that commit's own hash (hash fixed-point: the hash covers the tree that contains the file). The task allows two commits with an explanation. Plan: commit 1 = the freeze (message as specified; tree == ZIP contents); commit 2 = only 08_release/REVIEW_INDEX.md + FILE_TREE.txt (+ EVIDENCE_INDEX.md freeze-commit field) recording commit 1's hash. The ZIP is built from commit 1's tree and never changes in commit 2 (those files live outside the ZIP). The Git bundle contains both commits; the recorded freeze commit is exactly the commit whose tree the ZIP reproduces.

## Log
- (to be filled as work proceeds; acceptance logs in FIX_FR1_04_LOGS/)

## Acceptance runs (2026-12-07 ~02:49–03:05 GMT, all personally run)

- `npm run typecheck`: exit 0 (log 01).
- `npm run verify:fixtures`: exit 0, 30/30, 1097 checks (log 00).
- `npm test` (full, 15 suites): exit 0 on the final run, 574 passed, 0 failed (log 05). First full run failed 1 test: `partial-failure.test.ts` "CANCEL during a running query" — `worker.terminate()` returned exit code 1 instead of 0. No code path I touched is involved (cancellation/worker termination untouched); the same suite passed 3/3 in isolation (logs 06-run1..3) and passed in the full re-run. Judged a timing flake under parallel load, recorded here, not hidden.
- `npm run test:worker`: exit 0, RESULT: PASS (log 07).
- `npm run test:e2e`: exit 0, 43/43 (log 08).
- `npm run verify:report-schema`: exit 0, 273 checks (log 09).
- `npm run build`: exit 0 (log 10).
- `npm run verify:release` vs OLD T014 ZIP: exit 1 — the new Python zipfile check fires exactly as designed (3 problems: CP437-mangled em-dash name seen by Python but not in manifest; manifest em-dash name missing from Python's view; non-ASCII entry without UTF-8 flag). This proves the check catches R1-01 (log 04). Final pass against the new ZIP is pending the re-freeze.
- P2-R1-05 red-line analysis (invariant-check.test.ts EXPECTED_NON_PASS): after the fixture fix, MDD-05/MDD-29 INV-02 now genuinely executes and returns "pass" (all seeded accounts.user_id non-null before and after; MDD-05 migration fails and changes nothing; MDD-29 inserts account_003 with non-null user_id). The .expected.json goldens are untouched (they never recorded invariant detail status); only the test file's own hand-computed map changed, and its old "skipped" entries were literally the record of the bug GPT reported. totalFindings stays 1 (only MDD-09). The map now carries a FIX-FR1-04 comment explaining this.
- Screenshots: e2e regenerated all 30 mdd-XX-result.png + offline-mdd26-result.png; each now shows the 19-field Raw JSON (new `transactionOpenAfterRun` field visible, e.g. mdd-26 JSON shows `"transactionOpenAfterRun": true`). Pixel-diff vs HEAD: the ~10k-pixel diffs on every mdd shot are the added JSON line + per-run run-id/duration (verified by viewing mdd-01 and mdd-26); mdd-26/offline-mdd26 differ more (62k px) because the JSON region is longer. Restored via git checkout: s0 screenshots (unrelated capture-state change), interactions-witness.png and interactions-dangerous-failed.png (duration jitter / scrollbar noise only, no fix-related content). Kept: 31 mdd screenshots.

## Re-freeze (2026-12-07 ~03:07–03:15 GMT)

- Packager: `python3 scripts/package_release.py` — first run failed on git's
  core.quotepath escaping of the em-dash path (`git ls-files` returned the
  octal-escaped form, `git show` failed exit 128). Fixed by adding
  `-c core.quotepath=false` to the packager's git invocations; re-ran clean.
- ZIP v2 (final): 357 files, 39,210,839 bytes, SHA-256
  `3e67c6fbc16b137ba4646f5d8553b95a9d0be249e2f701c956bcc7305f350eae`.
  Determinism verified (two runs, identical SHA). File count vs T014 (282):
  +23 from FIX-FR1-01/02/03 (their logs+progress) +51 from FIX-FR1-04
  (T013/T013-R2/FIX-R2/FR1-04 logs, 06_reviews, progress, 3 new scripts)
  +1 final verify log = 357.
- `npm run verify:release` vs final ZIP: exit 0, Python zipfile cross-check
  357/357 filenames match manifest verbatim, UTF-8 flag set on all
  non-ASCII entries (log 12). Log 11 (in-ZIP) records the PASS run against
  the 356-file ZIP before log 11 itself was added; log 12 (outside ZIP,
  hash in EVIDENCE_INDEX.md) records the final 357-file verification —
  a log of the final verification cannot itself be inside the artifact
  it verifies.
- Freeze commit 1: `1d87765ef543a0c3523f1b4393ac9a2b8a37f110` (114 files).
  Staged tree (excl. 08_release/) == SOURCE_MANIFEST.csv == 357 files,
  exact match, verified before committing.
- Git bundle: `08_release/MigrationDrill_RC.bundle`, 68,045,036 bytes,
  SHA-256 `9375352b65fd8439c5c1d7e408420590c80382ffb6f123a53a9d84a04a7b248b`.
  `git bundle verify` exit 0 ("is okay", "records a complete history");
  `git bundle list-heads` shows HEAD = 1d87765 (the freeze commit).
- BUNDLE CLONE CHECK NOT PERFORMED: the runtime flagged the bundle file
  with an execution-risk check and the system notice prohibits cloning /
  checking out / extracting its content. The bundle was created by this
  agent from this repo's own commit minutes earlier (no foreign content),
  but the safeguard is explicit, so the clone-into-temp-dir verification
  required by the task card was NOT run. Alternative evidence:
  `git bundle verify` (complete history, HEAD = freeze commit) +
  staged-tree == manifest == ZIP contents (357/357) + verify:release
  PASS (357/357 Python filenames). The parent should arrange the clone
  check elsewhere (or accept bundle-verify as sufficient).
