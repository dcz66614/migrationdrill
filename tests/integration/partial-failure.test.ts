// P041-T006 — Partial-failure tests (vitest, node environment).
//
// The two failure shapes from PROJECT_BOOK.md §12.2/§12.3, run through
// the real T006 runner against real SQLite WASM, with the complete
// statement log and the full before/after evidence asserted:
//   - §12.2, no explicit transaction: earlier DDL/DML autocommit and
//     stay observable after the later failure; nothing is silently
//     rolled back;
//   - §12.3, explicit transaction: the error leaves the transaction
//     OPEN, the after-capture is an uncommitted preview, and only the
//     cleanup rollback restores the committed state (reported separately
//     as afterRollback).
// Both shapes are covered twice: once with the book's literal SQL on a
// small inline fixture, once with the matching golden fixtures
// (MDD-25 / MDD-26). The file also carries the two T003 legacy items
// that needed a real runner to observe: genuine mid-run cancellation
// (a long query interrupted from another thread while it runs) and the
// __migrationdrill_probe exclusion (asserted in sql-runner.test.ts).

import { rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { describe, expect, it } from "vitest";
import type { FixtureSpec } from "../../src/core/types";
import { getFixtureSpec } from "../../src/fixtures/manifest";
import { initSqlite } from "../../src/worker/sqlite-bootstrap";
import { getLiveDbCount } from "../../src/worker/db-factory";
import { runMigration } from "../../src/worker/sql-runner";

const wasmFsPath = createRequire(import.meta.url).resolve(
  "@sqlite.org/sqlite-wasm/sqlite3.wasm",
);
const sqlitePkgPath = createRequire(import.meta.url).resolve(
  "@sqlite.org/sqlite-wasm",
);
const runnerPath = join(
  process.cwd(),
  "src",
  "worker",
  "sql-runner.ts",
);

function initForTest() {
  return initSqlite({ locateFile: () => wasmFsPath });
}

function inlineFixture(
  fixtureId: string,
  schemaSql: string,
  seedSql: string,
  primaryKeys: Record<string, string[]>,
): FixtureSpec {
  return {
    fixtureId,
    title: `inline ${fixtureId}`,
    family: "transactions",
    schemaSql,
    seedSql,
    migrationSql: "",
    primaryKeys,
    relationshipContracts: [],
    invariants: [],
    expectedExecution: "FAILED",
    expectedImpact: "DATA_LOSS",
    expectedWitnessIds: [],
  };
}

describe("book §12.2: partial failure without an explicit transaction", () => {
  it("book example verbatim: committed side effects stay observable", async () => {
    const sqlite3 = await initForTest();
    const spec = inlineFixture(
      "BOOK-12-2",
      [
        "CREATE TABLE legacy_items (id TEXT PRIMARY KEY, name TEXT NOT NULL);",
      ].join("\n"),
      [
        "INSERT INTO legacy_items (id, name) VALUES ('item_001', 'Old One');",
        "INSERT INTO legacy_items (id, name) VALUES ('item_002', 'Old Two');",
      ].join("\n"),
      { legacy_items: ["id"], new_items: ["id"] },
    );
    const migrationSql = [
      "DROP TABLE legacy_items;",
      "CREATE TABLE new_items (id TEXT PRIMARY KEY, name TEXT NOT NULL);",
      "INSERT INTO new_items(id, name) SELECT id, name FROM missing_source;",
    ].join("\n");
    const result = runMigration(sqlite3, spec, migrationSql);

    expect(result.executionStatus).toBe("FAILED");
    expect(result.sqliteError).toMatch(/no such table: missing_source/);
    expect(result.failedStatementIndex).toBe(2);
    expect(result.failedStatement).toMatch(/missing_source/);
    expect(result.statementLog).toEqual([
      { index: 0, sql: "DROP TABLE legacy_items", status: "OK" },
      {
        index: 1,
        sql: "CREATE TABLE new_items (id TEXT PRIMARY KEY, name TEXT NOT NULL)",
        status: "OK",
      },
      {
        index: 2,
        sql: "INSERT INTO new_items(id, name) SELECT id, name FROM missing_source",
        status: "FAILED",
        error: expect.stringMatching(/no such table: missing_source/),
      },
    ]);
    // No explicit transaction: nothing is open, nothing is rolled back.
    expect(result.transactionOpenAfterError).toBe(false);
    expect(result.transactionOpenAfterRun).toBe(false);
    expect(result.rolledBack).toBe(false);
    expect(result.afterRollback).toBeNull();
    // The committed side effects are still observable after the failure.
    expect(result.before!.rowCounts).toEqual({ legacy_items: 2 });
    expect(result.after!.rowCounts).toEqual({ new_items: 0 });
    expect(result.after!.tables.map((t) => t.name)).toEqual(["new_items"]);
    expect(result.before!.tables.map((t) => t.name)).toEqual([
      "legacy_items",
    ]);
    expect(result.dbDestroyed).toBe(true);
    expect(getLiveDbCount()).toBe(0);
  });

  it("MDD-25 full log: earlier deletes commit, later failure does not undo them", async () => {
    const sqlite3 = await initForTest();
    const spec = getFixtureSpec("MDD-25")!;
    const result = runMigration(sqlite3, spec, spec.migrationSql);

    expect(result.executionStatus).toBe("FAILED");
    expect(result.sqliteError).toMatch(/no such table: audit_log/);
    expect(result.failedStatementIndex).toBe(3);
    expect(
      result.statementLog.map((s) => s.status),
    ).toEqual(["OK", "OK", "OK", "FAILED"]);
    expect(result.transactionOpenAfterError).toBe(false);
    expect(result.rolledBack).toBe(false);
    // Committed: user_001 re-inserted (masks the user loss), its two
    // sessions are gone for good.
    expect(result.before!.rowCounts).toEqual({ sessions: 3, users: 2 });
    expect(result.after!.rowCounts).toEqual({ sessions: 1, users: 2 });
    expect(result.after!.uncommittedPreview).toBe(false);
    expect(result.dbDestroyed).toBe(true);
    expect(getLiveDbCount()).toBe(0);
  });
});

describe("book §12.3: explicit-transaction failure", () => {
  it("book example verbatim: transaction stays open, preview is uncommitted", async () => {
    const sqlite3 = await initForTest();
    const spec = inlineFixture(
      "BOOK-12-3",
      [
        "CREATE TABLE legacy_items (id TEXT PRIMARY KEY, name TEXT NOT NULL);",
        "CREATE TABLE new_items (id TEXT PRIMARY KEY, name TEXT NOT NULL);",
      ].join("\n"),
      [
        "INSERT INTO legacy_items (id, name) VALUES ('item_001', 'Old One');",
        "INSERT INTO legacy_items (id, name) VALUES ('item_002', 'Old Two');",
        "INSERT INTO legacy_items (id, name) VALUES ('item_003', 'Old Three');",
      ].join("\n"),
      { legacy_items: ["id"], new_items: ["id"] },
    );
    const migrationSql = [
      "BEGIN;",
      "DROP TABLE legacy_items;",
      "INSERT INTO new_items(id) SELECT id FROM missing_source;",
    ].join("\n");
    const result = runMigration(sqlite3, spec, migrationSql);

    expect(result.executionStatus).toBe("FAILED");
    expect(result.sqliteError).toMatch(/no such table: missing_source/);
    expect(result.failedStatementIndex).toBe(2);
    expect(
      result.statementLog.map((s) => s.status),
    ).toEqual(["OK", "OK", "FAILED"]);
    // The error leaves the transaction OPEN (book §12.3).
    expect(result.transactionOpenAfterError).toBe(true);
    expect(result.transactionStateAfterError?.autocommit).toBe(0);
    expect(result.transactionStateAfterError?.txnStateName).toBe("WRITE");
    // The after-capture is the UNCOMMITTED preview: legacy_items already
    // dropped inside the transaction.
    expect(result.after!.uncommittedPreview).toBe(true);
    expect(result.after!.rowCounts).toEqual({ new_items: 0 });
    // Cleanup rolls back and the committed state is intact.
    expect(result.rolledBack).toBe(true);
    expect(result.afterRollback).not.toBeNull();
    expect(result.afterRollback!.rowCounts).toEqual({
      legacy_items: 3,
      new_items: 0,
    });
    expect(result.afterRollback!.uncommittedPreview).toBe(false);
    expect(result.dbDestroyed).toBe(true);
    expect(getLiveDbCount()).toBe(0);
  });

  it("MDD-26 full log: failure-time preview vs committed state", async () => {
    const sqlite3 = await initForTest();
    const spec = getFixtureSpec("MDD-26")!;
    const result = runMigration(sqlite3, spec, spec.migrationSql);

    expect(result.executionStatus).toBe("FAILED");
    expect(result.transactionOpenAfterError).toBe(true);
    expect(result.transactionStateAfterError?.txnStateName).toBe("WRITE");
    expect(result.after!.uncommittedPreview).toBe(true);
    expect(result.after!.rowCounts).toEqual({ new_items: 0 });
    expect(result.rolledBack).toBe(true);
    expect(result.afterRollback!.rowCounts).toEqual({ legacy_items: 3 });
    expect(result.dbDestroyed).toBe(true);
    expect(getLiveDbCount()).toBe(0);
  });
});

// --- Genuine mid-run cancellation (T003 legacy item 1) ----------------------
//
// The T003 adapter was too fast to observe a cancel mid-run: a RUN posted
// immediately before CANCEL always completed first. Now the runner
// executes a long query, so the cancel can land while SQL is running.
// The runner runs in a worker thread; the main thread sets a
// SharedArrayBuffer flag 300ms after the run starts. The progress
// handler inside the worker thread reads the flag and interrupts the
// statement. The worker script is generated at test time (not committed)
// so the T006 commit stays within its owned files.

const LONG_SQL =
  "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c WHERE x < 50000000) SELECT COUNT(*) FROM c;";

const CANCEL_WORKER_SOURCE = `
import { parentPort, workerData } from "node:worker_threads";
import { register } from "node:module";
import { pathToFileURL } from "node:url";
// The runner is TypeScript with extensionless relative imports (the
// project convention). Raw Node type-stripping cannot resolve those, so
// a resolve hook retries a failed extensionless import with ".ts".
register(workerData.hooksFile, import.meta.url);
const pkg = await import(pathToFileURL(workerData.sqlitePkgPath).href);
const sqlite3 = await pkg.default({ locateFile: () => workerData.wasmFsPath });
const runner = await import(pathToFileURL(workerData.runnerPath).href);
const spec = {
  fixtureId: "CANCEL-PROBE",
  title: "cross-thread cancel probe",
  family: "transactions",
  schemaSql: "CREATE TABLE t (x INTEGER);",
  seedSql: "",
  migrationSql: "",
  primaryKeys: { t: ["x"] },
  relationshipContracts: [],
  invariants: [],
  expectedExecution: "SUCCEEDED",
  expectedImpact: "NO_KNOWN_DAMAGE",
  expectedWitnessIds: [],
};
parentPort.postMessage({ type: "RUNNING" });
const started = Date.now();
const result = runner.runMigration(sqlite3, spec, workerData.longSql, {
  runId: "cross-thread-cancel",
  timeoutMs: 60000,
  cancelToken: runner.cancelTokenFromBuffer(workerData.sab),
});
parentPort.postMessage({
  type: "RESULT",
  result: { ...result, wallMs: Date.now() - started },
});
`;

/** Resolve hook for the cancel worker: extensionless TS imports → ".ts". */
const CANCEL_WORKER_HOOKS_SOURCE = `
import { pathToFileURL, fileURLToPath } from "node:url";
import { existsSync } from "node:fs";
export async function resolve(specifier, context, nextResolve) {
  try {
    return await nextResolve(specifier, context);
  } catch {
    if (specifier.startsWith(".") && !/\\.[a-zA-Z]+$/.test(specifier)) {
      const parentPath = fileURLToPath(context.parentURL);
      const base = parentPath.slice(0, parentPath.lastIndexOf("/"));
      const candidate = base + "/" + specifier + ".ts";
      if (existsSync(candidate)) {
        return { url: pathToFileURL(candidate).href, shortCircuit: true };
      }
    }
    throw new Error("unresolved " + specifier + " from " + context.parentURL);
  }
}
`;

describe("mid-run cancellation from another thread (T003 legacy item)", () => {
  it(
    "CANCEL during a running query: worker destroyed, run INCOMPLETE",
    async () => {
      const sab = new SharedArrayBuffer(4);
      const flag = new Int32Array(sab);
      const workerPath = join(
        tmpdir(),
        `migrationdrill-cancel-worker-${process.pid}.mjs`,
      );
      const hooksPath = join(
        tmpdir(),
        `migrationdrill-cancel-hooks-${process.pid}.mjs`,
      );
      writeFileSync(workerPath, CANCEL_WORKER_SOURCE, "utf8");
      writeFileSync(hooksPath, CANCEL_WORKER_HOOKS_SOURCE, "utf8");
      const worker = new Worker(workerPath, {
        workerData: {
          sab,
          sqlitePkgPath,
          wasmFsPath,
          runnerPath,
          longSql: LONG_SQL,
          hooksFile: `./migrationdrill-cancel-hooks-${process.pid}.mjs`,
        },
      });
      // The worker's natural exit code, once its 'exit' event has been
      // delivered (null until then). Set by the handler inside the
      // promise below; read by the exit assertion after RESULT.
      let naturalExitCode: number | null = null;
      try {
        const outcome = await new Promise<Record<string, unknown>>(
          (resolve, reject) => {
            const timer = setTimeout(
              () => reject(new Error("cancel test timed out (30s)")),
              30000,
            );
            worker.on("message", (msg: Record<string, unknown>) => {
              if (msg["type"] === "RUNNING") {
                // The long SQL is running NOW: cancel 300ms into it.
                setTimeout(() => {
                  Atomics.store(flag, 0, 1);
                }, 300);
                return;
              }
              if (msg["type"] === "RESULT") {
                clearTimeout(timer);
                resolve(msg["result"] as Record<string, unknown>);
              }
            });
            worker.on("error", (e) => {
              clearTimeout(timer);
              reject(e);
            });
            worker.on("exit", (code) => {
              naturalExitCode = code;
              if (code !== 0) {
                clearTimeout(timer);
                reject(new Error(`cancel worker exited ${code}`));
              }
            });
          },
        );
        expect(outcome["executionStatus"]).toBe("INCOMPLETE");
        expect(outcome["cancelled"]).toBe(true);
        expect(outcome["timedOut"]).toBe(false);
        expect(outcome["incompleteReason"]).toBe("cancelled");
        expect(String(outcome["sqliteError"])).toMatch(/interrupt/i);
        // The query genuinely ran before the interrupt: hundreds of
        // progress-handler invocations, not a cancel-before-start.
        expect(outcome["progressHandlerCalls"] as number).toBeGreaterThan(100);
        // Far quicker than the ~21s the query takes uninterrupted.
        expect(outcome["wallMs"] as number).toBeLessThan(10000);
        expect(outcome["dbDestroyed"]).toBe(true);
        // The worker thread exits on its own after posting the result:
        // the run is recorded INCOMPLETE, not "no damage". Assert on
        // the natural 'exit' event, NOT on worker.terminate()'s return
        // value: terminate() force-kills a still-draining worker and
        // reports exit code 1, so an immediate terminate() after RESULT
        // is a race. Measured on Node v24.22.1 (probe
        // FIX_FR1_09_LOGS/probe-cancel-worker.mjs, 2026-12-07, VM
        // under memory pressure): the worker always exits on its own
        // with code 0 within 5-10ms of RESULT (5/5), while an
        // immediate terminate() returned 0 once and 1 four times in
        // five runs — and terminate() on a provably live worker
        // returns 1 deterministically. A worker that never exits on
        // its own fails here via the 5s timeout instead of hanging.
        const exitCode =
          naturalExitCode ??
          (await new Promise<number>((resolve, reject) => {
            const exitTimer = setTimeout(
              () =>
                reject(
                  new Error(
                    "cancel worker did not exit on its own within 5s",
                  ),
                ),
              5000,
            );
            worker.once("exit", (code) => {
              clearTimeout(exitTimer);
              resolve(code);
            });
          }));
        expect(exitCode).toBe(0);
      } finally {
        await worker.terminate().catch(() => undefined);
        rmSync(workerPath, { force: true });
        rmSync(hooksPath, { force: true });
      }
    },
    30000,
  );
});

// --- Setup-phase timeout labelling (FIX-R2, T013 P2-1) ----------------------
//
// The timeout budget runs from runMigration entry, so it covers the
// fixture setup (schema + seed) and the before-capture as well as
// the migration. A timeout that fires while the setup is still
// running must be reported as a timeout (timedOut=true,
// incompleteReason="timeout"), never as a setup/capture failure
// with timedOut=false.

describe("setup-phase timeout is labelled as a timeout", () => {
  it("slow seed + timeoutMs=1: INCOMPLETE, timedOut=true, reason timeout", async () => {
    const sqlite3 = await initForTest();
    const spec = inlineFixture(
      "SETUP-TIMEOUT",
      "CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT);",
      // 500k recursive-CTE rows: far more than 1ms of work, so the
      // progress handler interrupts the seed INSERT deterministically.
      "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c WHERE x < 500000) " +
        "INSERT INTO t SELECT x, 'v' FROM c;",
      { t: ["id"] },
    );
    const result = runMigration(sqlite3, spec, "SELECT 1;", {
      runId: "setup-timeout",
      timeoutMs: 1,
    });
    expect(result.executionStatus).toBe("INCOMPLETE");
    expect(result.timedOut).toBe(true);
    expect(result.cancelled).toBe(false);
    expect(result.incompleteReason).toBe("timeout");
    expect(result.sqliteError).toMatch(/interrupt/i);
    // The run never reached the before-capture.
    expect(result.before).toBeNull();
    expect(result.durationMs).toBeLessThan(10000);
    expect(result.dbDestroyed).toBe(true);
    expect(getLiveDbCount()).toBe(0);
  }, 30000);
});
