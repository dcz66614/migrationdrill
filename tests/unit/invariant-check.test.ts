// P041-T008 — fixture invariant oracle tests (vitest, node).
//
// Two layers:
//   1. Unit tests over synthetic runner results: UNIQUE / NOT_NULL /
//      CHECK regressions, NULL handling (UNIQUE ignores NULL keys,
//      CHECK passes on NULL), pre-existing violations (MDD-20 axis:
//      not a regression, no finding), violations removed by the
//      migration (MDD-19/21/22 axis: pass), skipped invariants
//      (table / column dropped), unsupported CHECK -> unprovable,
//      incomplete captures, determinism, and the CHECK evaluator
//      itself.
//   2. Golden对照: all 30 formal fixtures through the REAL T006
//      runner (runMigration, real SQLite WASM) with the T008
//      invariant oracle applied to the committed after capture.
//      The expected per-invariant status map below is hand-computed
//      from SQLite semantics and independently verified with the
//      system Python sqlite3 (same schema/seed/migration, same
//      before/after violation sets). 46 invariant cases in total;
//      the hit rate must be 46/46 = 100%.

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { FixtureSpec } from "../../src/core/types";
import { FORMAL_FIXTURES } from "../../src/fixtures/manifest";
import {
  checkInvariants,
  evaluateCheckExpression,
  type InvariantStatus,
} from "../../src/core/invariant-check";
import { assembleReportForSql } from "../../src/core/report";
import { initSqlite, sqliteVersionOf } from "../../src/worker/sqlite-bootstrap";
import {
  runMigration,
  type RunnerResult,
  type StateCapture,
  type TableCapture,
} from "../../src/worker/sql-runner";

const wasmFsPath = createRequire(import.meta.url).resolve(
  "@sqlite.org/sqlite-wasm/sqlite3.wasm",
);

function initForTest() {
  return initSqlite({ locateFile: () => wasmFsPath });
}

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const FAMILY_DIR: Record<string, string> = {
  cascade: "family-cascade",
  many_to_many: "family-many-to-many",
  rebuild: "family-rebuild",
  constraints: "family-constraints",
  transactions: "family-transactions",
};

type ExpectedOracle = {
  fixtureId: string;
  family: string;
  risk: "risk" | "safe";
  expectedExecution: "SUCCEEDED" | "FAILED";
  expectedImpact: string;
  notes: string;
};

function loadExpected(spec: FixtureSpec): ExpectedOracle {
  const slug = spec.fixtureId.toLowerCase();
  const path = join(
    TEST_DIR, "..", "..", "src", "fixtures",
    FAMILY_DIR[spec.family], `${slug}.expected.json`,
  );
  return JSON.parse(readFileSync(path, "utf8")) as ExpectedOracle;
}

// --- Synthetic builders -----------------------------------------------------

function specWithInvariants(
  invariants: FixtureSpec["invariants"],
): FixtureSpec {
  return {
    fixtureId: "TEST-INV-01",
    title: "test",
    family: "constraints",
    schemaSql: "",
    seedSql: "",
    migrationSql: "",
    primaryKeys: { users: ["id"], members: ["org_id", "user_id"] },
    relationshipContracts: [],
    invariants,
    expectedExecution: "SUCCEEDED",
    expectedImpact: "NO_KNOWN_DAMAGE",
    expectedWitnessIds: [],
  };
}

function tableCapture(
  partial: Partial<TableCapture> & { name: string },
): TableCapture {
  return {
    rowCount: 0,
    columns: [],
    createSql: null,
    rows: [],
    rowsTruncated: false,
    ...partial,
  };
}

function capture(partial: Partial<StateCapture> = {}): StateCapture {
  return {
    captured: true,
    captureError: null,
    uncommittedPreview: false,
    tables: [],
    tempTables: [],
    rowCounts: {},
    foreignKeyViolations: [],
    contractChecks: [],
    foreignKeysEnabled: true,
    ...partial,
  };
}

function fakeResult(partial: Partial<RunnerResult> = {}): RunnerResult {
  return {
    runId: "run-test",
    fixtureId: "TEST-INV-01",
    executionStatus: "SUCCEEDED",
    sqliteError: null,
    failedStatementIndex: null,
    failedStatement: null,
    statementLog: [],
    transactionOpenAfterError: false,
    transactionStateAfterError: null,
    transactionOpenAfterRun: false,
    before: null,
    after: null,
    afterRollback: null,
    incompleteReason: null,
    rejected: false,
    rejections: [],
    cancelled: false,
    timedOut: false,
    probeTablePresentDuringRun: true,
    progressHandlerCalls: 0,
    dbInstanceId: 1,
    dbDestroyed: true,
    rolledBack: false,
    durationMs: 1,
    ...partial,
  };
}

