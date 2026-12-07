// P041 MigrationDrill — snapshot normalisation (T007).
//
// Turns a T006 runner `StateCapture` into the canonical input the diff
// engine works on. Source of truth: PROJECT_BOOK.md §10.3 (rows are
// identified by `(tableName, canonicalPrimaryKey)`; a composite primary
// key is an ordered tuple) and IMPLEMENTATION_PLAN.md §5 T007 card.
//
// Rules honoured here:
//   1. Pure function: no SQL is executed, no Worker is touched. The
//      input is already-captured state; this module only reorganises it.
//   2. The internal probe table `__migrationdrill_probe` is excluded
//      defensively a second time. The runner already excludes it
//      (sql-runner.ts); if a future capture ever leaked it, it must
//      still never reach a diff, a count or a report.
//   3. TEMP tables live apart from main tables (MDD-28): they are
//      carried as evidence but never merged into main-table row counts
//      or the row diff.
//   4. Values are canonicalised with a type tag: TEXT '10' is not
//      INTEGER 10, NULL is not the string "null", and BLOB bytes are
//      hex. Two rows are equal only when every compared column agrees
//      on type-tagged value.
//   5. Fail-closed on incomplete captures: when a capture is null, not
//      captured, or any table's rows were truncated (`rowsTruncated`),
//      the snapshot reports `complete: false` and the diff modules
//      refuse to report counts from it (see schema-diff.ts /
//      row-diff.ts). Partial state is never silently presented as a
//      full diff.

import type { FixtureSpec } from "./types";
import type {
  IndexCapture,
  RunnerResult,
  StateCapture,
  TableCapture,
} from "../worker/sql-runner";

/**
 * Internal freshness-probe table (db-factory.ts `PROBE_TABLE`). The
 * runner excludes it from every capture; this module filters it again
 * so a leaked probe row can never be diffed or counted. The literal is
 * duplicated here on purpose: snapshot.ts is pure and must not import
 * the worker adapter at runtime.
 */
export const PROBE_TABLE_NAME = "__migrationdrill_probe" as const;

/** A single row value as captured by the runner (SqlValue). */
export type RowValue = string | number | null | boolean | Uint8Array;

/** One row, kept as a plain record keyed by column name. */
export type RowRecord = Record<string, RowValue>;

/**
 * Canonical form of one row value: `[typeof-tag, value]`. Numbers stay
 * numbers, strings stay strings, null stays null, booleans stay
 * booleans, and Uint8Array (BLOB) becomes its hex — so equality on the
 * canonical JSON is exact and type-sensitive.
 */
export function canonicalValue(value: RowValue | undefined): string {
  if (value === undefined) return JSON.stringify(["missing", null]);
  if (value instanceof Uint8Array) {
    return JSON.stringify([
      "blob",
      [...value].map((b) => b.toString(16).padStart(2, "0")).join(""),
    ]);
  }
  if (value === null) return JSON.stringify(["null", null]);
  if (typeof value === "number") return JSON.stringify(["number", value]);
  if (typeof value === "boolean") return JSON.stringify(["boolean", value]);
  return JSON.stringify(["string", value]);
}

/**
 * Canonical primary-key string for one row: the ordered tuple of the
 * PK columns' type-tagged values (book §10.3: composite PK = ordered
 * tuple). Two rows share an identity exactly when these strings are
 * equal. Missing PK columns canonicalise as ["missing", null], never
 * as an empty string that could collide with a real value.
 */
export function canonicalPrimaryKey(
  pkColumns: string[],
  row: RowRecord,
): string {
  return JSON.stringify(pkColumns.map((c) => canonicalValue(row[c])));
}

