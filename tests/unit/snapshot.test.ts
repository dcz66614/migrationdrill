// P041-T007 — snapshot normalisation tests (vitest, node, no WASM).
//
// Covers src/core/snapshot.ts only: probe-table defensive filtering,
// canonical PK identity (single + composite, type-tagged values),
// TEMP-table separation, truncated / failed captures failing closed,
// and the committed-after selector used for explicit-transaction
// failures (MDD-26).

import { describe, expect, it } from "vitest";
import type { FixtureSpec } from "../../src/core/types";
import {
  canonicalPrimaryKey,
  canonicalValue,
  committedAfterCapture,
  normalizeSnapshot,
  pkRecord,
  PROBE_TABLE_NAME,
} from "../../src/core/snapshot";
import type {
  RunnerResult,
  StateCapture,
  TableCapture,
} from "../../src/worker/sql-runner";

const SPEC: FixtureSpec = {
  fixtureId: "TEST-01",
  title: "test",
  family: "cascade",
  schemaSql: "",
  seedSql: "",
  migrationSql: "",
  primaryKeys: {
    users: ["id"],
    members: ["org_id", "user_id"],
  },
  relationshipContracts: [],
  invariants: [],
  expectedExecution: "SUCCEEDED",
  expectedImpact: "NO_KNOWN_DAMAGE",
  expectedWitnessIds: [],
};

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

function capture(
  partial: Partial<StateCapture> = {},
): StateCapture {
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

describe("canonicalValue / canonicalPrimaryKey", () => {
  it("tags values by type: TEXT '10' is not INTEGER 10", () => {
    expect(canonicalValue("10")).not.toBe(canonicalValue(10));
    expect(canonicalValue(null)).not.toBe(canonicalValue("null"));
    expect(canonicalValue(undefined)).not.toBe(canonicalValue(null));
  });

  it("composite PK is an ordered tuple: column order matters", () => {
    const row = { org_id: "org_001", user_id: "user_001" };
    const a = canonicalPrimaryKey(["org_id", "user_id"], row);
    const b = canonicalPrimaryKey(["user_id", "org_id"], row);
    expect(a).not.toBe(b);
    expect(a).toBe(canonicalPrimaryKey(["org_id", "user_id"], { ...row }));
  });

  it("pkRecord carries the raw PK values in declared order", () => {
    expect(
      pkRecord(["org_id", "user_id"], { org_id: "o1", user_id: "u1", role: "member" }),
    ).toEqual({ org_id: "o1", user_id: "u1" });
  });
});

describe("normalizeSnapshot", () => {
  it("groups rows by (table, canonical PK), including composite keys", () => {
    const snap = normalizeSnapshot(
      capture({
        tables: [
          tableCapture({
            name: "members",
            rowCount: 2,
            columns: ["org_id", "user_id", "role"],
            rows: [
              { org_id: "org_001", user_id: "user_001", role: "admin" },
              { org_id: "org_001", user_id: "user_002", role: "member" },
            ],
          }),
        ],
        rowCounts: { members: 2 },
      }),
      SPEC,
    );
    expect(snap.complete).toBe(true);
    const members = snap.tables.get("members");
    expect(members?.rowsByPk.size).toBe(2);
    expect(members?.pkColumns).toEqual(["org_id", "user_id"]);
    expect(snap.rowCounts).toEqual({ members: 2 });
  });

  it("defensively filters the probe table even if a capture leaked it", () => {
    const snap = normalizeSnapshot(
      capture({
        tables: [
          tableCapture({
            name: PROBE_TABLE_NAME,
            rowCount: 1,
            columns: ["marker"],
            rows: [{ marker: "fresh-1" }],
          }),
          tableCapture({
            name: "users",
            rowCount: 1,
            columns: ["id"],
            rows: [{ id: "user_001" }],
          }),
        ],
        rowCounts: { [PROBE_TABLE_NAME]: 1, users: 1 },
      }),
      SPEC,
    );
    expect(snap.tables.has(PROBE_TABLE_NAME)).toBe(false);
    expect(snap.rowCounts).toEqual({ users: 1 });
    expect(snap.complete).toBe(true);
  });

  it("keeps TEMP tables apart from main tables (MDD-28)", () => {
    const snap = normalizeSnapshot(
      capture({
        tables: [
          tableCapture({ name: "users", rowCount: 1, columns: ["id"], rows: [{ id: "user_001" }] }),
        ],
        tempTables: [
          tableCapture({
            name: "staging_users",
            rowCount: 2,
            columns: ["id"],
            rows: [{ id: "user_001" }, { id: "user_002" }],
          }),
        ],
        rowCounts: { users: 1 },
      }),
      SPEC,
    );
    expect(snap.tables.has("staging_users")).toBe(false);
    expect(snap.tempTables.get("staging_users")?.rowCount).toBe(2);
    expect(snap.rowCounts).toEqual({ users: 1 });
  });

  it("fails closed on a truncated table: complete=false with a limitation", () => {
    const snap = normalizeSnapshot(
      capture({
        tables: [
          tableCapture({ name: "users", rowCount: 5000, rowsTruncated: true }),
        ],
      }),
      SPEC,
    );
    expect(snap.complete).toBe(false);
    expect(snap.rowsTruncated).toBe(true);
    expect(snap.limitations.join(" ")).toMatch(/row cap/);
  });

  it("fails closed on a null capture", () => {
    const snap = normalizeSnapshot(null, SPEC);
    expect(snap.complete).toBe(false);
    expect(snap.tables.size).toBe(0);
    expect(snap.limitations.join(" ")).toMatch(/unprovable/);
  });

  it("carries FK violations and contract checks through untouched", () => {
    const snap = normalizeSnapshot(
      capture({
        foreignKeyViolations: [{ table: "members", rowid: 1, fkid: 0 }],
        contractChecks: [
          {
            contractIndex: 0,
            childTable: "members",
            childColumns: ["user_id"],
            parentTable: "users",
            parentColumns: ["id"],
            childExists: true,
            parentExists: true,
            orphanCount: 2,
            sampleOrphans: [],
          },
        ],
      }),
      SPEC,
    );
    expect(snap.foreignKeyViolations).toHaveLength(1);
    expect(snap.contractChecks[0].orphanCount).toBe(2);
  });
});

describe("committedAfterCapture", () => {
  function fakeResult(after: StateCapture | null, afterRollback: StateCapture | null): RunnerResult {
    return {
      runId: "run-1",
      fixtureId: "TEST-01",
      executionStatus: "FAILED",
      sqliteError: null,
      failedStatementIndex: null,
      failedStatement: null,
      statementLog: [],
      transactionOpenAfterError: true,
      transactionStateAfterError: null,
      transactionOpenAfterRun: false,
      before: null,
      after,
      afterRollback,
      incompleteReason: null,
      rejected: false,
      rejections: [],
      cancelled: false,
      timedOut: false,
      probeTablePresentDuringRun: true,
      progressHandlerCalls: 0,
      dbInstanceId: null,
      dbDestroyed: true,
      rolledBack: afterRollback !== null,
      durationMs: 1,
    };
  }

  it("prefers afterRollback (committed state) when the runner rolled back", () => {
    const after = capture({ uncommittedPreview: true });
    const afterRollback = capture({ uncommittedPreview: false });
    expect(committedAfterCapture(fakeResult(after, afterRollback))).toBe(afterRollback);
  });

  it("falls back to after when no rollback happened", () => {
    const after = capture({ uncommittedPreview: false });
    expect(committedAfterCapture(fakeResult(after, null))).toBe(after);
  });
});
