// P041-T001 S0 PoC Worker.
//
// Runs the official @sqlite.org/sqlite-wasm build inside a Dedicated Web
// Worker, on :memory: databases only. No file, network or production
// access: the only SQL ever executed here is the fixed setup / case
// scripts imported below (setup.sql, case-partial-failure.sql,
// case-explicit-txn-failure.sql, case-fk-check-setup.sql).
//
// Cases:
//   A — module load + engine version (+ :memory: database_list proof, used by G)
//   B — parent/child + ON DELETE CASCADE
//   C — partial failure, no explicit transaction (PROJECT_BOOK.md §12.2)
//   D — failure inside an explicit transaction (PROJECT_BOOK.md §12.3)
//   E — PRAGMA foreign_key_check returns the expected violation row
//   QUICK — liveness probe (SELECT 1) for a freshly spawned worker
//   LONG — intentionally long query, used by the main thread to prove the
//          Worker can be terminated without freezing the UI (case F)

import sqlite3InitModule, {
  type Sqlite3Static,
  type Database,
  type SqlValue,
} from "@sqlite.org/sqlite-wasm";
import wasmUrl from "@sqlite.org/sqlite-wasm/sqlite3.wasm?url";
import setupSql from "../setup.sql?raw";
import partialFailureSql from "../case-partial-failure.sql?raw";
import explicitTxnSql from "../case-explicit-txn-failure.sql?raw";
import fkSetupSql from "../case-fk-check-setup.sql?raw";

type WorkerRequest = {
  type: "RUN_CASE";
  caseId: "A" | "B" | "C" | "D" | "E" | "QUICK" | "LONG";
};

type TxnState = {
  autocommit: number;
  txnState: number;
  txnStateName: string;
};

const TXN_STATE_NAMES: Record<number, string> = {
  0: "NONE",
  1: "READ",
  2: "WRITE",
};

function txnStateOf(sqlite3: Sqlite3Static, db: Database): TxnState {
  const ptr = db.pointer;
  if (ptr === undefined) throw new Error("db.pointer is undefined");
  const autocommit = sqlite3.capi.sqlite3_get_autocommit(ptr);
  const txnState = sqlite3.capi.sqlite3_txn_state(ptr, "main");
  return {
    autocommit,
    txnState,
    txnStateName: TXN_STATE_NAMES[txnState] ?? `UNKNOWN(${txnState})`,
  };
}

