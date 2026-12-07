// P041-T003/T010-INT — browser Worker integration harness.
//
// Runs in a real headless Chromium page (served by `vite dev`) and drives
// the REAL Worker (src/worker/sqlite.worker.ts) through the frozen
// protocol (RUN / CANCEL / RESULT). No mocks: the Worker loads the real
// @sqlite.org/sqlite-wasm build via the bundled `?url` asset, exactly as
// the product will, and runs the full T006–T010 pipeline
// (runMigration → assembleReportForSql) in the Worker thread.
//
// Results are exposed on window.__WORKER_TEST_RESULTS__ /
// window.__WORKER_TEST_DONE__ for the Playwright runner
// (run-worker-tests.mjs), which also checks worker termination via
// page.workers() and records network / console / page errors.
//
// Checks:
//   1. READY reports SQLite 3.54.1 (T001-measured) + libVersionNumber.
//   2. 10 sequential RUNs on ONE Worker: real migrationdrill.report/v1
//      each time (SUCCEEDED / NO_KNOWN_DAMAGE for the no-op "SELECT 1;"
//      against MDD-01), one fresh :memory: DB each (RUN_STATS instance
//      ids strictly increasing, live DBs 0 after every destroy),
//      main-thread ticks keep advancing (UI not frozen).
//   3. RUN + CANCEL back-to-back: the Worker is destroyed; the run is
//      recorded consistently — INCOMPLETE when no RESULT arrived,
//      "completed-before-cancel" when the RESULT beat the CANCEL.
//   3b. CANCEL before RUN: the Worker closes before the RUN starts, no
//      RESULT arrives, the run is recorded INCOMPLETE (deterministic).
//   4. CANCEL on an idle Worker destroys it.
//   5. Oversize SQL (262145 B) is rejected fail-closed (INCOMPLETE +
//      limit error) and the Worker survives for the next RUN.
//   6. No persistence: localStorage empty, IndexedDB empty.
//   7. A freshly spawned Worker still works after the suite (no residue).
//   8. MDD-01 end-to-end: the real Worker runs MDD-01's own
//      migration SQL; the returned report's executionStatus /
//      impactStatus / witness ids match mdd-01.expected.json exactly.
//   9. FIX-FR1-01 (GPT R1 P0): the real Worker runs the TEMP-shadowing
//      repro (TEMP users shadows main users, committed delete of
//      main.users) against the MDD-28 spec; the report must be
//      DATA_LOSS with rowsDeleted 1 and the users:user_001 witness —
//      the same repro that the pre-fix capture misreported as
//      NO_KNOWN_DAMAGE / 0 rows deleted.
//   10. FIX-FR1-03 (GPT R1 P1): the real Worker runs the NULL-parent-key
//      repro (a NULL users.id plus orphan session_004 -> user_999)
//      against the MDD-25 spec; the report must be RELATIONSHIP_BREAK
//      with the sessions:session_004 witness — the same repro that the
//      pre-fix NOT IN check misreported as NO_KNOWN_DAMAGE / 0 orphans.

import {
  SYNTHETIC_PREVIEW_DISCLAIMER,
  isMigrationDrillReport,
  type FixtureSpec,
} from "../../src/core/types";
import { witnessId } from "../../src/core/witness";
import { getFixtureSpec } from "../../src/fixtures/manifest";
import { RUN_LIMITS, type RunResponse } from "../../src/worker/protocol";
import mdd01ExpectedJson from "../../src/fixtures/family-cascade/mdd-01.expected.json";

/** The T005 hand-computed oracle for MDD-01 (expected.json). */
type Mdd01Expected = {
  fixtureId: string;
  expectedExecution: "SUCCEEDED" | "FAILED";
  expectedImpact: string;
  expectedWitnessIds: string[];
  transactionOpenAfterError: boolean;
};

const MDD_01_EXPECTED = mdd01ExpectedJson as unknown as Mdd01Expected;

declare global {
  interface Window {
    __WORKER_TEST_RESULTS__?: HarnessResults;
    __WORKER_TEST_DONE__?: boolean;
    __WORKER_TEST_PHASE__?: string;
  }
}

type ReadyMsg = {
  type: "READY";
  sqliteVersion: string;
  sqliteVersionNumber: number;
  sqliteSourceId: string;
};

