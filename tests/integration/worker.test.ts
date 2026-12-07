// P041-T003 — Worker adapter tests (vitest, node environment).
//
// Runs the REAL adapter code against the REAL SQLite WASM module: no
// mocks, no stubs. initSqlite() loads the actual @sqlite.org/sqlite-wasm
// build (same pinned dependency the browser Worker uses); db-factory
// opens real :memory: databases. The browser-side Worker behaviour
// (message protocol, cancel, no-persistence) is covered by the Playwright
// harness in run-worker-tests.mjs; this file covers the adapter modules
// directly.
//
// Vitest note: the test passes an explicit filesystem locateFile to
// initSqlite (see sqlite-bootstrap.ts InitSqliteOptions) because vitest's
// `?url` transform returns a dev-server-rooted path that the Emscripten
// Node loader cannot open. The default `?url` path is exercised instead
// by the Playwright browser harness.
//
// Expected engine version is the T001-measured 3.54.1 (libVersionNumber
// 3054001); any other version fails the suite and must be recorded.

import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import {
  EXPECTED_SQLITE_VERSION,
  EXPECTED_SQLITE_VERSION_NUMBER,
  initSqlite,
  libVersionMatches,
  sqliteVersionOf,
} from "../../src/worker/sqlite-bootstrap";
import {
  assertSqlWithinLimit,
  createMemoryDb,
  destroyDb,
  getLiveDbCount,
  readTransactionState,
  verifyFreshDb,
} from "../../src/worker/db-factory";
import { MAX_SQL_BYTES } from "../../src/core/types";

// Real filesystem path of the pinned WASM file (package exports
// "./sqlite3.wasm" -> "./dist/sqlite3.wasm").
const wasmFsPath = createRequire(import.meta.url).resolve(
  "@sqlite.org/sqlite-wasm/sqlite3.wasm",
);

/** First-call init with the vitest locateFile override (cached after). */
function initForTest() {
  return initSqlite({ locateFile: () => wasmFsPath });
}

describe("sqlite-bootstrap (real WASM init)", () => {
  it("initialises and reports the T001-measured engine version", async () => {
    const sqlite3 = await initForTest();
    const info = sqliteVersionOf(sqlite3);
    expect(info.libVersion).toBe(EXPECTED_SQLITE_VERSION);
    expect(info.libVersionNumber).toBe(EXPECTED_SQLITE_VERSION_NUMBER);
    expect(info.sourceId.length).toBeGreaterThan(0);
    expect(libVersionMatches(sqlite3)).toBe(true);
  });

  it("caches the init: a second call returns the same instance", async () => {
    const a = await initForTest();
    const b = await initForTest();
    expect(b).toBe(a);
  });
});

describe("db-factory (real :memory: databases)", () => {
  it("creates a pure :memory: database with autocommit on", async () => {
    const sqlite3 = await initForTest();
    const handle = createMemoryDb(sqlite3);
    try {
      const file = handle.db.selectValue("PRAGMA database_list");
      expect(file).toBeDefined();
      const rows = handle.db.selectObjects("PRAGMA database_list");
      const main = rows.find((row) => row["name"] === "main");
      expect(String(main?.["file"] ?? "<missing>")).toBe("");
      const txn = readTransactionState(sqlite3, handle);
      expect(txn.autocommit).toBe(1);
      expect(txn.txnState).toBe(0);
      expect(txn.txnStateName).toBe("NONE");
    } finally {
      destroyDb(handle);
    }
    expect(getLiveDbCount()).toBe(0);
  });

  it("proves freshness: probe table absent, then present with marker", async () => {
    const sqlite3 = await initForTest();
    const handle = createMemoryDb(sqlite3);
    try {
      verifyFreshDb(handle);
      const marker = handle.db.selectValue(
        `SELECT marker FROM __migrationdrill_probe WHERE marker='fresh-${handle.instanceId}'`,
      );
      expect(marker).toBe(`fresh-${handle.instanceId}`);
      // A second freshness proof on the SAME database must fail: the
      // probe table is already there, so the DB is no longer fresh.
      expect(() => verifyFreshDb(handle)).toThrow(/not fresh/);
    } finally {
      destroyDb(handle);
    }
  });

  it("destroy closes the handle and is idempotent", async () => {
    const sqlite3 = await initForTest();
    const handle = createMemoryDb(sqlite3);
    expect(handle.destroyed).toBe(false);
    expect(getLiveDbCount()).toBe(1);
    destroyDb(handle);
    expect(handle.destroyed).toBe(true);
    expect(getLiveDbCount()).toBe(0);
    expect(() => handle.db.exec("SELECT 1")).toThrow();
    expect(() => destroyDb(handle)).not.toThrow();
    expect(getLiveDbCount()).toBe(0);
  });

  it("reads explicit-transaction state (T001-verified capi calls)", async () => {
    const sqlite3 = await initForTest();
    const handle = createMemoryDb(sqlite3);
    try {
      handle.db.exec("BEGIN;");
      // Bare BEGIN starts a deferred transaction: autocommit is off, but
      // no statement has run yet, so sqlite3_txn_state is still NONE.
      const begun = readTransactionState(sqlite3, handle);
      expect(begun.autocommit).toBe(0);
      expect(begun.txnState).toBe(0);
      expect(begun.txnStateName).toBe("NONE");
      // A write inside the transaction moves it to WRITE — this is the
      // state T001 case D observed after the DROP inside BEGIN.
      handle.db.exec("CREATE TABLE t (x TEXT);");
      const inTxn = readTransactionState(sqlite3, handle);
      expect(inTxn.autocommit).toBe(0);
      expect(inTxn.txnState).toBe(2);
      expect(inTxn.txnStateName).toBe("WRITE");
      handle.db.exec("ROLLBACK;");
      const after = readTransactionState(sqlite3, handle);
      expect(after.autocommit).toBe(1);
      expect(after.txnState).toBe(0);
    } finally {
      destroyDb(handle);
    }
  });

  it("10 consecutive init/destroy cycles: ids increase, zero live DBs left", async () => {
    const sqlite3 = await initForTest();
    const ids: number[] = [];
    for (let i = 0; i < 10; i += 1) {
      const handle = createMemoryDb(sqlite3);
      verifyFreshDb(handle);
      ids.push(handle.instanceId);
      destroyDb(handle);
      expect(getLiveDbCount()).toBe(0);
    }
    for (let i = 1; i < ids.length; i += 1) {
      expect(ids[i]).toBeGreaterThan(ids[i - 1]);
    }
    expect(ids).toHaveLength(10);
  });

  it("enforces the 256 KiB SQL limit at the byte boundary", () => {
    expect(() =>
      assertSqlWithinLimit("x".repeat(MAX_SQL_BYTES)),
    ).not.toThrow();
    expect(() =>
      assertSqlWithinLimit("x".repeat(MAX_SQL_BYTES + 1)),
    ).toThrow(/over the 262144 byte limit/);
    // Multibyte characters count as their UTF-8 bytes, not code units.
    expect(() =>
      assertSqlWithinLimit("é".repeat(MAX_SQL_BYTES / 2)),
    ).not.toThrow();
    expect(() =>
      assertSqlWithinLimit("é".repeat(MAX_SQL_BYTES / 2 + 1)),
    ).toThrow(/over the 262144 byte limit/);
  });
});
