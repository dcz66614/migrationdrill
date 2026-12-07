// P041 MigrationDrill — in-memory database factory (T003).
//
// One run = one fresh `:memory:` database, destroyed when the run ends.
// No file database is ever opened: creation is fail-closed on
// `PRAGMA database_list` reporting a non-empty file for the `main`
// connection. No localStorage / IndexedDB / disk write happens here.
//
// Transaction-state reading reuses the T001-verified capi calls
// (`sqlite3_get_autocommit` / `sqlite3_txn_state`); a freshly created
// database must read autocommit=1 / txn NONE, and any deviation is a
// failure, never silently accepted.

import { MAX_SQL_BYTES } from "../core/types";
import type { Database, Sqlite3Static, SqlValue } from "@sqlite.org/sqlite-wasm";

/** Transaction state of one connection (T001 PoC `txnStateOf`). */
export type TxnState = {
  autocommit: number;
  txnState: number;
  txnStateName: string;
};

const TXN_STATE_NAMES: Record<number, string> = {
  0: "NONE",
  1: "READ",
  2: "WRITE",
};

/**
 * A managed `:memory:` database. `instanceId` is a per-module monotonic
 * counter: two runs never share an id, which is how the Worker proves each
 * run got a fresh database. `destroyed` flips true once `destroyDb` has
 * closed the connection; the underlying handle must not be used afterwards.
 */
export type ManagedDb = {
  db: Database;
  instanceId: number;
  destroyed: boolean;
};

let instanceCounter = 0;
let liveCount = 0;

/** Number of databases currently open (created but not yet destroyed). */
export function getLiveDbCount(): number {
  return liveCount;
}

/**
 * Create a fresh `:memory:` database. Fail-closed: throws unless
 * `PRAGMA database_list` proves the `main` connection has no file.
 */
export function createMemoryDb(sqlite3: Sqlite3Static): ManagedDb {
  const db = new sqlite3.oo1.DB(":memory:");
  try {
    const rows = db.selectObjects("PRAGMA database_list");
    const main = rows.find((row) => row["name"] === "main");
    const file = String(main?.["file"] ?? "<missing>");
    if (file !== "") {
      throw new Error(
        `refusing non-memory database: database_list file is ${JSON.stringify(file)}`,
      );
    }
  } catch (e) {
    db.close();
    throw e;
  }
  instanceCounter += 1;
  liveCount += 1;
  return { db, instanceId: instanceCounter, destroyed: false };
}

/**
 * Destroy a managed database. Idempotent: destroying an already-destroyed
 * handle is a no-op, so `finally` cleanup can call it unconditionally.
 * After this returns, the underlying handle must not be used.
 */
export function destroyDb(handle: ManagedDb): void {
  if (handle.destroyed) return;
  handle.destroyed = true;
  liveCount -= 1;
  try {
    handle.db.close();
  } catch {
    // Close is best-effort once the handle is marked destroyed; the
    // database is unreachable afterwards either way.
  }
}

/**
 * Read the transaction state of a managed database via the T001-verified
 * capi calls. `db.pointer` is undefined only for a closed handle, which is
 * a caller error.
 */
export function readTransactionState(
  sqlite3: Sqlite3Static,
  handle: ManagedDb,
): TxnState {
  if (handle.destroyed) {
    throw new Error("readTransactionState on a destroyed database");
  }
  const ptr = handle.db.pointer;
  if (ptr === undefined) throw new Error("db.pointer is undefined");
  const autocommit = sqlite3.capi.sqlite3_get_autocommit(ptr);
  const txnState = sqlite3.capi.sqlite3_txn_state(ptr, "main");
  return {
    autocommit,
    txnState,
    txnStateName: TXN_STATE_NAMES[txnState] ?? `UNKNOWN(${txnState})`,
  };
}

/**
 * Freshness proof for a newly created database. The internal probe table
 * must be absent (a reused database would still carry it), then it is
 * created with a marker row and read back. Any failure throws: a run that
 * cannot prove its database is fresh must not proceed.
 *
 * The probe table name is reserved to the adapter; it is never user SQL
 * and is never part of a fixture schema.
 */
export const PROBE_TABLE = "__migrationdrill_probe" as const;

export function verifyFreshDb(handle: ManagedDb): void {
  if (handle.destroyed) {
    throw new Error("verifyFreshDb on a destroyed database");
  }
  const db = handle.db;
  const existing: SqlValue | undefined = db.selectValue(
    `SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='${PROBE_TABLE}'`,
  );
  if (Number(existing) !== 0) {
    throw new Error(
      `database #${handle.instanceId} is not fresh: probe table already present`,
    );
  }
  db.exec(
    `CREATE TABLE ${PROBE_TABLE} (marker TEXT PRIMARY KEY); ` +
      `INSERT INTO ${PROBE_TABLE}(marker) VALUES ('fresh-${handle.instanceId}');`,
  );
  const marker: SqlValue | undefined = db.selectValue(
    `SELECT marker FROM ${PROBE_TABLE} WHERE marker='fresh-${handle.instanceId}'`,
  );
  if (marker !== `fresh-${handle.instanceId}`) {
    throw new Error(
      `database #${handle.instanceId} failed its freshness probe read-back`,
    );
  }
}

/** Enforce the frozen SQL size limit (types.ts MAX_SQL_BYTES = 262144). */
export function assertSqlWithinLimit(migrationSql: string): void {
  const bytes = new TextEncoder().encode(migrationSql).length;
  if (bytes > MAX_SQL_BYTES) {
    throw new Error(
      `migration SQL is ${bytes} bytes, over the ${MAX_SQL_BYTES} byte limit`,
    );
  }
}
