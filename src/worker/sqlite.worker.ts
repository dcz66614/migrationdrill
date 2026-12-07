// P041 MigrationDrill — Worker adapter, integrated pipeline (T003 + T010-INT).
//
// Dedicated Web Worker that owns the SQLite WASM instance. One run = one
// fresh `:memory:` database, created by db-factory and destroyed when the
// run ends. The Worker speaks the frozen protocol (protocol.ts): RUN /
// CANCEL in, RESULT out. It never touches localStorage, IndexedDB, the
// network, or the host filesystem.
//
// Scope of this task (T010-INT): wire the T006–T010 pipeline into the
// Worker so one real RUN returns a full `migrationdrill.report/v1`:
// runMigration (T006) → assembleReportForSql (T010, which runs the
// T007 diffs, T008 oracles and T009 witness extraction internally).
// The T003 adapter stub is gone: no "SQL runner pending" limitation
// is ever emitted. The report carries only the SHA-256 of the migration
// SQL, never the SQL text (book §7.2, §11.4).
//
// Cancellation: in the browser the path that actually stops a
// mid-run migration is the main-thread client terminating the
// Worker (worker-client.ts `cancel()` posts CANCEL and then calls
// `worker.terminate()`). The same-thread flag below
// (`run.cancelRequested`, handed to runMigration as its CancelToken)
// cannot fire mid-run: runMigration executes synchronously, so the
// Worker's event loop cannot dispatch an incoming CANCEL message
// until the run returns. The flag only takes effect for a CANCEL
// that arrives before the run starts (during init) or after it
// returns; `handleCancel` still closes the Worker (`self.close()`)
// as a backstop. The Node worker_threads path is different: there
// the token is backed by a SharedArrayBuffer flag
// (sql-runner.ts `createSharedCancelToken`), which another thread
// can set mid-run. No SharedArrayBuffer is used here: this app has
// no COOP/COEP headers, so SAB is unavailable inside the browser.
// A cancelled run is recorded INCOMPLETE by the main-thread caller
// — a cancelled run is never reported as "no damage"
// (PROJECT_BOOK.md §7.2, §9.1). A `timeoutMs` watchdog does the
// same if a run overruns its frozen limit.
//
// Run stats: after each run the Worker posts a `RUN_STATS` message
// (db instance id, destroyed flag, live DBs after destroy) BEFORE the
// RESULT, so the harness can prove fresh-DB-per-run and zero live DBs
// without the frozen RunResponse carrying test-only fields. Like READY
// and INIT_ERROR, RUN_STATS is a worker→main informational message
// outside the frozen WorkerResponse type; the UI ignores it.

import {
  REPORT_SCHEMA_VERSION,
  SYNTHETIC_PREVIEW_DISCLAIMER,
  type FixtureSpec,
  type MigrationDrillReport,
} from "../core/types";
import { assembleReportForSql, sha256Hex } from "../core/report";
import { getFixtureSpec } from "../fixtures/manifest";
import {
  initSqlite,
  libVersionMatches,
  sqliteVersionOf,
} from "./sqlite-bootstrap";
import { assertSqlWithinLimit, getLiveDbCount } from "./db-factory";
import {
  isRunCancel,
  isRunRequest,
  type RunRequest,
  type RunResponse,
  type WorkerRequest,
} from "./protocol";
import { runMigration, type CancelToken } from "./sql-runner";

type ReadyMsg = {
  type: "READY";
  sqliteVersion: string;
  sqliteVersionNumber: number;
  sqliteSourceId: string;
};

/**
 * Per-run resource stats, posted before the RESULT. Lets the harness
 * prove one fresh :memory: DB per RUN (instance ids strictly
 * increasing) and zero live DBs after every destroy, without adding
 * test-only fields to the frozen RunResponse.
 */
type RunStatsMsg = {
  type: "RUN_STATS";
  runId: string;
  dbInstanceId: number | null;
  dbDestroyed: boolean;
  liveDbsAfterDestroy: number;
};

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Fail-closed minimal report for a worker-level failure (oversize SQL,
 * unknown fixture, assembly error): no database was usable for the
 * run, so nothing is claimed about the data — INCOMPLETE /
 * UNPROVABLE, limitations headed by the synthetic-preview disclaimer
 * and a note naming the failure. Never claims NO_KNOWN_DAMAGE.
 */
