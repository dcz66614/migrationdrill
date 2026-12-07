# MigrationDrill — 迁移演练台（P041）

SQLite migration rehearsal in the browser: run migration SQL against a fixed
synthetic in-memory SQLite database (official `@sqlite.org/sqlite-wasm`, in a
Dedicated Web Worker) and show what actually happened to the data — not just
whether the SQL succeeded.

- **Status:** FIX-R2-01 re-freeze (GPT final review R2 `FINAL_VERDICT: FAIL`,
  2026-12-07; R1 core defects all CLOSED, report v1 18-field contract
  restored; R2 found evidence gaps (final acceptance logs not archived,
  Git bundle over the 256 MiB read limit), a quoted-`load_extension`
  detector gap, and three minor doc staleness items — all closed by
  FIX-R2-01). Freeze commit: see `08_release/REVIEW_INDEX.md`. Supersedes the T014 freeze (base
  commit `e227e66`, T013 second-round review `FINAL_VERDICT: PASS`).
  Release package in `08_release/`. Ready for GPT final review round 3 —
  not yet accepted.
- **Spec:** `SPEC_FROZEN` (PROJECT_BOOK.md 1.0.0).
  The spec files live outside this repo under `verify/p041/` and are read-only.
- **Scope:** SQLite-only, synthetic data only, local-first, no LLM runtime.
  `SYNTHETIC PREVIEW — NOT A PRODUCTION SAFETY CERTIFICATION`.
- **Windows:** `WINDOWS_NOT_TESTED`.
- **Offline:** first load needs network to the local server (no service worker);
  once loaded, the app runs fully offline. See `docs/LIMITATIONS.md`.

## Run (T014 acceptance)

```bash
npm ci
npm run typecheck
npm run test
npm run test:e2e
npm run build
npm run verify:fixtures
npm run verify:release
```

## Layout

- `src/` — the product: React UI, SQLite WASM Worker, diff/oracle/report core,
  and the 30 fixed fixtures under `src/fixtures/`.
- `evidence/s0/poc/` — S0 proof-of-concept: Worker, case scripts, runner.
  Kept separate from the future formal `src/` modules.
- `evidence/environment/` — environment inventory (`T001_ENVIRONMENT.md`).
- `evidence/s0/` — S0 evidence: test logs, screenshots, progress notes.

## License

MIT. See `LICENSE`. The SQLite library itself is public domain, but the
`@sqlite.org/sqlite-wasm` npm package used here is licensed Apache-2.0 (its
JavaScript/WASM wrapper and distribution files). See `THIRD_PARTY_NOTICES.md`
for the full third-party license list and `08_release/SBOM.json` for the SBOM.