/** Hex of a BLOB value (no Node Buffer: tsconfig has no node types). */
export function blobHex(value: Uint8Array): string {
  return [...value].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The `pk` object a WitnessRecord carries: column -> raw PK value. */
export function pkRecord(
  pkColumns: string[],
  row: RowRecord,
): Record<string, string | number | null> {
  const out: Record<string, string | number | null> = {};
  for (const col of pkColumns) {
    const v = row[col];
    out[col] =
      v instanceof Uint8Array
        ? blobHex(v)
        : ((v ?? null) as string | number | null);
  }
  return out;
}

/**
 * A row in WitnessRecord form: BLOB bytes become hex strings, so the
 * result fits the frozen `WitnessRecord.before / after` value type
 * (`string | number | null | boolean` — no Uint8Array).
 */
export function witnessRow(
  row: RowRecord,
): Record<string, string | number | null | boolean> {
  const out: Record<string, string | number | null | boolean> = {};
  for (const [col, v] of Object.entries(row)) {
    out[col] =
      v instanceof Uint8Array ? blobHex(v) : (v as string | number | null | boolean);
  }
  return out;
}

/** One table, normalised: rows grouped by canonical PK (multiset). */
export type NormalizedTable = {
  name: string;
  rowCount: number;
  columns: string[];
  /** Raw CREATE TABLE text from sqlite_master, null when unavailable. */
  createSql: string | null;
  /** Canonical PK string -> rows sharing that identity (usually one). */
  rowsByPk: Map<string, RowRecord[]>;
  /** Declared PK columns used for identity (spec, or full-row fallback). */
  pkColumns: string[];
  /** True when the runner did not read this table's rows (row cap). */
  rowsTruncated: boolean;
};

/**
 * A normalised database state: main tables by name, TEMP tables by
 * name, FK-check violations and contract checks carried through for
 * the T008 oracle, and a completeness flag. `complete` is false when
 * the capture itself was incomplete — diffs over such a snapshot must
 * fail closed (see row-diff.ts / schema-diff.ts).
 *
 * `indexes` carries the T006-FIX-1 index capture (book §10.3) for the
 * schema diff; `indexesCaptured` is false when the input capture had
 * no index data at all (legacy / synthetic captures), in which case
 * the diff falls back to UNIQUE-derived coverage only and reports
 * itself incomplete on indexes. A defined-but-empty `indexes` list
 * means "captured, and there are no indexes" — that IS complete.
 */
export type NormalizedSnapshot = {
  complete: boolean;
  captureError: string | null;
  /** True when any table's rows were truncated at the row cap. */
  rowsTruncated: boolean;
  /** True when the capture describes uncommitted transaction state. */
  uncommittedPreview: boolean;
  tables: Map<string, NormalizedTable>;
  tempTables: Map<string, NormalizedTable>;
  indexes: IndexCapture[];
  tempIndexes: IndexCapture[];
  indexesCaptured: boolean;
  rowCounts: Record<string, number>;
  foreignKeyViolations: StateCapture["foreignKeyViolations"];
  contractChecks: StateCapture["contractChecks"];
  foreignKeysEnabled: boolean | null;
  limitations: string[];
};

/**
 * Identity columns for a table: the fixture's declared primary key
 * when present, otherwise every column of the captured table (a
 * full-row identity). A table with no declared PK and no captured
 * columns has no usable identity — its rows are still carried, keyed
 * by the empty tuple, and callers must not treat two such rows as
 * the same record.
 */
export function identityColumns(
  spec: FixtureSpec,
  table: TableCapture,
): string[] {
  const declared = spec.primaryKeys[table.name];
  if (declared !== undefined && declared.length > 0) return [...declared];
  return [...table.columns];
}

function normalizeTable(
  table: TableCapture,
  spec: FixtureSpec,
): NormalizedTable {
  const pkColumns = identityColumns(spec, table);
  const rowsByPk = new Map<string, RowRecord[]>();
  for (const raw of table.rows) {
    const row = raw as RowRecord;
    const key = canonicalPrimaryKey(pkColumns, row);
    const list = rowsByPk.get(key) ?? [];
    list.push(row);
    rowsByPk.set(key, list);
  }
  return {
    name: table.name,
    rowCount: table.rowCount,
    columns: [...table.columns],
    createSql: table.createSql,
    rowsByPk,
    pkColumns,
    rowsTruncated: table.rowsTruncated,
  };
}

/**
 * Normalise one runner capture. A null capture yields an empty
 * snapshot with `complete: false`; the diff modules fail closed on
 * it rather than reporting the (empty) tables as dropped.
 */
export function normalizeSnapshot(
  capture: StateCapture | null,
  spec: FixtureSpec,
): NormalizedSnapshot {
  if (capture === null) {
    return {
      complete: false,
      captureError: "no state capture available",
      rowsTruncated: false,
      uncommittedPreview: false,
      tables: new Map(),
      tempTables: new Map(),
      indexes: [],
      tempIndexes: [],
      indexesCaptured: false,
      rowCounts: {},
      foreignKeyViolations: [],
      contractChecks: [],
      foreignKeysEnabled: null,
      limitations: ["no state capture available; diff is unprovable"],
    };
  }
  const tables = new Map<string, NormalizedTable>();
  for (const table of capture.tables) {
    if (table.name === PROBE_TABLE_NAME) continue;
    tables.set(table.name, normalizeTable(table, spec));
  }
  const tempTables = new Map<string, NormalizedTable>();
  for (const table of capture.tempTables) {
    if (table.name === PROBE_TABLE_NAME) continue;
    tempTables.set(table.name, normalizeTable(table, spec));
  }
  // Index entries pass through with a second defensive probe filter:
  // an index on the probe table can never reach a diff or a report,
  // even if a future capture leaked it.
  const indexesCaptured = capture.indexes !== undefined;
  const indexes = (capture.indexes ?? []).filter(
    (idx) => idx.table !== PROBE_TABLE_NAME,
  );
  const tempIndexes = (capture.tempIndexes ?? []).filter(
    (idx) => idx.table !== PROBE_TABLE_NAME,
  );
  const truncated = [...tables.values(), ...tempTables.values()].some(
    (t) => t.rowsTruncated,
  );
  const complete = capture.captured && !truncated;
  const limitations: string[] = [];
  if (!capture.captured) {
    limitations.push(
      `state capture incomplete: ${capture.captureError ?? "unknown capture error"}`,
    );
  }
  if (truncated) {
    limitations.push(
      "a table exceeded the per-table row cap; its rows were not captured, so the diff is unprovable",
    );
  }
  return {
    complete,
    captureError: capture.captureError,
    rowsTruncated: truncated,
    uncommittedPreview: capture.uncommittedPreview,
    tables,
    tempTables,
    indexes,
    tempIndexes,
    indexesCaptured,
    // Rebuilt from the normalised tables (not copied): a leaked probe
    // entry in the runner's rowCounts can never survive normalisation.
    rowCounts: Object.fromEntries(
      [...tables.values()].map((t) => [t.name, t.rowCount]),
    ),
    foreignKeyViolations: capture.foreignKeyViolations,
    contractChecks: capture.contractChecks,
    foreignKeysEnabled: capture.foreignKeysEnabled,
    limitations,
  };
}

/** Table names present in the snapshot, sorted (deterministic order). */
export function sortedTableNames(snapshot: NormalizedSnapshot): string[] {
  return [...snapshot.tables.keys()].sort();
}

/**
 * The after-capture that describes COMMITTED state for one runner
 * result: the post-rollback capture when the runner rolled a still-
 * open transaction back (MDD-26: `after` is the uncommitted preview
 * at failure time, `afterRollback` is the committed state the oracle
 * judges), otherwise the plain `after` capture. The at-failure
 * preview is not discarded — callers that need it read
 * `result.after` directly and must label it uncommitted.
 */
export function committedAfterCapture(
  result: RunnerResult,
): StateCapture | null {
  return result.afterRollback ?? result.after;
}