function failClosedReport(
  req: RunRequest,
  sqliteVersion: string,
  migrationSha256: string,
  startedAt: string,
  durationMs: number,
  sqliteError: string | null,
  failureNote: string,
): MigrationDrillReport {
  return {
    schemaVersion: REPORT_SCHEMA_VERSION,
    runId: req.runId,
    fixtureId: req.fixtureId,
    sqliteVersion,
    migrationSha256,
    startedAt,
    durationMs,
    executionStatus: "INCOMPLETE",
    sqliteError,
    transactionOpenAfterError: false,
    impactStatus: "UNPROVABLE",
    tableDiffs: [],
    rowDiffSummary: {
      rowsDeleted: 0,
      rowsInserted: 0,
      rowsChanged: 0,
      orphanReferences: 0,
    },
    relationshipFindings: [],
    constraintFindings: [],
    findings: [],
    witnesses: [],
    limitations: [SYNTHETIC_PREVIEW_DISCLAIMER, failureNote],
  };
}

type ActiveRun = {
  runId: string;
  watchdog: ReturnType<typeof setTimeout> | null;
  /** Set by the CANCEL handler; polled by the runner's progress handler. */
  cancelRequested: boolean;
};

let sqliteVersion = "";
let cancelledRunId: string | null = null;
let activeRun: ActiveRun | null = null;

function clearWatchdog(run: ActiveRun): void {
  if (run.watchdog !== null) {
    clearTimeout(run.watchdog);
    run.watchdog = null;
  }
}

/** Clear the active run's watchdog and drop it (no worker-owned DB: the runner owns and destroys its own). */
function abandonActiveRun(): void {
  if (activeRun === null) return;
  clearWatchdog(activeRun);
  activeRun = null;
}

/**
 * Resolve the FixtureSpec for a RUN: the request's `spec` when
 * present (guard-validated by isRunRequest), otherwise the fixture
 * manifest by `fixtureId`. Returns null for an unknown id — the
 * caller fails closed instead of running a default fixture.
 */
function resolveSpec(req: RunRequest): FixtureSpec | null {
  if (req.spec !== undefined) return req.spec;
  return getFixtureSpec(req.fixtureId) ?? null;
}

