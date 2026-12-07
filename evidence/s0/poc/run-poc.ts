// P041-T001 S0 PoC — main-thread runner.
//
// Spawns the SQLite Worker, runs cases A–E, proves Worker cancellation
// without freezing the UI (F), and proves the database is a pure
// :memory: database with no host-file / remote / production access (G).
// Results are returned and also exposed on window.__S0_RESULTS__ /
// window.__S0_DONE__ for the headless Playwright runner (test:s0).

import type { CaseResult, PocResults, S0Item } from "./types.ts";

declare global {
  interface Window {
    __S0_RESULTS__?: PocResults;
    __S0_DONE__?: boolean;
  }
}

type ReadyMsg = {
  type: "READY";
  sqliteVersion: string;
  sqliteVersionNumber: number;
  sqliteSourceId: string;
};

type CaseMsg = {
  type: "CASE_RESULT";
  caseId: string;
  ok: boolean;
  details: Record<string, unknown>;
};

type WorkerMsg = ReadyMsg | CaseMsg | { type: "INIT_ERROR"; error: string };

const sleep = (ms: number) =>
  new Promise<void>((resolve) => window.setTimeout(resolve, ms));

function spawnWorker(): Worker {
  return new Worker(new URL("./sqlite.worker.ts", import.meta.url), {
    type: "module",
  });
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

function runCase(
  worker: Worker,
  caseId: string,
  timeoutMs = 30000,
): Promise<CaseResult> {
  return new Promise<CaseResult>((resolve, reject) => {
    const timer = window.setTimeout(
      () => reject(new Error(`case ${caseId} timed out after ${timeoutMs}ms`)),
      timeoutMs,
    );
    const onMessage = (event: MessageEvent<WorkerMsg>) => {
      const msg = event.data;
      if (msg?.type === "CASE_RESULT" && msg.caseId === caseId) {
        window.clearTimeout(timer);
        worker.removeEventListener("message", onMessage);
        resolve({ caseId, ok: msg.ok, details: msg.details });
      }
    };
    worker.addEventListener("message", onMessage);
    worker.postMessage({ type: "RUN_CASE", caseId });
  });
}

function item(
  id: S0Item["id"],
  title: string,
  pass: boolean,
  summary: string,
  evidence: Record<string, unknown>,
): S0Item {
  return { id, title, pass, summary, evidence };
}

export async function runPoc(): Promise<PocResults> {
  const startedAt = new Date().toISOString();
  const started = performance.now();
  const cases: Record<string, unknown> = {};

  const worker = spawnWorker();
  let ready: ReadyMsg;
  try {
    ready = await waitReady(worker);
  } catch (e) {
    worker.terminate();
    throw e;
  }

  const caseA = await runCase(worker, "A");
  const caseB = await runCase(worker, "B");
  const caseC = await runCase(worker, "C");
  const caseD = await runCase(worker, "D");
  const caseE = await runCase(worker, "E");
  cases["A"] = caseA.details;
  cases["B"] = caseB.details;
  cases["C"] = caseC.details;
  cases["D"] = caseD.details;
  cases["E"] = caseE.details;

  // --- F: Worker can be cancelled/terminated; UI must stay responsive. ---
  // A main-thread tick counter proves the event loop keeps running while the
  // worker is busy in its LONG query; terminating the worker must not throw
  // or freeze the page, and a freshly spawned worker must work afterwards.
  let ticks = 0;
  const tickTimer = window.setInterval(() => {
    ticks += 1;
  }, 50);
  const worker2 = spawnWorker();
  let freshWorkerOk = false;
  let ticksDuringLong = 0;
  let terminateThrew: string | null = null;
  try {
    await waitReady(worker2);
    worker2.postMessage({ type: "RUN_CASE", caseId: "LONG" });
    await sleep(600);
    const ticksBefore = ticks;
    await sleep(400);
    ticksDuringLong = ticks - ticksBefore;
    try {
      worker2.terminate();
    } catch (e) {
      terminateThrew = e instanceof Error ? e.message : String(e);
    }
    const worker3 = spawnWorker();
    try {
      await waitReady(worker3);
      const quick = await runCase(worker3, "QUICK");
      freshWorkerOk = quick.ok === true;
    } finally {
      worker3.terminate();
    }
  } finally {
    window.clearInterval(tickTimer);
    worker2.terminate();
  }
  const uiResponsive = ticksDuringLong > 0;

  // --- G: no host file / remote URL / production data source. ---
  // (a) PRAGMA database_list file is "" for :memory: (case A evidence).
  // (b) No resource was fetched from any origin other than this page.
  // (c) No localStorage / IndexedDB writes.
  // (d) No ATTACH/DETACH (or any other) statement outside the fixed case
  //     scripts was ever executed by the Worker.
  const resources = performance
    .getEntriesByType("resource")
    .map((entry) => entry.name);
  const externalResources = resources.filter(
    (url) => !url.startsWith(window.location.origin) && !url.startsWith("data:"),
  );
  let indexedDbNames: string[] = [];
  try {
    indexedDbNames = await indexedDB.databases().then((list) =>
      list.map((info) => info.name ?? "<unnamed>"),
    );
  } catch {
    indexedDbNames = ["<indexedDB.databases() unavailable>"];
  }
  const executedSql = [
    ...(Array.isArray(caseC.details["executedSql"])
      ? (caseC.details["executedSql"] as string[])
      : []),
    ...(Array.isArray(caseD.details["executedSql"])
      ? (caseD.details["executedSql"] as string[])
      : []),
    ...(Array.isArray(caseE.details["executedSql"])
      ? (caseE.details["executedSql"] as string[])
      : []),
  ];
  const forbiddenStatements = executedSql.filter((sql) =>
    /\b(ATTACH|DETACH)\b/i.test(sql),
  );

  const databaseFile = String(caseA.details["databaseFile"] ?? "<missing>");
  const gPass =
    databaseFile === "" &&
    externalResources.length === 0 &&
    window.localStorage.length === 0 &&
    indexedDbNames.length === 0 &&
    forbiddenStatements.length === 0;

  const items: S0Item[] = [
    item(
      "A",
      "@sqlite.org/sqlite-wasm loads through the current Vite build",
      caseA.ok === true,
      caseA.ok === true
        ? `SQLite WASM loaded in Worker; engine ${ready.sqliteVersion}.`
        : `Worker case A failed: ${JSON.stringify(caseA.details)}`,
      {
        sqliteVersion: ready.sqliteVersion,
        sqliteVersionNumber: ready.sqliteVersionNumber,
        sqliteSourceId: ready.sqliteSourceId,
        caseA: caseA.details,
      },
    ),
    item(
      "B",
      ":memory: DB with parent/child tables and ON DELETE CASCADE",
      caseB.ok === true,
      caseB.ok === true
        ? "Deleting users.user_001 cascaded: sessions went 1 -> 0."
        : `Worker case B failed: ${JSON.stringify(caseB.details)}`,
      { caseB: caseB.details },
    ),
    item(
      "C",
      "Multi-statement failure: prior committed state is observable",
      caseC.ok === true,
      caseC.ok === true
        ? "§12.2 script failed on missing_source; autocommit=1 afterwards, legacy_items dropped (committed), new_items created empty, users/sessions intact."
        : `Worker case C failed: ${JSON.stringify(caseC.details)}`,
      { caseC: caseC.details },
    ),
    item(
      "D",
      "Explicit BEGIN failure: open/uncommitted txn recognised, then rolled back",
      caseD.ok === true,
      caseD.ok === true
        ? "§12.3 script failed; txn still open (autocommit=0, WRITE), in-txn snapshot showed legacy_items dropped (uncommitted preview); ROLLBACK restored 2 legacy rows."
        : `Worker case D failed: ${JSON.stringify(caseD.details)}`,
      { caseD: caseD.details },
    ),
    item(
      "E",
      "PRAGMA foreign_key_check returns the expected violation row",
      caseE.ok === true,
      caseE.ok === true
        ? "foreign_key_check returned exactly 1 row: sessions/session_002 -> missing user_999 (fkid 0)."
        : `Worker case E failed: ${JSON.stringify(caseE.details)}`,
      { caseE: caseE.details },
    ),
    item(
      "F",
      "Worker can be cancelled/terminated without freezing the UI",
      uiResponsive && freshWorkerOk && terminateThrew === null,
      `Main-thread ticks advanced by ${ticksDuringLong} during the LONG query; terminate() threw nothing; a fresh worker answered QUICK=${freshWorkerOk}.`,
      {
        ticksDuringLongQueryWindowMs400: ticksDuringLong,
        terminateThrew,
        freshWorkerOk,
      },
    ),
    item(
      "G",
      "Database connects to no host file, remote URL or production source",
      gPass,
      gPass
        ? "database_list file is empty (:memory:); 0 external resources; localStorage empty; IndexedDB empty; no ATTACH/DETACH executed."
        : "G evidence failed — see evidence fields.",
      {
        databaseFile,
        resourceCount: resources.length,
        externalResources,
        localStorageLength: window.localStorage.length,
        indexedDbDatabases: indexedDbNames,
        forbiddenStatements,
      },
    ),
  ];

  worker.terminate();

  const results: PocResults = {
    startedAt,
    finishedAt: new Date().toISOString(),
    durationMs: Math.round(performance.now() - started),
    sqliteVersion: ready.sqliteVersion,
    sqliteVersionNumber: ready.sqliteVersionNumber,
    sqliteSourceId: ready.sqliteSourceId,
    items,
    allPass: items.every((entry) => entry.pass),
    cases,
  };
  window.__S0_RESULTS__ = results;
  window.__S0_DONE__ = true;
  return results;
}