// --- CHECK evaluator unit tests ----------------------------------------------

describe("evaluateCheckExpression", () => {
  it("age >= 0: true / false / NULL passes", () => {
    expect(evaluateCheckExpression("age >= 0", { age: 5 })).toEqual({
      ok: true,
      value: true,
    });
    expect(evaluateCheckExpression("age >= 0", { age: -5 })).toEqual({
      ok: true,
      value: false,
    });
    // SQLite CHECK passes when the expression is NULL (unknown).
    expect(evaluateCheckExpression("age >= 0", { age: null })).toEqual({
      ok: true,
      value: null,
    });
  });

  it("supports AND / OR / NOT / IS NULL / IN / arithmetic", () => {
    expect(
      evaluateCheckExpression("age >= 0 AND age < 150", { age: 30 }),
    ).toEqual({ ok: true, value: true });
    expect(
      evaluateCheckExpression("age >= 0 AND age < 150", { age: 200 }),
    ).toEqual({ ok: true, value: false });
    expect(evaluateCheckExpression("NOT (age < 0)", { age: 3 })).toEqual({
      ok: true,
      value: true,
    });
    expect(evaluateCheckExpression("name IS NOT NULL", { name: null })).toEqual({
      ok: true,
      value: false,
    });
    expect(evaluateCheckExpression("role IN ('admin', 'member')", { role: "guest" })).toEqual({
      ok: true,
      value: false,
    });
    expect(evaluateCheckExpression("a + b > 10", { a: 6, b: 5 })).toEqual({
      ok: true,
      value: true,
    });
  });

  it("unsupported constructs fail closed instead of guessing", () => {
    expect(evaluateCheckExpression("age LIKE '1%'", { age: 10 }).ok).toBe(false);
    expect(evaluateCheckExpression("length(name) > 0", { name: "x" }).ok).toBe(false);
    expect(evaluateCheckExpression("missing_col > 0", { age: 1 }).ok).toBe(false);
    expect(evaluateCheckExpression("age >= ", { age: 1 }).ok).toBe(false);
  });
});

// --- Invariant oracle unit tests ----------------------------------------------