async function handleRun(req: RunRequest): Promise<void> {
  // One run at a time per Worker; the UI must not overlap RUNs. A second
  // RUN while one is active is ignored rather than run on a shared DB.
  if (activeRun !== null) return;
  const startedAt = new Date().toISOString();
  const started = performance.now();
  const run: ActiveRun = {
    runId: req.runId,
    watchdog: null,
    cancelRequested: false,
  };
  activeRun = run;
  // Overrun watchdog: abandon the run and close the Worker. The
  // main-thread caller records the run INCOMPLETE (book §6 FR-14).
  run.watchdog = setTimeout(() => {
    abandonActiveRun();
    self.close();
  }, req.limits.timeoutMs);

  // Same-thread cancel token (browser path): the CANCEL handler
  // sets `run.cancelRequested`, which the runner's progress handler
  // polls while SQL executes — but in the browser this flag can only
  // be observed between runs, because runMigration is synchronous
  // and the Worker's event loop cannot dispatch `onmessage` while
  // it executes. Mid-run cancellation in the browser is done by the
  // main-thread client terminating the Worker (see worker-client.ts);
  // this token only covers a CANCEL that lands before the run starts.
  // No SharedArrayBuffer (unavailable without COOP/COEP in the
  // browser); the SAB-backed token in sql-runner.ts is for Node
  // worker_threads tests only.
  const cancelToken: CancelToken = {
    isCancelled: () => run.cancelRequested,
  };

  /** Stats for this run; filled in once the runner has run (or not). */
  let stats: RunStatsMsg = {
    type: "RUN_STATS",
    runId: req.runId,
    dbInstanceId: null,
    dbDestroyed: true,
    liveDbsAfterDestroy: getLiveDbCount(),
  };

  const finish = (response: RunResponse): void => {
    clearWatchdog(run);
    if (activeRun === run) activeRun = null;
    if (cancelledRunId === req.runId) return;
    // Stats first, then RESULT: message order from one Worker is
    // preserved, so the harness sees the stats before the RESULT.
    self.postMessage({ ...stats, liveDbsAfterDestroy: getLiveDbCount() });
    self.postMessage(response);
  };

  /** A cancelled run ends here: no RESULT, caller records INCOMPLETE. */
  const abandonForCancel = (): void => {
    clearWatchdog(run);
    if (activeRun === run) activeRun = null;
  };

  const failClosed = async (
    sqliteError: string | null,
    failureNote: string,
  ): Promise<void> => {
    let migrationSha256 = "";
    try {
      migrationSha256 = await sha256Hex(req.migrationSql);
    } catch {
      migrationSha256 = "";
    }
    const durationMs = Math.round(performance.now() - started);
    finish({
      type: "RESULT",
      runId: req.runId,
      sqliteVersion,
      executionStatus: "INCOMPLETE",
      impactStatus: "UNPROVABLE",
      transactionOpenAfterError: false,
      findings: [],
      report: failClosedReport(
        req,
        sqliteVersion,
        migrationSha256,
        startedAt,
        durationMs,
        sqliteError,
        failureNote,
      ),
    });
  };

  try {
    const sqlite3 = await initSqlite();
    if (cancelledRunId === req.runId) {
      abandonForCancel();
      return;
    }
    if (!libVersionMatches(sqlite3)) {
      throw new Error("sqlite3_libversion() disagrees with version.libVersion");
    }
    // Fail-closed size check before any database is created; the
    // runner repeats it, but the worker-level error stays INCOMPLETE
    // (the runner's rejection path reports FAILED).
    assertSqlWithinLimit(req.migrationSql);
    const spec = resolveSpec(req);
    if (spec === null) {
      throw new Error(
        `unknown fixtureId ${JSON.stringify(req.fixtureId)}: RUN carries no FixtureSpec and the id is not in the fixture manifest`,
      );
    }
    if (cancelledRunId === req.runId) {
      abandonForCancel();
      return;
    }
    // T006: execute the migration on a fresh :memory: DB (created,
    // proved fresh, captured and destroyed inside the runner) and
    // take the forensic captures. Synchronous: SQLite WASM executes
    // synchronously; the progress handler inside the runner is what
    // makes the timeout / cancel token effective mid-run.
    const result = runMigration(sqlite3, spec, req.migrationSql, {
      runId: req.runId,
      timeoutMs: req.limits.timeoutMs,
      maxRowsPerTable: req.limits.maxRows,
      cancelToken,
    });
    stats = {
      type: "RUN_STATS",
      runId: req.runId,
      dbInstanceId: result.dbInstanceId,
      dbDestroyed: result.dbDestroyed,
      liveDbsAfterDestroy: getLiveDbCount(),
    };
    if (cancelledRunId === req.runId) {
      abandonForCancel();
      return;
    }
    // T007–T010: diffs, oracles, witnesses, then the assembled
    // migrationdrill.report/v1. The report carries only the SQL hash.
    const report = await assembleReportForSql({
      result,
      spec,
      migrationSql: req.migrationSql,
      sqliteVersion,
      runId: req.runId,
      startedAt,
    });
    finish({
      type: "RESULT",
      runId: req.runId,
      sqliteVersion,
      executionStatus: report.executionStatus,
      impactStatus: report.impactStatus,
      transactionOpenAfterError: report.transactionOpenAfterError,
      findings: report.findings,
      report,
    });
  } catch (e) {
    const message = errorMessage(e);
    stats = { ...stats, liveDbsAfterDestroy: getLiveDbCount() };
    await failClosed(
      message,
      `run failed at the worker level (${message}); no migration verdict — the impact is unprovable, not "no known damage"`,
    );
  }
}

function handleCancel(runId: string): void {
  // A CANCEL for the active run — or for an idle Worker — sets the
  // cancel flag (so a run that has not started yet abandons itself
  // at the next checkpoint, and a finished run is not reported),
  // destroys the run state and closes the Worker. The flag cannot
  // interrupt a run already executing: runMigration is synchronous
  // and the Worker's event loop cannot dispatch this handler until
  // it returns — a mid-run cancel is effected by the main-thread
  // client terminating the Worker (see worker-client.ts). A CANCEL
  // naming a different run than the active one is ignored: it must
  // not kill an unrelated run.
  if (activeRun !== null && activeRun.runId !== runId) return;
  if (activeRun !== null) activeRun.cancelRequested = true;
  cancelledRunId = runId;
  abandonActiveRun();
  self.close();
}

async function main(): Promise<void> {
  let sqlite3;
  try {
    sqlite3 = await initSqlite();
  } catch (e) {
    self.postMessage({ type: "INIT_ERROR", error: errorMessage(e) });
    return;
  }
  const info = sqliteVersionOf(sqlite3);
  sqliteVersion = info.libVersion;
  const ready: ReadyMsg = {
    type: "READY",
    sqliteVersion: info.libVersion,
    sqliteVersionNumber: info.libVersionNumber,
    sqliteSourceId: info.sourceId,
  };
  self.postMessage(ready);
  self.onmessage = (event: MessageEvent<WorkerRequest>) => {
    const msg = event.data;
    if (isRunRequest(msg)) {
      void handleRun(msg);
    } else if (isRunCancel(msg)) {
      handleCancel(msg.runId);
    }
    // Malformed messages are ignored: the boundary is untyped
    // (postMessage) and the guards in protocol.ts decide what is valid.
  };
}

void main();
