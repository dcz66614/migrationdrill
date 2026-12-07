# FIX-FR1-04B progress — bundle rebuild from metadata HEAD + test-count correction (559)

- **Task:** FIX-FR1-04 follow-up correction (not a new feature). Base HEAD `24918ae`
  (FIX-FR1-04 metadata commit); freeze commit remains `1d87765`.
- **Commit message:** `P041-FIX-FR1-04B: rebuild bundle from metadata HEAD, correct test count (559)`

## What was wrong (coordinator-verified, not re-audited here)

1. Test total written as 574 (FIX-FR1-04 agent report + `08_release/REVIEW_INDEX.md:45`).
   Per-suite sum from the agent's own log (`FIX_FR1_04_LOGS/05-npm-test.log`) and the
   coordinator's re-run is 559 (20+21+66+11+53+14+42+53+53+32+47+113+6+20+8), 0 failed.
   574 was an addition error.
2. The bundle on disk had HEAD `1d87765`, whose tree records the freeze commit as
   PENDING in `REVIEW_INDEX.md` / `FILE_TREE.txt` (placeholder — the hash did not exist
   before commit 1 was created). The corrected index only exists in the `24918ae` tree,
   so the bundle had to be rebuilt from `24918ae`.

## Changes (this commit only)

- `08_release/REVIEW_INDEX.md:45` — `574 tests` → `559 tests`.
- `08_release/MigrationDrill_RC.bundle` — rebuilt from HEAD (`24918ae`) with
  `git bundle create 08_release/MigrationDrill_RC.bundle HEAD` (complete history).
  New bundle: **136,113,100 bytes**, SHA-256
  `6e777bacec9734b41d7664f055a1dfd65ec33525a69bfdfd111f78d11aefbeaf`,
  `git bundle list-heads` → HEAD `24918ae1b5e11bfab0b9a8e1e503410c5b02467b`.
  Size roughly doubled vs the old bundle (68,045,036 bytes) because the old bundle
  is itself a tracked blob in the `24918ae` tree: a complete bundle from `24918ae`
  contains both the history pack (~68 MB) and that blob (68,045,036 bytes). Expected,
  not an error.
- `08_release/EVIDENCE_INDEX.md` — bundle bytes / SHA-256 / list-heads updated to the
  new measured values; states explicitly that the freeze commit remains `1d87765`
  (parent of the bundle HEAD) and the bundle HEAD is the metadata commit `24918ae`.
  Also updated the "How to verify" step 1 (HEAD = `24918ae`, freeze `1d87765` is its
  parent), the bundle row in the evidence table (SHA + source task `FIX-FR1-04B rebuild`),
  and the note under the table (04B updated `REVIEW_INDEX.md` and this file again).
- `08_release/FILE_TREE.txt` — **unchanged** (verified: no diff; lists only the bundle
  filename at line 369, no hash).
- `08_release/MigrationDrill_RC.zip` — **untouched** (see red-line check below).

## Grep for other "574 test" claims

- `git grep -n '574 tests'` over tracked files: **zero matches** after the fix.
- Remaining `574` hits are SHA-256 fragments in `SHA256SUMS.txt`, `SOURCE_MANIFEST.csv`,
  `EVIDENCE_INDEX.md` (log-file hashes) and `574ms` durations in an old log — not test
  counts, left alone as instructed.
- One genuine test-count instance remains and was **deliberately not edited**:
  `FIX_FR1_04_PROGRESS.md:32` says "574 passed, 0 failed". That file is frozen
  FIX-FR1-04 evidence: it is part of the `1d87765` tree and inside the ZIP. Editing it
  would break the freeze integrity this task's red line protects. The correction lives
  in the release metadata (`REVIEW_INDEX.md:45`); the coordinator may add a correction
  note to the 04 record separately if desired.

## Acceptance (all run personally, real exit codes)

- `git bundle verify 08_release/MigrationDrill_RC.bundle` — **exit 0** ("is okay",
  "records a complete history"); `git bundle list-heads` → HEAD `24918ae1b5e11bfab0b9a8e1e503410c5b02467b`.
- `npm run verify:release` — **exit 0**: 357 files checked in ZIP, SHA-256 + byte size
  all match manifest; SHA256SUMS.txt covers all 357 manifest files; 30/30 fixtures;
  Python zipfile cross-check 357/357 filenames match manifest verbatim.
  ("verify:release PASS: 357 manifest files, ZIP content identical, 30/30 fixtures,
  licenses present.")
- ZIP red line — SHA-256 of `08_release/MigrationDrill_RC.zip` still
  `3e67c6fbc16b137ba4646f5d8553b95a9d0be249e2f701c956bcc7305f350eae`
  (39,210,839 bytes, mtime unchanged Dec 7 03:07, before this task started).
- Manifest vs freeze tree — `git ls-tree -r --name-only 1d87765` excluding `08_release/`
  vs `SOURCE_MANIFEST.csv` paths: **357 vs 357, zero differences** (`comm -3` empty).
- Full test suite **not** re-run (04 already all-green; this task changes no source or tests).

## Clone check — NOT done (as instructed)

No clone / checkout / unpack / extraction of the bundle was attempted: the runtime
safeguard explicitly prohibits it, and the 04 agent already stopped on the same
safeguard. Alternative evidence stands: `git bundle verify` exit 0 with "records a
complete history", plus staged-tree == manifest == ZIP contents (357/357) and
`verify:release` PASS (357/357 Python filenames). Arrange the clone check separately
if it is required before the R2 submission.
