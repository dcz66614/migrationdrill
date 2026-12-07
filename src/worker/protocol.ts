// P041 MigrationDrill — Worker message protocol (T002).
//
// Frozen contract between the React UI (main thread) and the Dedicated Web
// Worker that runs SQLite WASM. Source of truth: IMPLEMENTATION_PLAN.md
// §6.2 and PROJECT_BOOK.md §11.2 (SPEC 1.0.0). Field names and literal
// values are verbatim from those sections.
//
// One run = one fresh `:memory:` database in one Worker; a run is
// identified by `runId` end to end (request, cancel, result, report).
// Cancelling destroys the Worker and the run is reported INCOMPLETE —
// never as "no damage" (book §7.2, §9.1).

import {
  isExecutionStatus,
  isFinding,
  isFixtureSpec,
  isImpactStatus,
  isMigrationDrillReport,
  MAX_ROWS,
  MAX_SQL_BYTES,
  RUN_TIMEOUT_MS,
  type ExecutionStatus,
  type Finding,
  type FixtureSpec,
  type ImpactStatus,
  type MigrationDrillReport,
} from "../core/types";

/** The frozen resource limits, as literal values (plan §6.2). */
export type RunLimits = {
  maxSqlBytes: 262144;
  maxRows: 2000;
  timeoutMs: 5000;
};

/** The frozen limits object — the only limits value a RUN may carry. */
export const RUN_LIMITS: RunLimits = {
  maxSqlBytes: MAX_SQL_BYTES,
  maxRows: MAX_ROWS,
  timeoutMs: RUN_TIMEOUT_MS,
};

/**
 * RunRequest (plan §6.2, book §11.2 — verbatim, plus the T010-INT
 * `spec` carry). `migrationSql` is the user SQL, executed verbatim: no
 * outer transaction is added and explicit BEGIN/COMMIT/ROLLBACK keep
 * their SQLite meaning.
 *
 * `spec` (T010-INT): the FixtureSpec the run executes against — the
 * frozen §6.2 shape carries only `fixtureId`, which cannot feed the
 * T006 runner (it needs schema/seed SQL, PKs, contracts, invariants).
 * The Worker uses `spec` when present; when absent it looks the
 * fixture up in the manifest by `fixtureId` and fails closed
 * (INCOMPLETE) on an unknown id. The field is optional so the frozen
 * spec-less shape stays valid (contracts.test.ts). When present it
 * must pass the frozen `isFixtureSpec` guard and its `fixtureId`
 * must equal the request's `fixtureId` (checked in `isRunRequest`).
 */
export type RunRequest = {
  type: "RUN";
  runId: string;
  fixtureId: string;
  spec?: FixtureSpec;
  migrationSql: string;
  limits: RunLimits;
};

/** RunCancel (plan §6.2, book §11.2 — verbatim). */
export type RunCancel = { type: "CANCEL"; runId: string };

/**
 * RunResponse (plan §6.2, book §11.2).
 * `impactStatus` is frozen here to the ImpactStatus enum; both spec
 * documents write it as `string`, and T002 narrows it to the six frozen
 * values (book §6.1) — a narrowing, not an extension; no value outside
 * the enum is ever valid. `transactionOpenAfterError` is true only when
 * the migration failed while an explicit transaction was still open, in
 * which case the snapshots describe uncommitted state (book §12.3).
 * `sqliteVersion` is the SQLite engine version string reported by WASM.
 */
export type RunResponse = {
  type: "RESULT";
  runId: string;
  sqliteVersion: string;
  executionStatus: ExecutionStatus;
  impactStatus: ImpactStatus;
  transactionOpenAfterError: boolean;
  findings: Finding[];
  report: MigrationDrillReport;
};

/** Every message the UI may send to the Worker. */
export type WorkerRequest = RunRequest | RunCancel;

/** Every message the Worker may send back to the UI. */
export type WorkerResponse = RunResponse;

// ---------------------------------------------------------------------------
// Runtime guards — the Worker boundary is untyped (postMessage), so the UI
// must reject malformed messages instead of trusting them.
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isRunRequest(value: unknown): value is RunRequest {
  if (!isRecord(value)) return false;
  if (value.type !== "RUN") return false;
  if (typeof value.runId !== "string" || value.runId.length === 0) return false;
  if (typeof value.fixtureId !== "string" || value.fixtureId.length === 0) {
    return false;
  }
  if (typeof value.migrationSql !== "string") return false;
  if (value.spec !== undefined) {
    if (!isFixtureSpec(value.spec)) return false;
    if (value.spec.fixtureId !== value.fixtureId) return false;
  }
  if (!isRecord(value.limits)) return false;
  return (
    value.limits.maxSqlBytes === 262144 &&
    value.limits.maxRows === 2000 &&
    value.limits.timeoutMs === 5000
  );
}

export function isRunCancel(value: unknown): value is RunCancel {
  if (!isRecord(value)) return false;
  return (
    value.type === "CANCEL" &&
    typeof value.runId === "string" &&
    value.runId.length > 0
  );
}

export function isRunResponse(value: unknown): value is RunResponse {
  if (!isRecord(value)) return false;
  return (
    value.type === "RESULT" &&
    typeof value.runId === "string" &&
    typeof value.sqliteVersion === "string" &&
    isExecutionStatus(value.executionStatus) &&
    isImpactStatus(value.impactStatus) &&
    typeof value.transactionOpenAfterError === "boolean" &&
    Array.isArray(value.findings) &&
    value.findings.every(isFinding) &&
    isMigrationDrillReport(value.report)
  );
}
