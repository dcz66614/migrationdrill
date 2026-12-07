# FIX-FR1-03 Progress — replace NOT IN with correlated NOT EXISTS in contract checks (P1-R1-03)

Task card: FIX-FR1-03 (GPT final review R1 §三, P1). Base: d120b52 (FIX-FR1-01, FIX-FR1-02 merged).
Specs: PROJECT_BOOK.md §6 FR-08, §10.4; IMPLEMENTATION_PLAN.md §7.3, §9.

## Defect

The orphan (contract) check in `src/worker/sql-runner.ts` used

```sql
WHERE <child cols> IS NOT NULL AND (<childCols>) NOT IN (SELECT <parentCols> FROM main."parent")
```

When the parent key column contained a NULL, `'user_999' NOT IN (NULL, ...)`
evaluates to UNKNOWN instead of TRUE, so the row was filtered out of the
WHERE clause and the orphan was silently missed.

## Step 1 — reproduction (real SQLite WASM 3.54.1, before the fix)

Temporary probe (`tests/integration/probe-fr1-03.test.ts`, deleted after use):
GPT R1 P1 repro verbatim on the MDD-25 schema/seed — rebuild `sessions`
without the FK, insert `NULL` into `users(id)`, insert
`session_004 -> user_999`. Pre-fix result, confirmed live:

- `executionStatus: SUCCEEDED`, `sqliteError: null`
- `contractChecks[0].orphanCount: 0`, `sampleOrphans: []`
- `impactStatus: NO_KNOWN_DAMAGE`, `findings: []`

Exactly GPT's claim. Reproduction succeeded; the fix went ahead.

## Fix

### `src/worker/sql-runner.ts` (contract check, ~1013–1052)

Correlated NOT EXISTS with per-column `=`; child aliased `c`, parent `p`.
COUNT and sampling share one `FROM … WHERE …` string, so count and
witnesses cannot disagree. FIX-FR1-01 `main.` qualification untouched.

```sql
FROM main."child" c
WHERE c."fk1" IS NOT NULL [AND c."fk2" IS NOT NULL …]
  AND NOT EXISTS (
    SELECT 1 FROM main."parent" p
    WHERE p."pk1" = c."fk1" [AND p."pk2" = c."fk2" …]
  )
```

NULL semantics, written into the code comment at the change:

