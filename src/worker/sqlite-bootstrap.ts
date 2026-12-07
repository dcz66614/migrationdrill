// P041 MigrationDrill — SQLite WASM bootstrap (T003).
//
// Single place that initialises the official @sqlite.org/sqlite-wasm build.
// Single-threaded build: no COOP/COEP headers, no SharedArrayBuffer.
// The locateFile pattern is the T001-verified one: Vite emits sqlite3.wasm
// as a hashed asset, so the Emscripten default ("sqlite3.wasm") would 404;
// point it at the bundled asset URL instead.
//
// The module init is cached: one Worker (or one Node/vitest process) loads
// the WASM module once, and every later caller shares the same promise.
// No third-party SQLite fork is used anywhere in this product.
//
// Product bans (PROJECT_BOOK.md §9.2, §13.1) honoured here by construction:
// this module performs no network request, writes no localStorage /
// IndexedDB, and never touches the host filesystem.

import sqlite3InitModule, {
  type Sqlite3Static,
} from "@sqlite.org/sqlite-wasm";
import wasmUrl from "@sqlite.org/sqlite-wasm/sqlite3.wasm?url";

/**
 * SQLite engine version measured by the T001 S0 PoC
 * (evidence/s0/logs/s0-results.json: libVersion 3.54.1, libVersionNumber
 * 3054001). The adapter test asserts the live engine reports exactly this;
 * if the pinned dependency ever reports something else, the test fails and
 * the measured version must be recorded instead of silently accepted.
 */
export const EXPECTED_SQLITE_VERSION = "3.54.1" as const;
export const EXPECTED_SQLITE_VERSION_NUMBER = 3054001 as const;

/** Engine version facts reported by a live SQLite WASM instance. */
export type SqliteVersionInfo = {
  libVersion: string;
  libVersionNumber: number;
  sourceId: string;
};

let initPromise: Promise<Sqlite3Static> | null = null;

/**
 * Options for `initSqlite`. `locateFile` is a test-only override: vitest's
 * `?url` transform returns a dev-server-rooted path
 * (`/node_modules/...`) that the Emscripten Node loader cannot open with
 * `fs`, so the vitest test resolves the real filesystem path of the pinned
 * `.wasm` file and passes it here. The product path (the browser Worker)
 * never passes this option and always uses the bundled `?url` asset —
 * that path is exercised end to end by the Playwright harness. The
 * override only takes effect on the first call in a process (the init is
 * cached); callers must pass it on the first call if they need it.
 */
export type InitSqliteOptions = {
  locateFile?: (path: string) => string;
};

/**
 * Initialise (once) and return the SQLite WASM API object.
 *
 * The declared init() signature intentionally omits parameters; at runtime
 * Emscripten accepts locateFile (same verified pattern as the T001 PoC).
 */
export function initSqlite(options?: InitSqliteOptions): Promise<Sqlite3Static> {
  if (initPromise !== null) return initPromise;
  const init = sqlite3InitModule as unknown as (opts: {
    locateFile: (path: string) => string;
  }) => Promise<Sqlite3Static>;
  initPromise = init({ locateFile: options?.locateFile ?? (() => wasmUrl) });
  return initPromise;
}

/** Read the engine version facts from a live SQLite WASM instance. */
export function sqliteVersionOf(sqlite3: Sqlite3Static): SqliteVersionInfo {
  return {
    libVersion: sqlite3.version.libVersion,
    libVersionNumber: sqlite3.version.libVersionNumber,
    sourceId: sqlite3.version.sourceId,
  };
}

/**
 * Cross-check the JS-facing version against the C API's own
 * sqlite3_libversion(). The two must agree; a mismatch means the loaded
 * module is not the one the version object describes.
 */
export function libVersionMatches(sqlite3: Sqlite3Static): boolean {
  return sqlite3.capi.sqlite3_libversion() === sqlite3.version.libVersion;
}
