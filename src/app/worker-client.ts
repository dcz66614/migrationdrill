// P041 MigrationDrill — Worker client (T011, src/app/).
//
// Owns the Dedicated Web Worker lifecycle for one rehearsal run:
// spawn, wait for READY, post the frozen RUN request (with the full
// FixtureSpec carried, per protocol.ts), resolve on RESULT. The UI
// never holds a DB handle and never touches the Worker internals.
//
// Cancel: posts CANCEL, terminates the Worker, and resolves
// `{ kind: "cancelled" }` — the caller records the run INCOMPLETE /
// UNPROVABLE (see cancelled-report.ts), never as "no damage". The
// termination is what actually stops a mid-run migration in the
// browser: the Worker's run is synchronous, so it cannot dispatch
// the CANCEL message until the run returns, and the same-thread
// cancel flag inside the Worker (sqlite.worker.ts) can only take
// effect for a CANCEL that lands before the run starts. The CANCEL
// post is best-effort — it lets the Worker abandon a not-yet-started
// run and close itself — not the mechanism that interrupts running
// SQL. (The SharedArrayBuffer token in sql-runner.ts is the Node
// worker_threads path, where another thread can set the flag
// mid-run; it is not used in the browser.) A Worker that dies or
// stays silent past the watchdog resolves `{ kind: "failed", error }`
// for the same fail-closed treatment. No localStorage / IndexedDB is
// used anywhere.

import {
  RUN_LIMITS,
  isRunResponse,
  type RunResponse,
} from "../worker/protocol";
import type { FixtureSpec } from "../core/types";

export type RunOutcome =
  | { kind: "result"; response: RunResponse }
  | { kind: "cancelled" }
  | { kind: "failed"; error: string };

type WorkerMsg =
  | RunResponse
  | { type: "READY"; sqliteVersion: string }
  | { type: "INIT_ERROR"; error: string }
  | { type: "RUN_STATS"; runId: string };

function newRunId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `run-${Date.now()}-${Math.floor(Math.random() * 1e9)}`;
}

export type ActiveRun = {
  runId: string;
  promise: Promise<RunOutcome>;
  cancel: () => void;
  /** SQLite engine version reported by the Worker READY message. */
  sqliteVersion: () => string;
};

/**
 * Start one rehearsal run in a fresh Worker. Exactly one run per
 * Worker; a new run spawns a new Worker.
 */
export function startRun(
  spec: FixtureSpec,
  migrationSql: string,
): ActiveRun {
  const runId = newRunId();
  let version = "";
  let settled = false;
  let worker: Worker | null = null;
  let resolveOutcome: (outcome: RunOutcome) => void = () => undefined;
  let watchdog: ReturnType<typeof setTimeout> | null = null;

  const promise = new Promise<RunOutcome>((resolve) => {
    resolveOutcome = resolve;
  });

  const settle = (outcome: RunOutcome): void => {
    if (settled) return;
    settled = true;
    if (watchdog !== null) clearTimeout(watchdog);
    resolveOutcome(outcome);
  };

  const cleanup = (): void => {
    if (worker !== null) {
      worker.terminate();
      worker = null;
    }
  };

  try {
    worker = new Worker(
      new URL("../worker/sqlite.worker.ts", import.meta.url),
      { type: "module" },
    );
  } catch (e) {
    settle({
      kind: "failed",
      error: e instanceof Error ? e.message : String(e),
    });
    return {
      runId,
      promise,
      cancel: () => settle({ kind: "cancelled" }),
      sqliteVersion: () => version,
    };
  }

  const currentWorker: Worker = worker;
  currentWorker.addEventListener("message", (event: MessageEvent<WorkerMsg>) => {
    const msg = event.data;
    if (msg?.type === "READY") {
      version = msg.sqliteVersion;
      currentWorker.postMessage({
        type: "RUN",
        runId,
        fixtureId: spec.fixtureId,
        spec,
        migrationSql,
        limits: RUN_LIMITS,
      });
      return;
    }
    if (msg?.type === "INIT_ERROR") {
      settle({ kind: "failed", error: `Worker init failed: ${msg.error}` });
      cleanup();
      return;
    }
    if (isRunResponse(msg) && msg.runId === runId) {
      version = msg.sqliteVersion;
      settle({ kind: "result", response: msg });
      cleanup();
    }
  });
  currentWorker.addEventListener("error", (event: ErrorEvent) => {
    settle({
      kind: "failed",
      error: `Worker error: ${event.message}`,
    });
    cleanup();
  });

  // Watchdog: the Worker itself times out at RUN_TIMEOUT_MS (5 s);
  // 30 s here covers READY + assembly + delivery. Silence is a
  // failure, never a clean result.
  watchdog = setTimeout(() => {
    settle({
      kind: "failed",
      error: "Run timed out waiting for the Worker result.",
    });
    cleanup();
  }, 30000);

  return {
    runId,
    promise,
    cancel: () => {
      if (settled) return;
      try {
        currentWorker.postMessage({ type: "CANCEL", runId });
      } catch {
        // Worker may already be gone; termination below still applies.
      }
      cleanup();
      settle({ kind: "cancelled" });
    },
    sqliteVersion: () => version,
  };
}