describe("checkInvariants (synthetic runner results)", () => {
  const UNIQUE_SPEC = specWithInvariants([
    {
      invariantId: "INV-01",
      kind: "UNIQUE",
      table: "users",
      columns: ["email"],
      description: "users.email is unique.",
    },
  ]);

  it("UNIQUE regression: new duplicate pair -> UNIQUE_VIOLATION with a two-row witness", () => {
    const before = capture({
      tables: [
        tableCapture({
          name: "users",
          columns: ["id", "email"],
          rowCount: 2,
          rows: [
            { id: "user_001", email: "a@example.invalid" },
            { id: "user_002", email: "b@example.invalid" },
          ],
        }),
      ],
    });
    const after = capture({
      tables: [
        tableCapture({
          name: "users",
          columns: ["id", "email"],
          rowCount: 3,
          rows: [
            { id: "user_001", email: "a@example.invalid" },
            { id: "user_002", email: "b@example.invalid" },
            { id: "user_003", email: "a@example.invalid" },
          ],
        }),
      ],
    });
    const result = checkInvariants(fakeResult({ before, after }), UNIQUE_SPEC);
    expect(result.complete).toBe(true);
    expect(result.regressions).toBe(1);
    const finding = result.findings[0];
    expect(finding.kind).toBe("UNIQUE_VIOLATION");
    expect(finding.findingId).toBe("UNIQUE_VIOLATION:INV-01");
    expect(finding.witness).toHaveLength(2);
    expect(finding.witness.map((w) => w.pk)).toEqual([
      { id: "user_001" },
      { id: "user_003" },
    ]);
    expect(result.details[0].status).toBe("regression");
    expect(result.details[0].newViolations).toBe(2);
  });

  it("UNIQUE ignores NULL keys: two NULL emails are not a duplicate (SQLite semantics)", () => {
    const before = capture({
      tables: [
        tableCapture({
          name: "users",
          columns: ["id", "email"],
          rowCount: 1,
          rows: [{ id: "user_001", email: "a@example.invalid" }],
        }),
      ],
    });
    const after = capture({
      tables: [
        tableCapture({
          name: "users",
          columns: ["id", "email"],
          rowCount: 3,
          rows: [
            { id: "user_001", email: "a@example.invalid" },
            { id: "user_002", email: null },
            { id: "user_003", email: null },
          ],
        }),
      ],
    });
    const result = checkInvariants(fakeResult({ before, after }), UNIQUE_SPEC);
    expect(result.findings).toEqual([]);
    expect(result.details[0].status).toBe("pass");
  });

  it("pre-existing duplicate is NOT a regression: no finding, status pre-existing (MDD-20 axis)", () => {
    const dup = capture({
      tables: [
        tableCapture({
          name: "users",
          columns: ["id", "email"],
          rowCount: 2,
          rows: [
            { id: "user_001", email: "dup@example.invalid" },
            { id: "user_002", email: "dup@example.invalid" },
          ],
        }),
      ],
    });
    const result = checkInvariants(
      fakeResult({ before: dup, after: dup }),
      UNIQUE_SPEC,
    );
    expect(result.findings).toEqual([]);
    expect(result.regressions).toBe(0);
    expect(result.details[0].status).toBe("pre-existing");
    expect(result.details[0].violationsAfter).toBe(2);
    expect(result.details[0].newViolations).toBe(0);
    expect(result.preExistingViolations).toBe(2);
  });

  it("FIX-R2 (T013 P2-2): a new row joining a pre-existing duplicate group IS a regression", () => {
    // Before: user_001 + user_002 already share an email. After: the
    // migration inserts user_003 with the same email. The duplicate
    // KEY is unchanged, so a group-key comparison would miss it —
    // the regression is in the new ROW, not the key.
    const before = capture({
      tables: [
        tableCapture({
          name: "users",
          columns: ["id", "email"],
          rowCount: 2,
          rows: [
            { id: "user_001", email: "dup@example.invalid" },
            { id: "user_002", email: "dup@example.invalid" },
          ],
        }),
      ],
    });
    const after = capture({
      tables: [
        tableCapture({
          name: "users",
          columns: ["id", "email"],
          rowCount: 3,
          rows: [
            { id: "user_001", email: "dup@example.invalid" },
            { id: "user_002", email: "dup@example.invalid" },
            { id: "user_003", email: "dup@example.invalid" },
          ],
        }),
      ],
    });
    const result = checkInvariants(fakeResult({ before, after }), UNIQUE_SPEC);
    expect(result.complete).toBe(true);
    expect(result.regressions).toBe(1);
    const finding = result.findings[0];
    expect(finding.kind).toBe("UNIQUE_VIOLATION");
    expect(finding.findingId).toBe("UNIQUE_VIOLATION:INV-01");
    // Two-row witness, and it must include the newly violating row.
    expect(finding.witness).toHaveLength(2);
    expect(finding.witness.map((w) => w.pk)).toContainEqual({
      id: "user_003",
    });
    expect(result.details[0].status).toBe("regression");
    expect(result.details[0].violationsBefore).toBe(2);
    expect(result.details[0].violationsAfter).toBe(3);
    expect(result.details[0].newViolations).toBe(1);
    expect(result.preExistingViolations).toBe(2);
  });

  it("violation removed by the migration is a pass, not a finding (MDD-19/21/22 axis)", () => {
    const spec = specWithInvariants([
      {
        invariantId: "INV-01",
        kind: "NOT_NULL",
        table: "users",
        columns: ["email"],
        description: "users.email is never null.",
      },
    ]);
    const before = capture({
      tables: [
        tableCapture({
          name: "users",
          columns: ["id", "email"],
          rowCount: 2,
          rows: [
            { id: "user_001", email: null },
            { id: "user_002", email: "b@example.invalid" },
          ],
        }),
      ],
    });
    const after = capture({
      tables: [
        tableCapture({
          name: "users",
          columns: ["id", "email"],
          rowCount: 1,
          rows: [{ id: "user_002", email: "b@example.invalid" }],
        }),
      ],
    });
    const result = checkInvariants(fakeResult({ before, after }), spec);
    expect(result.findings).toEqual([]);
    expect(result.details[0].status).toBe("pass");
    expect(result.details[0].violationsBefore).toBe(1);
    expect(result.details[0].violationsAfter).toBe(0);
  });

  it("NOT_NULL regression: new NULL row -> INVARIANT_FAILED with a one-row witness", () => {
    const spec = specWithInvariants([
      {
        invariantId: "INV-01",
        kind: "NOT_NULL",
        table: "users",
        columns: ["email"],
        description: "users.email is never null.",
      },
    ]);
    const before = capture({
      tables: [
        tableCapture({
          name: "users",
          columns: ["id", "email"],
          rowCount: 1,
          rows: [{ id: "user_001", email: "a@example.invalid" }],
        }),
      ],
    });
    const after = capture({
      tables: [
        tableCapture({
          name: "users",
          columns: ["id", "email"],
          rowCount: 2,
          rows: [
            { id: "user_001", email: "a@example.invalid" },
            { id: "user_002", email: null },
          ],
        }),
      ],
    });
    const result = checkInvariants(fakeResult({ before, after }), spec);
    expect(result.regressions).toBe(1);
    expect(result.findings[0].kind).toBe("INVARIANT_FAILED");
    expect(result.findings[0].witness).toHaveLength(1);
    expect(result.findings[0].witness[0].pk).toEqual({ id: "user_002" });
  });

  it("CHECK regression: new negative age -> INVARIANT_FAILED", () => {
    const spec = specWithInvariants([
      {
        invariantId: "INV-01",
        kind: "CHECK",
        table: "users",
        columns: ["age"],
        description: "users.age is >= 0.",
        checkSql: "age >= 0",
      },
    ]);
    const before = capture({
      tables: [
        tableCapture({
          name: "users",
          columns: ["id", "age"],
          rowCount: 1,
          rows: [{ id: "user_001", age: 30 }],
        }),
      ],
    });
    const after = capture({
      tables: [
        tableCapture({
          name: "users",
          columns: ["id", "age"],
          rowCount: 2,
          rows: [
            { id: "user_001", age: 30 },
            { id: "user_002", age: -5 },
          ],
        }),
      ],
    });
    const result = checkInvariants(fakeResult({ before, after }), spec);
    expect(result.regressions).toBe(1);
    expect(result.findings[0].kind).toBe("INVARIANT_FAILED");
    expect(result.findings[0].witness[0].pk).toEqual({ id: "user_002" });
  });

  it("table dropped after the migration: invariant skipped, not a violation, not unprovable", () => {
    const before = capture({
      tables: [
        tableCapture({
          name: "users",
          columns: ["id", "email"],
          rowCount: 1,
          rows: [{ id: "user_001", email: "a@example.invalid" }],
        }),
      ],
    });
    const after = capture({ tables: [] });
    const result = checkInvariants(fakeResult({ before, after }), UNIQUE_SPEC);
    expect(result.findings).toEqual([]);
    expect(result.complete).toBe(true);
    expect(result.details[0].status).toBe("skipped");
    expect(result.skippedCount).toBe(1);
  });

  it("invariant column dropped: skipped", () => {
    const before = capture({
      tables: [
        tableCapture({
          name: "users",
          columns: ["id", "email"],
          rowCount: 1,
          rows: [{ id: "user_001", email: "a@example.invalid" }],
        }),
      ],
    });
    const after = capture({
      tables: [
        tableCapture({
          name: "users",
          columns: ["id"],
          rowCount: 1,
          rows: [{ id: "user_001" }],
        }),
      ],
    });
    const result = checkInvariants(fakeResult({ before, after }), UNIQUE_SPEC);
    expect(result.findings).toEqual([]);
    expect(result.details[0].status).toBe("skipped");
  });

  it("unsupported CHECK expression: unprovable, complete false, no finding", () => {
    const spec = specWithInvariants([
      {
        invariantId: "INV-01",
        kind: "CHECK",
        table: "users",
        columns: ["age"],
        description: "users.age is >= 0.",
        checkSql: "length(name) > 0",
      },
    ]);
    const tables = [
      tableCapture({
        name: "users",
        columns: ["id", "age", "name"],
        rowCount: 1,
        rows: [{ id: "user_001", age: 30, name: "A" }],
      }),
    ];
    const result = checkInvariants(
      fakeResult({ before: capture({ tables }), after: capture({ tables }) }),
      spec,
    );
    expect(result.findings).toEqual([]);
    expect(result.complete).toBe(false);
    expect(result.details[0].status).toBe("unprovable");
    expect(result.limitations.join(" ")).toMatch(/unprovable/);
  });

  it("incomplete before capture: every invariant unprovable, no findings", () => {
    const after = capture({
      tables: [
        tableCapture({
          name: "users",
          columns: ["id", "email"],
          rowCount: 2,
          rows: [
            { id: "user_001", email: "dup@example.invalid" },
            { id: "user_002", email: "dup@example.invalid" },
          ],
        }),
      ],
    });
    const result = checkInvariants(
      fakeResult({
        before: capture({ captured: false, captureError: "boom", tables: [] }),
        after,
      }),
      UNIQUE_SPEC,
    );
    expect(result.findings).toEqual([]);
    expect(result.complete).toBe(false);
    expect(result.details[0].status).toBe("unprovable");
  });

  it("incomplete after capture: no findings, complete false", () => {
    const before = capture({
      tables: [
        tableCapture({
          name: "users",
          columns: ["id", "email"],
          rowCount: 1,
          rows: [{ id: "user_001", email: "a@example.invalid" }],
        }),
      ],
    });
    const result = checkInvariants(
      fakeResult({
        before,
        after: capture({ captured: false, captureError: "boom", tables: [] }),
      }),
      UNIQUE_SPEC,
    );
    expect(result.findings).toEqual([]);
    expect(result.complete).toBe(false);
  });

  it("judges the committed afterRollback capture, not the uncommitted preview (MDD-26 shape)", () => {
    const before = capture({
      tables: [
        tableCapture({
          name: "users",
          columns: ["id", "email"],
          rowCount: 1,
          rows: [{ id: "user_001", email: "a@example.invalid" }],
        }),
      ],
    });
    // Preview (inside the failed explicit transaction): a duplicate
    // was inserted but never committed.
    const preview = capture({
      uncommittedPreview: true,
      tables: [
        tableCapture({
          name: "users",
          columns: ["id", "email"],
          rowCount: 2,
          rows: [
            { id: "user_001", email: "a@example.invalid" },
            { id: "user_002", email: "a@example.invalid" },
          ],
        }),
      ],
    });
    // Committed state after the runner's rollback: duplicate gone.
    const committed = capture({
      tables: [
        tableCapture({
          name: "users",
          columns: ["id", "email"],
          rowCount: 1,
          rows: [{ id: "user_001", email: "a@example.invalid" }],
        }),
      ],
    });
    const result = checkInvariants(
      fakeResult({ before, after: preview, afterRollback: committed }),
      UNIQUE_SPEC,
    );
    expect(result.findings).toEqual([]);
    expect(result.details[0].status).toBe("pass");
    expect(result.complete).toBe(true);
  });

  it("deterministic: same input, byte-identical output", () => {
    const before = capture({
      tables: [
        tableCapture({
          name: "users",
          columns: ["id", "email"],
          rowCount: 1,
          rows: [{ id: "user_001", email: "a@example.invalid" }],
        }),
      ],
    });
    const after = capture({
      tables: [
        tableCapture({
          name: "users",
          columns: ["id", "email"],
          rowCount: 2,
          rows: [
            { id: "user_001", email: "a@example.invalid" },
            { id: "user_002", email: "a@example.invalid" },
          ],
        }),
      ],
    });
    const first = checkInvariants(fakeResult({ before, after }), UNIQUE_SPEC);
    const second = checkInvariants(fakeResult({ before, after }), UNIQUE_SPEC);
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
  });
});