function tableNames(db: Database): string[] {
  return db
    .selectObjects(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .map((row) => String(row["name"]));
}

function countRows(db: Database, table: string): number {
  const v: SqlValue | undefined = db.selectValue(
    `SELECT COUNT(*) FROM "${table}"`,
  );
  return Number(v);
}

function databaseFile(db: Database): string {
  const rows = db.selectObjects("PRAGMA database_list");
  const main = rows.find((row) => row["name"] === "main");
  return String(main?.["file"] ?? "<missing>");
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

async function runCase(
  sqlite3: Sqlite3Static,
  caseId: WorkerRequest["caseId"],
): Promise<Record<string, unknown>> {
  switch (caseId) {
    case "A": {
      const db = new sqlite3.oo1.DB(":memory:");
      try {
        const libVersion = sqlite3.capi.sqlite3_libversion();
        const file = databaseFile(db);
        return {
          sqliteVersion: sqlite3.version.libVersion,
          sqliteVersionNumber: sqlite3.version.libVersionNumber,
          sqliteSourceId: sqlite3.version.sourceId,
          libVersionFromCapi: libVersion,
          libVersionMatches: libVersion === sqlite3.version.libVersion,
          databaseFile: file,
          isMemoryDb: file === "",
          ok:
            sqlite3.version.libVersion.length > 0 &&
            libVersion === sqlite3.version.libVersion &&
            file === "",
        };
      } finally {
        db.close();
      }
    }

    case "B": {
      const db = new sqlite3.oo1.DB(":memory:");
      try {
        db.exec(setupSql);
        const fk = db.selectObjects("PRAGMA foreign_key_list(sessions)");
        const onDeleteCascade = fk.some(
          (row) => String(row["on_delete"]).toUpperCase() === "CASCADE",
        );
        const usersBefore = countRows(db, "users");
        const sessionsBefore = countRows(db, "sessions");
        db.exec("DELETE FROM users WHERE id = 'user_001';");
        const usersAfter = countRows(db, "users");
        const sessionsAfter = countRows(db, "sessions");
        return {
          fkOnDeleteCascade: onDeleteCascade,
          fkList: fk,
          usersBefore,
          sessionsBefore,
          usersAfter,
          sessionsAfter,
          ok:
            onDeleteCascade &&
            usersBefore === 1 &&
            sessionsBefore === 1 &&
            usersAfter === 0 &&
            sessionsAfter === 0,
        };
      } finally {
        db.close();
      }
    }

    case "C": {
      const db = new sqlite3.oo1.DB(":memory:");
      try {
        db.exec(setupSql);
        const tablesBefore = tableNames(db);
        const legacyBefore = countRows(db, "legacy_items");
        let error: string | null = null;
        try {
          db.exec(partialFailureSql);
        } catch (e) {
          error = errorMessage(e);
        }
        // Evidence is collected on the SAME connection, BEFORE any cleanup.
        const afterTxn = txnStateOf(sqlite3, db);
        const tablesAfter = tableNames(db);
        const legacyExists = tablesAfter.includes("legacy_items");
        const newItemsExists = tablesAfter.includes("new_items");
        const newItemsCount = newItemsExists ? countRows(db, "new_items") : -1;
        const usersAfter = countRows(db, "users");
        const sessionsAfter = countRows(db, "sessions");
        return {
          error,
          errorMentionsMissingSource: (error ?? "").includes("missing_source"),
          tablesBefore,
          tablesAfter,
          legacyBefore,
          legacyExistsAfterError: legacyExists,
          newItemsExistsAfterError: newItemsExists,
          newItemsCountAfterError: newItemsCount,
          usersAfter,
          sessionsAfter,
          txnAfterError: afterTxn,
          // Autocommit (1) after the error proves each prior statement was
          // committed on its own: DROP + CREATE survived the failure.
          priorStatementsCommitted: afterTxn.autocommit === 1,
          executedSql: [setupSql, partialFailureSql],
          ok:
            error !== null &&
            (error ?? "").includes("missing_source") &&
            afterTxn.autocommit === 1 &&
            !legacyExists &&
            newItemsExists &&
            newItemsCount === 0 &&
            usersAfter === 1 &&
            sessionsAfter === 1,
        };
      } finally {
        db.close();
      }
    }

    case "D": {
      const db = new sqlite3.oo1.DB(":memory:");
      try {
        db.exec(setupSql);
        let error: string | null = null;
        try {
          db.exec(explicitTxnSql);
        } catch (e) {
          error = errorMessage(e);
        }
        // NOTE on the error text: SQLite resolves the INSERT target table
        // first, so this script fails with "no such table: new_items"
        // (new_items was never created), not "no such table:
        // missing_source". Either missing table proves the same point: the
        // statement failed while the transaction stayed open. The native
        // sqlite3 CLI reports the identical error (see
        // evidence/s0/logs/sqlite3-cli-crosscheck.log).
        const missingTableError =
          error !== null && /no such table: (new_items|missing_source)/.test(error);
        const txnAfterError = txnStateOf(sqlite3, db);
        const tablesInTxn = tableNames(db);
        const legacyVisibleInTxn = tablesInTxn.includes("legacy_items");
        const newItemsVisibleInTxn = tablesInTxn.includes("new_items");
        const transactionOpenAfterError =
          txnAfterError.autocommit === 0 && txnAfterError.txnState === 2;
        // Now clean up: roll back and verify the pre-transaction state returns.
        db.exec("ROLLBACK;");
        const txnAfterRollback = txnStateOf(sqlite3, db);
        const tablesAfterRollback = tableNames(db);
        const legacyAfterRollback = tablesAfterRollback.includes("legacy_items")
          ? countRows(db, "legacy_items")
          : -1;
        return {
          error,
          errorMentionsMissingSource: (error ?? "").includes("missing_source"),
          errorIsMissingTableError: missingTableError,
          txnAfterError,
          transactionOpenAfterError,
          // In-transaction snapshot on the same connection: the DROP is
          // visible but NOT committed (uncommitted_preview).
          tablesVisibleInTxn: tablesInTxn,
          legacyVisibleInTxn,
          newItemsVisibleInTxn,
          uncommittedPreview: transactionOpenAfterError && !legacyVisibleInTxn,
          txnAfterRollback,
          tablesAfterRollback,
          legacyCountAfterRollback: legacyAfterRollback,
          rollbackRestoredLegacy: legacyAfterRollback === 2,
          executedSql: [setupSql, explicitTxnSql, "ROLLBACK;"],
          ok:
            error !== null &&
            missingTableError &&
            transactionOpenAfterError &&
            !legacyVisibleInTxn &&
            !newItemsVisibleInTxn &&
            txnAfterRollback.autocommit === 1 &&
            legacyAfterRollback === 2,
        };
      } finally {
        db.close();
      }
    }

    case "E": {
      const db = new sqlite3.oo1.DB(":memory:");
      try {
        db.exec(fkSetupSql);
        db.exec("PRAGMA foreign_keys = ON;");
        const fkOn = db.selectValue("PRAGMA foreign_keys");
        const violations = db.selectObjects("PRAGMA foreign_key_check;");
        const scoped = db.selectObjects("PRAGMA foreign_key_check(sessions);");
        let violatingRow: Record<string, SqlValue> | null = null;
        if (violations.length === 1) {
          const rowid = violations[0]["rowid"];
          const rows = db.selectObjects(
            `SELECT rowid AS rowid, id, user_id FROM sessions WHERE rowid = ${String(rowid)}`,
          );
          violatingRow = rows[0] ?? null;
        }
        return {
          foreignKeysOn: Number(fkOn) === 1,
          violationCount: violations.length,
          violations,
          scopedViolationCount: scoped.length,
          violatingRow,
          expectedOrphan:
            violatingRow?.["id"] === "session_002" &&
            violatingRow?.["user_id"] === "user_999",
          executedSql: [fkSetupSql, "PRAGMA foreign_keys = ON;"],
          ok:
            Number(fkOn) === 1 &&
            violations.length === 1 &&
            String(violations[0]["table"]) === "sessions" &&
            Number(violations[0]["fkid"]) === 0 &&
            scoped.length === 1 &&
            violatingRow?.["id"] === "session_002" &&
            violatingRow?.["user_id"] === "user_999",
        };
      } finally {
        db.close();
      }
    }

    case "QUICK": {
      const db = new sqlite3.oo1.DB(":memory:");
      try {
        const one = db.selectValue("SELECT 1 AS one");
        return { one: Number(one), ok: Number(one) === 1 };
      } finally {
        db.close();
      }
    }

    case "LONG": {
      const db = new sqlite3.oo1.DB(":memory:");
      try {
        // Deliberately long-running: the main thread terminates this worker
        // mid-query to prove cancellation works (case F). Never returns
        // under normal test timing.
        const n = db.selectValue(
          "WITH RECURSIVE cnt(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM cnt WHERE x < 500000000) SELECT COUNT(*) FROM cnt;",
        );
        return { count: Number(n), ok: false };
      } finally {
        db.close();
      }
    }
  }
}

async function main(): Promise<void> {
  // The declared init() signature intentionally omits parameters; at runtime
  // Emscripten accepts locateFile. Vite emits sqlite3.wasm as a hashed
  // asset, so the default locateFile ("sqlite3.wasm") would 404 — point it
  // at the bundled asset URL instead.
  const init = sqlite3InitModule as unknown as (opts: {
    locateFile: (path: string) => string;
  }) => Promise<Sqlite3Static>;
  let sqlite3: Sqlite3Static;
  try {
    sqlite3 = await init({ locateFile: () => wasmUrl });
  } catch (e) {
    self.postMessage({ type: "INIT_ERROR", error: errorMessage(e) });
    return;
  }
  self.postMessage({
    type: "READY",
    sqliteVersion: sqlite3.version.libVersion,
    sqliteVersionNumber: sqlite3.version.libVersionNumber,
    sqliteSourceId: sqlite3.version.sourceId,
  });
  self.onmessage = (event: MessageEvent<WorkerRequest>) => {
    const msg = event.data;
    if (msg?.type !== "RUN_CASE") return;
    runCase(sqlite3, msg.caseId)
      .then((details) => {
        self.postMessage({
          type: "CASE_RESULT",
          caseId: msg.caseId,
          ok: details["ok"] === true,
          details,
        });
      })
      .catch((e: unknown) => {
        self.postMessage({
          type: "CASE_RESULT",
          caseId: msg.caseId,
          ok: false,
          details: { error: errorMessage(e) },
        });
      });
  };
}

void main();