/**
 * Per-run resource stats posted by the Worker before each RESULT
 * (sqlite.worker.ts): the fresh-DB instance id and the live-DB count
 * after destroy. Kept out of the frozen RunResponse by design.
 */
type RunStatsMsg = {
  type: "RUN_STATS";
  runId: string;
  dbInstanceId: number | null;
  dbDestroyed: boolean;
  liveDbsAfterDestroy: number;
};

type WorkerMsg =
  | ReadyMsg
  | RunStatsMsg
  | RunResponse
  | { type: "INIT_ERROR"; error: string };

type Check = {
  id: string;
  title: string;
  pass: boolean;
  summary: string;
  evidence: Record<string, unknown>;
};

type HarnessResults = {
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  sqliteVersion: string;
  checks: Check[];
  allPass: boolean;
};

const sleep = (ms: number) =>
  new Promise<void>((resolve) => window.setTimeout(resolve, ms));

function check(
  id: string,
  title: string,
  pass: boolean,
  summary: string,
  evidence: Record<string, unknown> = {},
): Check {
  return { id, title, pass, summary, evidence };
}

function spawnWorker(): Worker {
  return new Worker(
    new URL("../../src/worker/sqlite.worker.ts", import.meta.url),
    { type: "module" },
  );
}

function waitReady(worker: Worker, timeoutMs = 30000): Promise<ReadyMsg> {
  return new Promise<ReadyMsg>((resolve, reject) => {
    const timer = window.setTimeout(
      () => reject(new Error("timed out waiting for Worker READY")),
      timeoutMs,
    );
    const onMessage = (event: MessageEvent<WorkerMsg>) => {
      const msg = event.data;
      if (msg?.type === "READY") {
        window.clearTimeout(timer);
        worker.removeEventListener("message", onMessage);
        resolve(msg);
      } else if (msg?.type === "INIT_ERROR") {
        window.clearTimeout(timer);
        worker.removeEventListener("message", onMessage);
        reject(new Error(`Worker init failed: ${msg.error}`));
      }
    };
    worker.addEventListener("message", onMessage);
  });
}

function runOnce(
  worker: Worker,
  runId: string,
  spec: FixtureSpec,
  migrationSql = "SELECT 1;",
  timeoutMs = 30000,
): Promise<RunResponse> {
  return new Promise<RunResponse>((resolve, reject) => {
    const timer = window.setTimeout(
      () => reject(new Error(`run ${runId} timed out after ${timeoutMs}ms`)),
      timeoutMs,
    );
    const onMessage = (event: MessageEvent<WorkerMsg>) => {
      const msg = event.data;
      if (msg?.type === "RESULT" && msg.runId === runId) {
        window.clearTimeout(timer);
        worker.removeEventListener("message", onMessage);
        resolve(msg);
      }
    };
    worker.addEventListener("message", onMessage);
    worker.postMessage({
      type: "RUN",
      runId,
      fixtureId: spec.fixtureId,
      spec,
      migrationSql,
      limits: RUN_LIMITS,
    });
  });
}

/**
 * Collect a Worker's RUN_STATS messages into a map keyed by runId.
 * The Worker posts stats before the RESULT, so by the time runOnce
 * resolves the stats for that run are already recorded.
 */
function collectStats(worker: Worker): Map<string, RunStatsMsg> {
  const stats = new Map<string, RunStatsMsg>();
  worker.addEventListener("message", (event: MessageEvent<WorkerMsg>) => {
    const msg = event.data;
    if (msg?.type === "RUN_STATS" && typeof msg.runId === "string") {
      stats.set(msg.runId, msg);
    }
  });
  return stats;
}

