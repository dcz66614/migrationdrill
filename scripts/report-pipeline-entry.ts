// P041-T010 — golden-report pipeline entry (shared by the vitest
// report suite and the standalone `verify:report-schema` script).
//
// Runs all 30 formal fixtures through the REAL pipeline — T006
// runner (live SQLite WASM) → T007 diffs → T008 oracles → T009
// witness extraction → T010 report assembly — and returns one
// assembled `migrationdrill.report/v1` per fixture next to its
// hand-computed expected oracle (expected.json, T005).
//
// This file is Node-only (it reads expected.json from disk and
// resolves the .wasm file): it is never imported by app code, only
// by tests/unit/report.test.ts and scripts/verify_report_schema.mjs
// (which esbuild-bundles it). Path resolution:
//   - `root`: project root; defaults to the parent of this file's
//     directory (correct when imported from source). The bundled
//     verify run passes MIGRATIONDRILL_ROOT explicitly, because the
//     bundle lives in a temp dir.
//   - `wasmPath`: .wasm file; defaults to the package-resolved path,
//     overridable with SQLITE_WASM_PATH (the bundled verify run
//     resolves it before bundling, because createRequire inside the
//     bundle cannot see the project tree).
//
// Golden reports are time-independent: runId and startedAt are
// fixed per fixture, so the same pipeline run yields the same
// report bytes (durationMs varies by machine and is the only
// time-dependent field).

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { MigrationDrillReport } from "../src/core/types";
import { assembleReportForSql } from "../src/core/report";
import { FORMAL_FIXTURES } from "../src/fixtures/manifest";
import type { FixtureSpec } from "../src/core/types";
import {
  initSqlite,
  sqliteVersionOf,
} from "../src/worker/sqlite-bootstrap";
import { runMigration } from "../src/worker/sql-runner";

/** One golden report next to the oracle it must match. */
export type GoldenReportEntry = {
  fixtureId: string;
  expectedExecution: "SUCCEEDED" | "FAILED";
  expectedImpact: string;
  expectedWitnessIds: string[];
  /** Whether the oracle expects an open transaction after the error. */
  expectedTransactionOpenAfterError: boolean;
  /** The migration SQL the report's hash covers. */
  migrationSql: string;
  report: MigrationDrillReport;
};

const FAMILY_DIR: Record<string, string> = {
  cascade: "family-cascade",
  many_to_many: "family-many-to-many",
  rebuild: "family-rebuild",
  constraints: "family-constraints",
  transactions: "family-transactions",
};

type ExpectedOracle = {
  fixtureId: string;
  expectedExecution: "SUCCEEDED" | "FAILED";
  expectedImpact: string;
  expectedWitnessIds: string[];
  transactionOpenAfterError: boolean;
};

function loadExpected(root: string, spec: FixtureSpec): ExpectedOracle {
  const path = join(
    root,
    "src",
    "fixtures",
    FAMILY_DIR[spec.family],
    `${spec.fixtureId.toLowerCase()}.expected.json`,
  );
  return JSON.parse(readFileSync(path, "utf8")) as ExpectedOracle;
}

/** Options for runGoldenReports (defaults suit the vitest import). */
export type RunGoldenReportsOptions = {
  /** Project root; default: parent of this file's directory. */
  root?: string;
  /** .wasm file path; default: package-resolved, or SQLITE_WASM_PATH. */
  wasmPath?: string;
  /** Fixed startedAt for every golden report (determinism). */
  startedAt?: string;
};

/**
 * Run all 30 formal fixtures through the full pipeline and return
 * their assembled reports. One shared SQLite WASM init; one fresh
 * :memory: database per fixture (the runner creates it).
 */
export async function runGoldenReports(
  options: RunGoldenReportsOptions = {},
): Promise<GoldenReportEntry[]> {
  const root =
    options.root ??
    process.env.MIGRATIONDRILL_ROOT ??
    join(dirname(fileURLToPath(import.meta.url)), "..");
  const wasmPath =
    options.wasmPath ??
    process.env.SQLITE_WASM_PATH ??
    createRequire(import.meta.url).resolve(
      "@sqlite.org/sqlite-wasm/sqlite3.wasm",
    );
  const startedAt = options.startedAt ?? "2026-12-06T00:00:00.000Z";
  const sqlite3 = await initSqlite({ locateFile: () => wasmPath });
  const sqliteVersion = sqliteVersionOf(sqlite3).libVersion;

  const entries: GoldenReportEntry[] = [];
  for (const spec of FORMAL_FIXTURES) {
    const expected = loadExpected(root, spec);
    const runId = `golden-${spec.fixtureId.toLowerCase()}`;
    const result = runMigration(sqlite3, spec, spec.migrationSql, {
      runId,
    });
    const report = await assembleReportForSql({
      result,
      spec,
      migrationSql: spec.migrationSql,
      sqliteVersion,
      runId,
      startedAt,
    });
    entries.push({
      fixtureId: spec.fixtureId,
      expectedExecution: expected.expectedExecution,
      expectedImpact: expected.expectedImpact,
      expectedWitnessIds: expected.expectedWitnessIds,
      expectedTransactionOpenAfterError:
        expected.transactionOpenAfterError,
      migrationSql: spec.migrationSql,
      report,
    });
  }
  return entries;
}