// --- Golden对照: 30 fixtures, real runner + T008 oracle vs oracle --------

// Hand-computed expected status per invariant (non-"pass" cases only;
// every other invariant of every fixture is expected "pass").
// Verified independently with system Python sqlite3 over the same
// schema/seed/migration: before/after violation sets compared.
const EXPECTED_NON_PASS: Record<string, Record<string, InvariantStatus>> = {
  "MDD-01": { "INV-01": "skipped" },
  "MDD-02": { "INV-01": "skipped" },
  // FIX-FR1-04 (P2-R1-05): MDD-05 / MDD-29 INV-02 used to point at a
  // sessions table these fixtures never create, so it was "skipped"
  // and the old entries here recorded that bug. The target is now
  // accounts.user_id (the only child FK column in these fixtures),
  // the invariant genuinely executes, and it passes: every seeded
  // accounts.user_id is non-null before and after (MDD-05's migration
  // fails and changes nothing; MDD-29 inserts account_003 with a
  // non-null user_id). The .expected.json oracles are untouched — they
  // never recorded invariant detail status.
  "MDD-09": { "INV-03": "regression" },
  "MDD-14": { "INV-01": "skipped" },
  "MDD-15": { "INV-01": "skipped" },
  "MDD-20": { "INV-01": "pre-existing" },
};