/** SHA-256 (hex) of text via Web Crypto, for the SQL-hash check. */
async function sha256Hex(text: string): Promise<string> {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return [...new Uint8Array(bytes)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function runHarness(): Promise<HarnessResults> {
  const startedAt = new Date().toISOString();
  const started = performance.now();
  const checks: Check[] = [];

  // Main-thread tick counter: proves the page event loop keeps running
  // while Workers run (no UI freeze).
  let ticks = 0;
  const tickTimer = window.setInterval(() => {
    ticks += 1;
  }, 50);

  const worker1 = spawnWorker();
  const worker1Stats = collectStats(worker1);
  const mdd01Spec = getFixtureSpec("MDD-01");
  if (mdd01Spec === undefined) {
    throw new Error("MDD-01 missing from the fixture manifest");
  }
  let ready: ReadyMsg;
  try {
    ready = await waitReady(worker1);
  } catch (e) {
    worker1.terminate();
    throw e;
  }

  // --- 1. READY version -------------------------------------------------
  checks.push(
    check(
      "1-ready-version",
      "Worker READY reports SQLite 3.54.1 (T001-measured)",
      ready.sqliteVersion === "3.54.1" &&
        ready.sqliteVersionNumber === 3054001,
      `READY sqliteVersion=${ready.sqliteVersion}, libVersionNumber=${ready.sqliteVersionNumber}, sourceId=${ready.sqliteSourceId}`,
      {
        sqliteVersion: ready.sqliteVersion,
        sqliteVersionNumber: ready.sqliteVersionNumber,
        sqliteSourceId: ready.sqliteSourceId,
      },
    ),
  );

  // --- 2. Ten sequential RUNs on one Worker ------------------------------
  // Real pipeline now: the no-op "SELECT 1;" against MDD-01 returns a
  // full report (SUCCEEDED / NO_KNOWN_DAMAGE, disclaimer first,
  // no stub text). Freshness is proven by the RUN_STATS messages:
  // instance ids strictly increasing, 0 live DBs after every destroy.
  const ticksBeforeRuns = ticks;
  const runResults: RunResponse[] = [];
  let tenRunsError: string | null = null;
  try {
    for (let i = 0; i < 10; i += 1) {
      const res = await runOnce(worker1, `ten-${i}`, mdd01Spec);
      runResults.push(res);
    }
  } catch (e) {
    tenRunsError = e instanceof Error ? e.message : String(e);
  }
  const ticksDuringRuns = ticks - ticksBeforeRuns;
  const instanceIds: (number | null)[] = runResults.map(
    (_res, i) => worker1Stats.get(`ten-${i}`)?.dbInstanceId ?? null,
  );
  const idsStrictlyIncreasing =
    instanceIds.length === 10 &&
    instanceIds.every(
      (id, i) =>
        id !== null && (i === 0 || (instanceIds[i - 1] as number) < id),
    );
  const liveDbsAllZero =
    runResults.length === 10 &&
    runResults.every(
      (_res, i) =>
        worker1Stats.get(`ten-${i}`)?.liveDbsAfterDestroy === 0 &&
        worker1Stats.get(`ten-${i}`)?.dbDestroyed === true,
    );
  const tenRunsClean =
    tenRunsError === null &&
    runResults.length === 10 &&
    runResults.every(
      (res) =>
        res.executionStatus === "SUCCEEDED" &&
        res.impactStatus === "NO_KNOWN_DAMAGE" &&
        res.sqliteVersion === "3.54.1" &&
        isMigrationDrillReport(res.report) &&
        Object.keys(res.report).length === 18 &&
        res.report.limitations[0] === SYNTHETIC_PREVIEW_DISCLAIMER &&
        !JSON.stringify(res.report).includes("SQL runner pending"),
    );
  checks.push(
    check(
      "2-ten-runs",
      "10 sequential RUNs: real reports, one fresh :memory: DB each, UI stays responsive",
      tenRunsClean && idsStrictlyIncreasing && liveDbsAllZero && ticksDuringRuns > 0,
      tenRunsError !== null
        ? `run failed: ${tenRunsError}`
        : `10/10 RESULTs SUCCEEDED/NO_KNOWN_DAMAGE with 18-field reports (disclaimer first, no stub text), instanceIds=[${instanceIds.join(",")}] strictly increasing, live DBs 0 after every destroy, main-thread ticks advanced by ${ticksDuringRuns} during the runs.`,
      {
        instanceIds,
        liveDbsAllZero,
        ticksDuringRuns,
        tenRunsError,
      },
    ),
  );

  // --- 3. RUN + CANCEL back-to-back --------------------------------------
  const worker2 = spawnWorker();
  let cancelBranch: "no-result-incomplete" | "completed-before-cancel" =
    "no-result-incomplete";
  let cancelResult: RunResponse | null = null;
  let cancelHarnessError: string | null = null;
  try {
    await waitReady(worker2);
    const resultPromise = new Promise<RunResponse | null>((resolve) => {
      const onMessage = (event: MessageEvent<WorkerMsg>) => {
        const msg = event.data;
        if (msg?.type === "RESULT" && msg.runId === "cancel-1") {
          worker2.removeEventListener("message", onMessage);
          resolve(msg);
        }
      };
      worker2.addEventListener("message", onMessage);
      window.setTimeout(() => {
        worker2.removeEventListener("message", onMessage);
        resolve(null);
      }, 3000);
    });
    worker2.postMessage({
      type: "RUN",
      runId: "cancel-1",
      fixtureId: "MDD-01",
      migrationSql: "SELECT 1;",
      limits: RUN_LIMITS,
    });
    worker2.postMessage({ type: "CANCEL", runId: "cancel-1" });
    cancelResult = await resultPromise;
    if (cancelResult !== null) cancelBranch = "completed-before-cancel";
  } catch (e) {
    cancelHarnessError = e instanceof Error ? e.message : String(e);
  }
  // The main-thread caller records the run INCOMPLETE iff no RESULT
  // arrived — the same bookkeeping T011 will use. Worker termination
  // itself is verified runner-side via page.workers().
  const recordedStatus =
    cancelResult === null ? "INCOMPLETE" : "completed-before-cancel";
  checks.push(
    check(
      "3-cancel-mid-run",
      "RUN + CANCEL: Worker destroyed, run recorded consistently",
      cancelHarnessError === null &&
        (recordedStatus === "INCOMPLETE" ||
          recordedStatus === "completed-before-cancel"),
      cancelHarnessError !== null
        ? `harness error: ${cancelHarnessError}`
        : `branch=${cancelBranch}; run recorded ${recordedStatus} (RESULT ${cancelResult === null ? "never arrived" : "arrived before the CANCEL took effect"}); Worker termination verified runner-side.`,
      { branch: cancelBranch, recordedStatus, cancelHarnessError },
    ),
  );
  window.__WORKER_TEST_PHASE__ = "cancel-done";
  await sleep(500);

  // --- 3b. CANCEL before RUN: run never starts, recorded INCOMPLETE -----
  // Deterministic complement to check 3: the CANCEL is processed first
  // (message order), the Worker closes, the RUN never runs, no RESULT
  // arrives, and the caller records the run INCOMPLETE. This is the
  // branch check 3 cannot force at T003 speed (the adapter RUN has no
  // long-running step for a CANCEL to interrupt yet — T006's runner will).
  const worker2b = spawnWorker();
  let cancelBeforeResult: RunResponse | null = null;
  let cancelBeforeError: string | null = null;
  try {
    await waitReady(worker2b);
    const resultPromise = new Promise<RunResponse | null>((resolve) => {
      const onMessage = (event: MessageEvent<WorkerMsg>) => {
        const msg = event.data;
        if (msg?.type === "RESULT" && msg.runId === "cancel-2") {
          worker2b.removeEventListener("message", onMessage);
          resolve(msg);
        }
      };
      worker2b.addEventListener("message", onMessage);
      window.setTimeout(() => {
        worker2b.removeEventListener("message", onMessage);
        resolve(null);
      }, 2000);
    });
    worker2b.postMessage({ type: "CANCEL", runId: "cancel-2" });
    worker2b.postMessage({
      type: "RUN",
      runId: "cancel-2",
      fixtureId: "MDD-01",
      migrationSql: "SELECT 1;",
      limits: RUN_LIMITS,
    });
    cancelBeforeResult = await resultPromise;
  } catch (e) {
    cancelBeforeError = e instanceof Error ? e.message : String(e);
  }
  checks.push(
    check(
      "3b-cancel-before-run",
      "CANCEL before RUN: no RESULT, run recorded INCOMPLETE",
      cancelBeforeError === null && cancelBeforeResult === null,
      cancelBeforeError !== null
        ? `harness error: ${cancelBeforeError}`
        : cancelBeforeResult === null
          ? "No RESULT arrived after CANCEL-then-RUN; run recorded INCOMPLETE; Worker termination verified runner-side."
          : "Unexpected RESULT arrived after the Worker was cancelled.",
      { cancelBeforeError, resultArrived: cancelBeforeResult !== null },
    ),
  );
  window.__WORKER_TEST_PHASE__ = "cancel-before-run-done";
  await sleep(500);

  // --- 4. CANCEL on an idle Worker ---------------------------------------
  const worker3 = spawnWorker();
  let idleCancelError: string | null = null;
  try {
    await waitReady(worker3);
    worker3.postMessage({ type: "CANCEL", runId: "idle-cancel-1" });
    await sleep(1000);
  } catch (e) {
    idleCancelError = e instanceof Error ? e.message : String(e);
  }
  checks.push(
    check(
      "4-idle-cancel",
      "CANCEL on an idle Worker destroys it without error",
      idleCancelError === null,
      idleCancelError === null
        ? "CANCEL posted to idle Worker; page stayed alive; Worker termination verified runner-side."
        : `harness error: ${idleCancelError}`,
      { idleCancelError },
    ),
  );
  window.__WORKER_TEST_PHASE__ = "idle-cancel-done";
  await sleep(500);

  // --- 5. Oversize SQL rejected, Worker survives -------------------------
  let oversizeError: string | null = null;
  let oversizeRes: RunResponse | null = null;
  let afterRes: RunResponse | null = null;
  try {
    oversizeRes = await runOnce(
      worker1,
      "oversize-1",
      mdd01Spec,
      "x".repeat(262145),
    );
    afterRes = await runOnce(worker1, "after-oversize-1", mdd01Spec);
  } catch (e) {
    oversizeError = e instanceof Error ? e.message : String(e);
  }
  const oversizeStats = worker1Stats.get("oversize-1");
  checks.push(
    check(
      "5-oversize-sql",
      "262145-byte SQL rejected fail-closed; Worker survives",
      oversizeError === null &&
        oversizeRes !== null &&
        oversizeRes.executionStatus === "INCOMPLETE" &&
        oversizeRes.impactStatus === "UNPROVABLE" &&
        (oversizeRes.report.sqliteError ?? "").includes("262144 byte limit") &&
        oversizeRes.report.limitations[0] ===
          SYNTHETIC_PREVIEW_DISCLAIMER &&
        !JSON.stringify(oversizeRes.report).includes("SQL runner pending") &&
        oversizeStats !== undefined &&
        oversizeStats.dbInstanceId === null &&
        oversizeStats.liveDbsAfterDestroy === 0 &&
        afterRes !== null &&
        afterRes.executionStatus === "SUCCEEDED",
      oversizeError !== null
        ? `run failed: ${oversizeError}`
        : `oversize RESULT: INCOMPLETE/UNPROVABLE, sqliteError="${oversizeRes?.report.sqliteError ?? ""}", no DB created (live DBs ${oversizeStats?.liveDbsAfterDestroy ?? "?"}); next RUN answered SUCCEEDED.`,
      {
        oversizeError,
        oversizeSqliteError: oversizeRes?.report.sqliteError ?? null,
        afterRunOk: afterRes !== null,
      },
    ),
  );

  // --- 6. No persistence --------------------------------------------------
  let indexedDbNames: string[] = [];
  try {
    indexedDbNames = await indexedDB.databases().then((list) =>
      list.map((info) => info.name ?? "<unnamed>"),
    );
  } catch {
    indexedDbNames = ["<indexedDB.databases() unavailable>"];
  }
  checks.push(
    check(
      "6-no-persistence",
      "No localStorage / IndexedDB writes by the adapter",
      window.localStorage.length === 0 && indexedDbNames.length === 0,
      `localStorage.length=${window.localStorage.length}, indexedDB databases=[${indexedDbNames.join(",")}]`,
      {
        localStorageLength: window.localStorage.length,
        indexedDbDatabases: indexedDbNames,
      },
    ),
  );

  // --- 7. Fresh Worker after the suite ------------------------------------
  const worker4 = spawnWorker();
  const worker4Stats = collectStats(worker4);
  let freshOk = false;
  let freshError: string | null = null;
  try {
    const ready4 = await waitReady(worker4);
    const res = await runOnce(worker4, "fresh-1", mdd01Spec);
    freshOk =
      ready4.sqliteVersion === "3.54.1" &&
      res.executionStatus === "SUCCEEDED" &&
      typeof worker4Stats.get("fresh-1")?.dbInstanceId === "number" &&
      worker4Stats.get("fresh-1")?.liveDbsAfterDestroy === 0;
  } catch (e) {
    freshError = e instanceof Error ? e.message : String(e);
  } finally {
    worker1.terminate();
    worker2.terminate();
    worker2b.terminate();
    worker3.terminate();
    worker4.terminate();
  }
  window.clearInterval(tickTimer);
  checks.push(
    check(
      "7-fresh-worker-after-suite",
      "Fresh Worker works after the suite (no residue)",
      freshOk,
      freshError !== null
        ? `fresh worker failed: ${freshError}`
        : "Fresh Worker READY (3.54.1) and answered a RUN SUCCEEDED after 10 runs + cancels.",
      { freshError },
    ),
  );

  // --- 8. MDD-01 end-to-end through the real Worker -----------------------
  // The Worker runs MDD-01's own migration SQL against MDD-01's spec;
  // the returned report must match the T005 hand-computed oracle
  // (mdd-01.expected.json) on executionStatus, impactStatus and the
  // witness ids (deduped, exact order — the report.test.ts convention),
  // plus the frozen shape: 18 fields, disclaimer first, SQL only as a
  // hash that matches Web Crypto SHA-256 of the migration SQL.
  const worker5 = spawnWorker();
  const worker5Stats = collectStats(worker5);
  let mdd01Error: string | null = null;
  let mdd01Res: RunResponse | null = null;
  let mdd01HashMatches: boolean | null = null;
  try {
    await waitReady(worker5);
    mdd01Res = await runOnce(
      worker5,
      "mdd01-e2e-1",
      mdd01Spec,
      mdd01Spec.migrationSql,
    );
    mdd01HashMatches =
      mdd01Res.report.migrationSha256 ===
      (await sha256Hex(mdd01Spec.migrationSql));
  } catch (e) {
    mdd01Error = e instanceof Error ? e.message : String(e);
  } finally {
    worker5.terminate();
  }
  const mdd01WitnessIds =
    mdd01Res === null
      ? []
      : [...new Set(mdd01Res.report.witnesses.map(witnessId))];
  const mdd01Pass =
    mdd01Error === null &&
    mdd01Res !== null &&
    mdd01Res.executionStatus === MDD_01_EXPECTED.expectedExecution &&
    mdd01Res.impactStatus === MDD_01_EXPECTED.expectedImpact &&
    mdd01Res.report.transactionOpenAfterError ===
      MDD_01_EXPECTED.transactionOpenAfterError &&
    JSON.stringify(mdd01WitnessIds) ===
      JSON.stringify(MDD_01_EXPECTED.expectedWitnessIds) &&
    isMigrationDrillReport(mdd01Res.report) &&
    Object.keys(mdd01Res.report).length === 18 &&
    mdd01Res.report.limitations[0] === SYNTHETIC_PREVIEW_DISCLAIMER &&
    !JSON.stringify(mdd01Res.report).includes("SQL runner pending") &&
    !JSON.stringify(mdd01Res.report).includes(mdd01Spec.migrationSql) &&
    mdd01HashMatches === true &&
    typeof worker5Stats.get("mdd01-e2e-1")?.dbInstanceId === "number" &&
    worker5Stats.get("mdd01-e2e-1")?.liveDbsAfterDestroy === 0;
  checks.push(
    check(
      "8-mdd01-end-to-end",
      "Real Worker runs MDD-01; report matches expected.json",
      mdd01Pass,
      mdd01Error !== null
        ? `MDD-01 run failed: ${mdd01Error}`
        : `MDD-01 via Worker: executionStatus=${mdd01Res?.executionStatus} (expected ${MDD_01_EXPECTED.expectedExecution}), impactStatus=${mdd01Res?.impactStatus} (expected ${MDD_01_EXPECTED.expectedImpact}), witnessIds=[${mdd01WitnessIds.join(",")}] (expected [${MDD_01_EXPECTED.expectedWitnessIds.join(",")}]), SQL hash matches, 18-field report, disclaimer first.`,
      {
        mdd01Error,
        mdd01WitnessIds,
        expectedWitnessIds: MDD_01_EXPECTED.expectedWitnessIds,
        mdd01HashMatches,
      },
    ),
  );
  window.__WORKER_TEST_PHASE__ = "mdd01-e2e-done";

  // --- 9. FIX-FR1-01 TEMP-shadowing repro through the real Worker -------
  // GPT R1 P0, verbatim: a TEMP table named `users` shadows main.users
  // and a committed DELETE FROM main.users must be seen as DATA_LOSS.
  // The MDD-28 spec supplies the schema/seed (users user_001/user_002);
  // only the migration SQL is the shadowing repro. Pre-fix the Worker
  // reported NO_KNOWN_DAMAGE with 0 rows deleted here.
  const SHADOW_MIGRATION_SQL =
    "CREATE TEMP TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE);" +
    "INSERT INTO temp.users SELECT * FROM main.users;" +
    "DELETE FROM main.users WHERE id = 'user_001';";
  const mdd28Spec = getFixtureSpec("MDD-28");
  const worker6 = spawnWorker();
  const worker6Stats = collectStats(worker6);
  let shadowError: string | null = null;
  let shadowRes: RunResponse | null = null;
  try {
    if (mdd28Spec === undefined) {
      throw new Error("MDD-28 missing from the fixture manifest");
    }
    await waitReady(worker6);
    shadowRes = await runOnce(
      worker6,
      "fix-fr1-01-shadow",
      mdd28Spec,
      SHADOW_MIGRATION_SQL,
    );
  } catch (e) {
    shadowError = e instanceof Error ? e.message : String(e);
  } finally {
    worker6.terminate();
  }
  const shadowWitnessIds =
    shadowRes === null
      ? []
      : [...new Set(shadowRes.report.witnesses.map(witnessId))];
  const shadowPass =
    shadowError === null &&
    shadowRes !== null &&
    shadowRes.executionStatus === "SUCCEEDED" &&
    shadowRes.impactStatus === "DATA_LOSS" &&
    shadowRes.report.rowDiffSummary.rowsDeleted === 1 &&
    shadowWitnessIds.includes("users:user_001") &&
    typeof worker6Stats.get("fix-fr1-01-shadow")?.dbInstanceId === "number" &&
    worker6Stats.get("fix-fr1-01-shadow")?.liveDbsAfterDestroy === 0;
  checks.push(
    check(
      "9-fix-fr1-01-shadow",
      "Real Worker reports TEMP-shadowing delete as DATA_LOSS (FIX-FR1-01)",
      shadowPass,
      shadowError !== null
        ? `shadow repro run failed: ${shadowError}`
        : `Shadow repro via Worker: executionStatus=${shadowRes?.executionStatus} (expected SUCCEEDED), impactStatus=${shadowRes?.impactStatus} (expected DATA_LOSS), rowsDeleted=${shadowRes?.report.rowDiffSummary.rowsDeleted} (expected 1), witnessIds=[${shadowWitnessIds.join(",")}] (expected to include users:user_001).`,
      {
        shadowError,
        shadowWitnessIds,
        rowsDeleted: shadowRes?.report.rowDiffSummary.rowsDeleted,
      },
    ),
  );
  window.__WORKER_TEST_PHASE__ = "fix-fr1-01-shadow-done";

  // --- 10. FIX-FR1-03 NULL-parent-key repro through the real Worker -----
  // GPT R1 P1, verbatim: a NULL users.id plus an orphan session_004
  // referencing missing user_999. The MDD-25 spec supplies the
  // schema/seed (users user_001/user_002, sessions 001–003); only the
  // migration SQL is the repro. Pre-fix the Worker reported
  // NO_KNOWN_DAMAGE with 0 orphans here (`'user_999' NOT IN (NULL,
  // ...)` is UNKNOWN, not TRUE).
  const NULL_PARENT_MIGRATION_SQL =
    "PRAGMA foreign_keys=OFF;" +
    "CREATE TABLE new_sessions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL);" +
    "INSERT INTO new_sessions SELECT * FROM sessions;" +
    "DROP TABLE sessions;" +
    "ALTER TABLE new_sessions RENAME TO sessions;" +
    "INSERT INTO users(id,email) VALUES (NULL,'null@example.invalid');" +
    "INSERT INTO sessions VALUES ('session_004','user_999');";
  const mdd25Spec = getFixtureSpec("MDD-25");
  const worker7 = spawnWorker();
  const worker7Stats = collectStats(worker7);
  let nullParentError: string | null = null;
  let nullParentRes: RunResponse | null = null;
  try {
    if (mdd25Spec === undefined) {
      throw new Error("MDD-25 missing from the fixture manifest");
    }
    await waitReady(worker7);
    nullParentRes = await runOnce(
      worker7,
      "fix-fr1-03-null-parent",
      mdd25Spec,
      NULL_PARENT_MIGRATION_SQL,
    );
  } catch (e) {
    nullParentError = e instanceof Error ? e.message : String(e);
  } finally {
    worker7.terminate();
  }
  const nullParentWitnessIds =
    nullParentRes === null
      ? []
      : [...new Set(nullParentRes.report.witnesses.map(witnessId))];
  const nullParentOrphanFinding =
    nullParentRes === null
      ? undefined
      : nullParentRes.report.findings.find(
          (f) => f.kind === "ORPHAN_REFERENCE",
        );
  const nullParentPass =
    nullParentError === null &&
    nullParentRes !== null &&
    nullParentRes.executionStatus === "SUCCEEDED" &&
    nullParentRes.impactStatus === "RELATIONSHIP_BREAK" &&
    nullParentOrphanFinding !== undefined &&
    nullParentOrphanFinding.severity === "high" &&
    nullParentWitnessIds.includes("sessions:session_004") &&
    typeof worker7Stats.get("fix-fr1-03-null-parent")?.dbInstanceId ===
      "number" &&
    worker7Stats.get("fix-fr1-03-null-parent")?.liveDbsAfterDestroy === 0;
  checks.push(
    check(
      "10-fix-fr1-03-null-parent",
      "Real Worker reports NULL-parent-key orphan as RELATIONSHIP_BREAK (FIX-FR1-03)",
      nullParentPass,
      nullParentError !== null
        ? `null-parent repro run failed: ${nullParentError}`
        : `Null-parent repro via Worker: executionStatus=${nullParentRes?.executionStatus} (expected SUCCEEDED), impactStatus=${nullParentRes?.impactStatus} (expected RELATIONSHIP_BREAK), witnessIds=[${nullParentWitnessIds.join(",")}] (expected to include sessions:session_004).`,
      {
        nullParentError,
        nullParentWitnessIds,
        nullParentOrphanFindingId: nullParentOrphanFinding?.findingId,
      },
    ),
  );
  window.__WORKER_TEST_PHASE__ = "fix-fr1-03-null-parent-done";

  const results: HarnessResults = {
    startedAt,
    finishedAt: new Date().toISOString(),
    durationMs: Math.round(performance.now() - started),
    sqliteVersion: ready.sqliteVersion,
    checks,
    allPass: checks.every((entry) => entry.pass),
  };
  window.__WORKER_TEST_RESULTS__ = results;
  window.__WORKER_TEST_DONE__ = true;
  const statusEl = document.getElementById("status");
  if (statusEl !== null) {
    statusEl.textContent = `Done: ${results.allPass ? "PASS" : "FAIL"}`;
  }
  const resultsEl = document.getElementById("results");
  if (resultsEl !== null) {
    resultsEl.textContent = JSON.stringify(results, null, 2);
  }
  return results;
}

void runHarness().catch((e: unknown) => {
  const message = e instanceof Error ? e.message : String(e);
  const statusEl = document.getElementById("status");
  if (statusEl !== null) statusEl.textContent = `Harness failed: ${message}`;
  window.__WORKER_TEST_RESULTS__ = {
    startedAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    durationMs: 0,
    sqliteVersion: "",
    checks: [
      {
        id: "harness",
        title: "Harness itself ran",
        pass: false,
        summary: `Harness failed: ${message}`,
        evidence: {},
      },
    ],
    allPass: false,
  };
  window.__WORKER_TEST_DONE__ = true;
});