- Child FK column NULL → not an orphan (SQL FK semantics: NULL means "no
  reference"); the existing guard (`IS NOT NULL` on every child column)
  is unchanged and still excludes such rows.
- Parent key column NULL → can never match a child key (`NULL = x` is
  UNKNOWN), so a child row whose key matches no parent row — including
  when the only candidate parent keys are NULL — is an orphan and is now
  found.
- Composite keys match only when every column pair is equal; one unequal
  (or NULL) column makes the row orphan.

### `tests/unit/fixtures.test.ts` (test-side oracle — second NOT IN site)

The golden-oracle computation in the fixture tests used the same NOT IN
pattern for contract orphans. It is the same defect in the oracle itself,
so it was changed to the identical correlated NOT EXISTS form. No frozen
golden changed: no frozen fixture has a NULL parent key, and all 30
goldens still pass (see acceptance).

### `src/core/relationship-check.ts` (consumer audit — no change needed)

Audited, not changed:

- It issues no SQL; it only consumes `orphanCount` / `sampleOrphans`.
- `pkRecord` / `witnessRow` pass NULL through as `null`
  (`snapshot.ts`: `v ?? null`; BLOB → hex); `canonicalPrimaryKey`
  type-tags NULL as `["null", null]`, so NULL PK values sort and dedup
  deterministically and cannot collide with a real value.
- `rowSortKey` maps `undefined` → `null` before `JSON.stringify`.
- Sample sorting, finding construction, and the
  `ORPHAN_REFERENCE:contract:…` witness all work on the returned rows
  as-is. The repro witness (`pk {id: "session_004"}`, `after
  {id: "session_004", user_id: "user_999"}`) is produced correctly —
  verified by the regression test below.

### Whole-repo grep

After the fix, `grep -rn "NOT IN" src tests scripts` finds only comments
explaining the old form; no SQL `NOT IN` remains. `NOT EXISTS` occurs
only at the two fixed sites (runner + fixture-test oracle). Relationship
checking has no other NOT IN / NOT EXISTS use.

## Post-fix reproduction (same probe, same SQL)

- `contractChecks[0].orphanCount: 1` (was 0)
- `sampleOrphans: [{id: "session_004", user_id: "user_999"}]`
- Finding `ORPHAN_REFERENCE:contract:sessions->users`, severity `high`,
  summary `1 row(s) in sessions reference a missing users(id) key via
  user_id. The after schema no longer declares this foreign key (FK
  removed or retargeted), so foreign_key_check alone cannot see the
  break.`
- `impactStatus: RELATIONSHIP_BREAK` (was `NO_KNOWN_DAMAGE`)

## Regression tests (real WASM; `tests/integration/sql-runner.test.ts`, new describe "NULL parent key no longer hides orphans (FIX-FR1-03)")

1. **GPT R1 P1 repro** — MDD-25 spec + verbatim repro SQL. Before capture
   orphanCount 0; after orphanCount 1, sample exactly `session_004 /
   user_999`; report `RELATIONSHIP_BREAK`, one `ORPHAN_REFERENCE`
   finding (high) with the session_004 witness; flat witnesses contain
   `sessions:session_004`.
2. **Variant: NULL parent + several orphan children** — repro SQL plus
   `session_005 -> user_998`, `session_006 -> user_999`. orphanCount 3,
   sample ids `[session_004, session_005, session_006]`; valid
   `session_001` not an orphan; report `RELATIONSHIP_BREAK`, finding
   summary states `3 row(s)`.
3. **Variant: NULL child FK is not an orphan** — ad-hoc spec, nullable
   `events.user_id`, seeded `event_002` with NULL FK. Before orphanCount
   0; after orphanCount 1 with sample only `event_003 -> user_999`
   (the NULL parent key does not pull `event_002` in); report
   `RELATIONSHIP_BREAK`, witnesses contain `events:event_003`, not
   `events:event_002`.
4. **Variant: composite key** — ad-hoc spec, parent `pairs(a, b)`,
   contract `(a, b) -> (a, b)`, parent gains NULL-key row `(NULL, '9')`.
   `link_002 (1, 9)` (a matches, b does not) and `link_003 (2, 2)`
   (neither matches) are orphans; `link_004 (1, 2)` (exact match) is
   not. orphanCount 2, samples `[link_002, link_003]`; report
   `RELATIONSHIP_BREAK`, finding summary states `2 row(s)`.

Note on the report-level assertions in variants 2 and 4: the T009
extractor deliberately minimises each `ORPHAN_REFERENCE:contract`
finding (and the flat witness list) to one witness row, so the report
proves the break with the first orphan; the full count and sample are
asserted at capture level (`contractChecks`). The first draft of these
two tests asserted all orphan ids in the flat witness list and failed
on that minimisation — the tests were corrected, not the product; the
minimisation is pre-existing designed behaviour
(`src/core/witness.ts`, per-finding minimisation).

## Browser Worker harness (`tests/integration/worker-harness.ts`, check 10)

`10-fix-fr1-03-null-parent`: real headless Chromium Worker runs the
verbatim repro against the MDD-25 spec. Passes:
`executionStatus=SUCCEEDED`, `impactStatus=RELATIONSHIP_BREAK`,
witnesses include `sessions:session_004`, fresh DB instance id, 0 live
DBs after destroy.

## Acceptance (all run personally, real exit codes; logs in FIX_FR1_03_LOGS/)

| Command | Exit | Key numbers |
|---|---|---|
| `npm run typecheck` | 0 | — |
| `npm test` (full, 15 suites incl. test:worker + test:s0) | 0 | **549 tests passed** (545 before + 4 new); per-suite: 20/21/66/11/48/14/42/53/53/32/47/109/6/19/8; S0 A–G all PASS; worker harness allPass true incl. check 10 |
| `npm run test:worker` (inside `npm test`) | 0 | harness allPass true, 10 checks |
| `npm run test:e2e` | 0 | **43 passed** (2.1m) |
| `npm run verify:fixtures` | 0 | **30/30 fixtures**, 15 risk / 15 safe, 892 checks |
| `npm run verify:report-schema` | 0 | 243 checks passed (30 golden reports, JSON schema valid) |
| `npm run build` | 0 | built in 5.32s |

- No regressions: 545 pre-existing tests all still pass; the 4 new tests
  are the only additions.
- MDD-25 golden (`.expected.json`) untouched — the repro runs against the
  MDD-25 schema/seed with its own migration SQL, never against MDD-25's
  own migration; `orphanReferences: 0` in the golden still holds for the
  frozen fixture.
- Regenerated files from the acceptance runs (`evidence/**` screenshots,
  traces, logs; `tests/integration/worker-test.log`) were restored with
  `git checkout` and are not in the commit.

## Files changed (single commit)

- `src/worker/sql-runner.ts` — NOT IN → correlated NOT EXISTS + NULL-semantics comment.
- `tests/unit/fixtures.test.ts` — test-side oracle, same NOT IN → NOT EXISTS change.
- `tests/integration/sql-runner.test.ts` — 4 new regression tests.
- `tests/integration/worker-harness.ts` — check 10 (real-browser repro).
- `FIX_FR1_03_PROGRESS.md` — this file.
- `FIX_FR1_03_LOGS/` — acceptance logs 01–06.

## Open issues

None. No leftover probe files (temporary probe + its vitest config were
deleted before the final test run).