describe("golden oracle: T008 invariant check over the real runner matches expected.json (30/30)", () => {
  it.each(FORMAL_FIXTURES)(
    "$fixtureId: invariant check matches oracle",
    async (spec) => {
      const expected = loadExpected(spec);
      const sqlite3 = await initForTest();
      const result = runMigration(sqlite3, spec, spec.migrationSql);
      try {
        const inv = checkInvariants(result, spec);
        expect(inv.complete, `${spec.fixtureId} complete`).toBe(true);
        expect(inv.unprovableCount, `${spec.fixtureId} unprovable`).toBe(0);
        // Safe对照: zero invariant findings.
        if (expected.risk === "safe") {
          expect(inv.findings, `${spec.fixtureId} safe fixture findings`).toEqual([]);
        }
        for (const detail of inv.details) {
          const want =
            EXPECTED_NON_PASS[spec.fixtureId]?.[detail.invariantId] ?? "pass";
          expect(
            detail.status,
            `${spec.fixtureId} ${detail.invariantId} (${detail.kind} ${detail.table}.${detail.columns.join(",")})`,
          ).toBe(want);
        }
        // Determinism over the real runner output.
        expect(JSON.stringify(checkInvariants(result, spec))).toBe(
          JSON.stringify(inv),
        );
      } finally {
        expect(result.dbDestroyed, `${spec.fixtureId} db destroyed`).toBe(true);
      }
    },
    30000,
  );

  it("fixed-constraint hit rate is 100%: 46/46 invariant cases match the hand-computed oracle", async () => {
    const sqlite3 = await initForTest();
    let total = 0;
    let hits = 0;
    let totalFindings = 0;
    for (const spec of FORMAL_FIXTURES) {
      const result = runMigration(sqlite3, spec, spec.migrationSql);
      const inv = checkInvariants(result, spec);
      totalFindings += inv.findings.length;
      for (const detail of inv.details) {
        total += 1;
        const want =
          EXPECTED_NON_PASS[spec.fixtureId]?.[detail.invariantId] ?? "pass";
        if (detail.status === want) hits += 1;
      }
    }
    expect(total).toBe(46);
    expect(hits).toBe(46);
    expect(hits / total).toBe(1);
    // Exactly one genuine regression in the whole golden set (MDD-09).
    expect(totalFindings).toBe(1);
  });

  it("MDD-09: the one regression — UNIQUE_VIOLATION on members (org_id, user_id), two-row witness", async () => {
    const sqlite3 = await initForTest();
    const spec = FORMAL_FIXTURES.find((s) => s.fixtureId === "MDD-09");
    expect(spec).toBeDefined();
    const result = runMigration(sqlite3, spec as FixtureSpec, (spec as FixtureSpec).migrationSql);
    const inv = checkInvariants(result, spec as FixtureSpec);
    expect(inv.regressions).toBe(1);
    const finding = inv.findings[0];
    expect(finding.kind).toBe("UNIQUE_VIOLATION");
    expect(finding.findingId).toBe("UNIQUE_VIOLATION:INV-03");
    expect(finding.witness).toHaveLength(2);
    expect(finding.witness.map((w) => w.pk)).toEqual([
      { org_id: "org_001", user_id: "user_001" },
      { org_id: "org_001", user_id: "user_001" },
    ]);
    expect(finding.witness.map((w) => w.after?.role)).toEqual([
      "admin",
      "member",
    ]);
    const detail = inv.details.find((d) => d.invariantId === "INV-03");
    expect(detail?.status).toBe("regression");
    expect(detail?.newViolations).toBe(2);
    expect(detail?.violationsBefore).toBe(0);
  });

  it("MDD-20: pre-existing duplicate is recorded, not reported as a regression", async () => {
    const sqlite3 = await initForTest();
    const spec = FORMAL_FIXTURES.find((s) => s.fixtureId === "MDD-20");
    expect(spec).toBeDefined();
    const result = runMigration(sqlite3, spec as FixtureSpec, (spec as FixtureSpec).migrationSql);
    expect(result.executionStatus).toBe("FAILED");
    const inv = checkInvariants(result, spec as FixtureSpec);
    expect(inv.findings).toEqual([]);
    const detail = inv.details.find((d) => d.invariantId === "INV-01");
    expect(detail?.status).toBe("pre-existing");
    expect(detail?.violationsBefore).toBe(2);
    expect(detail?.violationsAfter).toBe(2);
    expect(detail?.newViolations).toBe(0);
  });

  it("FIX-R2 (T013 P2-2): real runner — a third duplicate row joins the pre-existing group -> CONSTRAINT_REGRESSION", async () => {
    const sqlite3 = await initForTest();
    const sqliteVersion = sqliteVersionOf(sqlite3).libVersion;
    // MDD-20's seed already holds two contacts with the same email;
    // the migration inserts a third instead of creating the index.
    const spec = FORMAL_FIXTURES.find((s) => s.fixtureId === "MDD-20");
    expect(spec).toBeDefined();
    const migrationSql =
      "INSERT INTO contacts (id, email) VALUES ('contact_004', 'dup@example.invalid');";
    const result = runMigration(sqlite3, spec as FixtureSpec, migrationSql, {
      runId: "p2-2-real",
    });
    expect(result.executionStatus).toBe("SUCCEEDED");
    const inv = checkInvariants(result, spec as FixtureSpec);
    expect(inv.regressions).toBe(1);
    expect(inv.findings).toHaveLength(1);
    expect(inv.findings[0].kind).toBe("UNIQUE_VIOLATION");
    expect(inv.findings[0].findingId).toBe("UNIQUE_VIOLATION:INV-01");
    expect(inv.findings[0].witness).toHaveLength(2);
    expect(inv.findings[0].witness.map((w) => w.pk)).toContainEqual({
      id: "contact_004",
    });
    const detail = inv.details.find((d) => d.invariantId === "INV-01");
    expect(detail?.status).toBe("regression");
    expect(detail?.violationsBefore).toBe(2);
    expect(detail?.violationsAfter).toBe(3);
    expect(detail?.newViolations).toBe(1);
    const report = await assembleReportForSql({
      result,
      spec: spec as FixtureSpec,
      migrationSql,
      sqliteVersion,
      runId: "p2-2-real",
    });
    expect(report.impactStatus).toBe("CONSTRAINT_REGRESSION");
    expect(report.findings.map((f) => f.kind)).toContain("UNIQUE_VIOLATION");
    expect(result.dbDestroyed).toBe(true);
  });

  it("FIX-R2 (T013 P2-2): MDD-20 still reports NO_KNOWN_DAMAGE at report level", async () => {
    const sqlite3 = await initForTest();
    const sqliteVersion = sqliteVersionOf(sqlite3).libVersion;
    const spec = FORMAL_FIXTURES.find((s) => s.fixtureId === "MDD-20");
    expect(spec).toBeDefined();
    const result = runMigration(
      sqlite3,
      spec as FixtureSpec,
      (spec as FixtureSpec).migrationSql,
      { runId: "p2-2-mdd20" },
    );
    expect(result.executionStatus).toBe("FAILED");
    const report = await assembleReportForSql({
      result,
      spec: spec as FixtureSpec,
      migrationSql: (spec as FixtureSpec).migrationSql,
      sqliteVersion,
      runId: "p2-2-mdd20",
    });
    expect(report.impactStatus).toBe("NO_KNOWN_DAMAGE");
    expect(report.findings.map((f) => f.kind)).not.toContain(
      "UNIQUE_VIOLATION",
    );
    expect(result.dbDestroyed).toBe(true);
  });

  it("MDD-19 / MDD-21 / MDD-22: violations present before are removed by the migration (pass)", async () => {
    const sqlite3 = await initForTest();
    for (const id of ["MDD-19", "MDD-21", "MDD-22"] as const) {
      const spec = FORMAL_FIXTURES.find((s) => s.fixtureId === id);
      expect(spec).toBeDefined();
      const result = runMigration(sqlite3, spec as FixtureSpec, (spec as FixtureSpec).migrationSql);
      const inv = checkInvariants(result, spec as FixtureSpec);
      expect(inv.findings, `${id} findings`).toEqual([]);
      const detail = inv.details.find((d) => d.invariantId === "INV-01");
      expect(detail?.status, `${id} status`).toBe("pass");
      expect(detail?.violationsBefore, `${id} violationsBefore`).toBe(1);
      expect(detail?.violationsAfter, `${id} violationsAfter`).toBe(0);
    }
  });
});
