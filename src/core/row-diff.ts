// P041 MigrationDrill — row diff (T007).
//
// Deterministic record-level comparison of the before/after
// snapshots: rows identified by `(tableName, canonicalPrimaryKey)`
// (book §10.3), reported as ROW_DELETED / ROW_INSERTED /
// ROW_VALUE_CHANGED, plus COLUMN_VALUE_DROPPED for a removed column
// that held non-null values. Source of truth: PROJECT_BOOK.md
// §10.3 and IMPLEMENTATION_PLAN.md §5 T007 card.
//
// Rules honoured here:
//   1. Pure function: no SQL, no Worker. Input is two normalised
//      snapshots plus the FixtureSpec (declared PKs).
//   2. Composite PKs are ordered tuples (snapshot.ts). A table with
//      no declared PK falls back to full-row identity.
//   3. Rows are compared on COMMON columns only: a dropped or added
//      column is never a value change. Values compare type-tagged
//      (TEXT '10' is not INTEGER 10).
//   4. Rows of a dropped table count as deleted; rows of an added
//      table count as inserted (oracle: MDD-01 rowsDeleted 7 includes
//      the dropped users table; MDD-07 rowsInserted 2 are the added
//      people rows).
//   5. Rename is never inferred. When the primary key itself changed
//      (schema-diff flags it), or a column shows rename evidence (a
//      removed column and an added column in the same table carry the
//      same values for the same PK-matched rows), the mapping is
//      reported IDENTITY_MAPPING_UNCERTAIN and the rows are reported
//      as deleted/inserted — or, for the column case, the
//      COLUMN_VALUE_DROPPED claim for that column is suppressed,
//      because the value may have moved rather than been lost and
//      an unprovable loss must not be reported as a loss.
//   6. Fail-closed: an incomplete snapshot on either side (null
//      capture, failed capture, truncated rows) yields zeroed counts,
//      no per-row findings, and a limitation — never a partial diff
//      presented as complete.
//   7. Deterministic order everywhere: tables sorted by name, PKs by
//      canonical JSON. The same input always yields the same diff.

import type { Finding, FixtureSpec, RowDiffSummary } from "./types";
import {
  canonicalValue,
  pkRecord,
  sortedTableNames,
  witnessRow,
  type NormalizedSnapshot,
  type RowRecord,
} from "./snapshot";
import { tableIdentityUsable } from "./schema-diff";

/** One deleted / inserted / changed row, with its evidence. */
export type RowChange = {
  kind: "ROW_DELETED" | "ROW_INSERTED" | "ROW_VALUE_CHANGED";
  table: string;
  /** Canonical PK string of the row identity. */
  pkKey: string;
  pk: Record<string, string | number | null>;
  before?: RowRecord;
  after?: RowRecord;
  /** Columns whose common-column values differ (ROW_VALUE_CHANGED). */
  changedColumns: string[];
};

/** One column whose pre-migration non-null values were dropped. */
export type ColumnValueLoss = {
  table: string;
  column: string;
  /** How many surviving rows held a non-null value in the column. */
  droppedNonNullCount: number;
};

export type RowDiffResult = {
  summary: RowDiffSummary;
  changes: RowChange[];
  /** Per-column non-null value loss, keyed `table.column`. */
  columnValuesDropped: Record<string, number>;
  columnValueLosses: ColumnValueLoss[];
  /** Orphan references from the after-capture contract checks (T008 input). */
  orphanReferences: number;
  /** FK-check violations in the after capture (carried, not judged). */
  foreignKeyViolations: number;
  identityUncertain: boolean;
  findings: Finding[];
  /** False when either snapshot is incomplete (fail-closed). */
  complete: boolean;
  limitations: string[];
};

/** Canonical form of one row over its common columns. */
function canonicalRowCommon(
  row: RowRecord,
  commonColumns: string[],
): string {
  return JSON.stringify(
    commonColumns.map((c) => [c, canonicalValue(row[c])]),
  );
}

/**
 * Multiset-match one PK identity between before and after rows.
 * Identical common-column forms pair off as matched; the remainders
 * (canonical order) pair off head-to-head as changed, and any
 * leftover rows are pure deletions / insertions. Mirrors the T005
 * oracle's matching logic, so the golden对照 is an exact comparison,
 * not a re-interpretation.
 */
function matchIdentity(
  beforeRows: RowRecord[],
  afterRows: RowRecord[],
  commonColumns: string[],
): {
  matched: number;
  changedPairs: [RowRecord, RowRecord][];
  deletedRows: RowRecord[];
  insertedRows: RowRecord[];
} {
  const canon = (r: RowRecord): string => canonicalRowCommon(r, commonColumns);
  const sortByCanon = (rows: RowRecord[]): RowRecord[] =>
    [...rows].sort((x, y) => (canon(x) < canon(y) ? -1 : canon(x) > canon(y) ? 1 : 0));
  const bCount = new Map<string, number>();
  const aCount = new Map<string, number>();
  for (const r of beforeRows) bCount.set(canon(r), (bCount.get(canon(r)) ?? 0) + 1);
  for (const r of afterRows) aCount.set(canon(r), (aCount.get(canon(r)) ?? 0) + 1);
  let matched = 0;
  for (const [v, n] of bCount) matched += Math.min(n, aCount.get(v) ?? 0);
  // Unmatched rows: remove one occurrence per matched form, in
  // canonical order, so the choice of which rows pair is stable.
  const unmatched = (rows: RowRecord[], matchedCounts: Map<string, number>): RowRecord[] => {
    const remaining = new Map(matchedCounts);
    const out: RowRecord[] = [];
    for (const r of sortByCanon(rows)) {
      const v = canon(r);
      const left = remaining.get(v) ?? 0;
      if (left > 0) remaining.set(v, left - 1);
      else out.push(r);
    }
    return out;
  };
  const bMatchedCounts = new Map(
    [...bCount].map(([v, n]) => [v, Math.min(n, aCount.get(v) ?? 0)] as [string, number]),
  );
  const aMatchedCounts = new Map(
    [...aCount].map(([v, n]) => [v, Math.min(n, bCount.get(v) ?? 0)] as [string, number]),
  );
  const bLeft = unmatched(beforeRows, bMatchedCounts);
  const aLeft = unmatched(afterRows, aMatchedCounts);
  const changedCount = Math.min(bLeft.length, aLeft.length);
  return {
    matched,
    changedPairs: bLeft.slice(0, changedCount).map((b, i) => [b, aLeft[i]] as [RowRecord, RowRecord]),
    deletedRows: bLeft.slice(changedCount),
    insertedRows: aLeft.slice(changedCount),
  };
}

function emptyResult(limitations: string[]): RowDiffResult {
  return {
    summary: { rowsDeleted: 0, rowsInserted: 0, rowsChanged: 0, orphanReferences: 0 },
    changes: [],
    columnValuesDropped: {},
    columnValueLosses: [],
    orphanReferences: 0,
    foreignKeyViolations: 0,
    identityUncertain: false,
    findings: [],
    complete: false,
    limitations,
  };
}

/**
 * Diff the rows of two normalised snapshots. Pure function.
 * `spec` supplies the declared primary keys; tables with no declared
 * key use full-row identity (snapshot.ts).
 */
export function diffRows(
  before: NormalizedSnapshot,
  after: NormalizedSnapshot,
  spec: FixtureSpec,
): RowDiffResult {
  const limitations: string[] = [...before.limitations, ...after.limitations];
  if (!before.complete || !after.complete) {
    return emptyResult([
      ...limitations,
      "row diff is unprovable: a state capture is incomplete",
    ]);
  }
  const changes: RowChange[] = [];
  const findings: Finding[] = [];
  const columnValuesDropped: Record<string, number> = {};
  const columnValueLosses: ColumnValueLoss[] = [];
  let identityUncertain = false;
  let rowsDeleted = 0;
  let rowsInserted = 0;
  let rowsChanged = 0;

  const orphanReferences = after.contractChecks.reduce(
    (sum, c) => sum + (c.orphanCount ?? 0),
    0,
  );

  const allTables = [...new Set([...sortedTableNames(before), ...sortedTableNames(after)])].sort();
  for (const table of allTables) {
    const b = before.tables.get(table);
    const a = after.tables.get(table);
    // Dropped table: every row deleted (book §10.3 TABLE_DATA_DROPPED
    // is the schema finding; the rows still count here).
    if (b !== undefined && a === undefined) {
      for (const pkKey of [...b.rowsByPk.keys()].sort()) {
        for (const row of b.rowsByPk.get(pkKey) ?? []) {
          rowsDeleted += 1;
          changes.push({
            kind: "ROW_DELETED",
            table,
            pkKey,
            pk: pkRecord(b.pkColumns, row),
            before: { ...row },
            changedColumns: [],
          });
        }
      }
      continue;
    }
    // Added table: every row inserted.
    if (b === undefined && a !== undefined) {
      for (const pkKey of [...a.rowsByPk.keys()].sort()) {
        for (const row of a.rowsByPk.get(pkKey) ?? []) {
          rowsInserted += 1;
          changes.push({
            kind: "ROW_INSERTED",
            table,
            pkKey,
            pk: pkRecord(a.pkColumns, row),
            after: { ...row },
            changedColumns: [],
          });
        }
      }
      continue;
    }
    if (b === undefined || a === undefined) continue;

    const commonColumns = b.columns.filter((c) =>
      a.columns.map((x) => x.toLowerCase()).includes(c.toLowerCase()),
    );
    const removedColumns = b.columns.filter(
      (c) => !a.columns.map((x) => x.toLowerCase()).includes(c.toLowerCase()),
    );
    const addedColumns = a.columns.filter(
      (c) => !b.columns.map((x) => x.toLowerCase()).includes(c.toLowerCase()),
    );

    // Primary key changed: identity is untrustworthy — report every
    // before row as deleted and every after row as inserted, plus
    // the uncertainty finding (schema-diff reports the same finding
    // id; row-diff owns the per-row consequences).
    if (!tableIdentityUsable(b, a, spec)) {
      identityUncertain = true;
      for (const pkKey of [...b.rowsByPk.keys()].sort()) {
        for (const row of b.rowsByPk.get(pkKey) ?? []) {
          rowsDeleted += 1;
          changes.push({
            kind: "ROW_DELETED",
            table,
            pkKey,
            pk: pkRecord(b.pkColumns, row),
            before: { ...row },
            changedColumns: [],
          });
        }
      }
      for (const pkKey of [...a.rowsByPk.keys()].sort()) {
        for (const row of a.rowsByPk.get(pkKey) ?? []) {
          rowsInserted += 1;
          changes.push({
            kind: "ROW_INSERTED",
            table,
            pkKey,
            pk: pkRecord(a.pkColumns, row),
            after: { ...row },
            changedColumns: [],
          });
        }
      }
      continue;
    }

    // Column-rename suspicion: a removed column and an added column
    // carry identical values for the same PK-matched rows. That is
    // evidence the column may have moved, not been lost — so the
    // COLUMN_VALUE_DROPPED claim for the removed column is withheld
    // and the mapping is flagged uncertain instead.
    const renamedColumns = new Set<string>();
    if (removedColumns.length > 0 && addedColumns.length > 0) {
      for (const removed of removedColumns) {
        for (const added of addedColumns) {
          let evidence = false;
          for (const pkKey of b.rowsByPk.keys()) {
            const bRows = b.rowsByPk.get(pkKey) ?? [];
            const aRows = a.rowsByPk.get(pkKey) ?? [];
            if (bRows.length === 0 || aRows.length === 0) continue;
            if (
              canonicalValue(bRows[0][removed]) ===
                canonicalValue(aRows[0][added]) &&
              bRows[0][removed] !== null &&
              bRows[0][removed] !== undefined
            ) {
              evidence = true;
              break;
            }
          }
          if (evidence) {
            renamedColumns.add(removed.toLowerCase());
            identityUncertain = true;
            findings.push({
              findingId: `IDENTITY_MAPPING_UNCERTAIN:${table}:column:${removed}~${added}`,
              kind: "IDENTITY_MAPPING_UNCERTAIN",
              severity: "high",
              table,
              summary:
                `column ${removed} was removed from table ${table} and column ` +
                `${added} was added carrying the same values for matched rows; ` +
                `this may be a rename, but identity is not inferred`,
              witness: [],
            });
          }
        }
      }
    }

    // PK-matched comparison over the union of identities.
    const pkKeys = [
      ...new Set([...b.rowsByPk.keys(), ...a.rowsByPk.keys()]),
    ].sort();
    for (const pkKey of pkKeys) {
      const bRows = b.rowsByPk.get(pkKey) ?? [];
      const aRows = a.rowsByPk.get(pkKey) ?? [];
      if (bRows.length > 0 && aRows.length === 0) {
        for (const row of bRows) {
          rowsDeleted += 1;
          changes.push({
            kind: "ROW_DELETED",
            table,
            pkKey,
            pk: pkRecord(b.pkColumns, row),
            before: { ...row },
            changedColumns: [],
          });
        }
        continue;
      }
      if (bRows.length === 0 && aRows.length > 0) {
        for (const row of aRows) {
          rowsInserted += 1;
          changes.push({
            kind: "ROW_INSERTED",
            table,
            pkKey,
            pk: pkRecord(a.pkColumns, row),
            after: { ...row },
            changedColumns: [],
          });
        }
        continue;
      }
      const m = matchIdentity(bRows, aRows, commonColumns);
      rowsChanged += m.changedPairs.length;
      rowsDeleted += m.deletedRows.length;
      rowsInserted += m.insertedRows.length;
      for (const [beforeRow, afterRow] of m.changedPairs) {
        const changedColumns = commonColumns.filter(
          (c) => canonicalValue(beforeRow[c]) !== canonicalValue(afterRow[c]),
        );
        changes.push({
          kind: "ROW_VALUE_CHANGED",
          table,
          pkKey,
          pk: pkRecord(b.pkColumns, beforeRow),
          before: { ...beforeRow },
          after: { ...afterRow },
          changedColumns,
        });
      }
      for (const row of m.deletedRows) {
        changes.push({
          kind: "ROW_DELETED",
          table,
          pkKey,
          pk: pkRecord(b.pkColumns, row),
          before: { ...row },
          changedColumns: [],
        });
      }
      for (const row of m.insertedRows) {
        changes.push({
          kind: "ROW_INSERTED",
          table,
          pkKey,
          pk: pkRecord(a.pkColumns, row),
          after: { ...row },
          changedColumns: [],
        });
      }
    }

    // COLUMN_VALUE_DROPPED (book §10.3): a removed column that held
    // non-null values in rows that survive (same PK on both sides).
    // Withheld for columns with rename evidence (see above).
    for (const removed of removedColumns) {
      if (renamedColumns.has(removed.toLowerCase())) continue;
      let count = 0;
      let witnessRecord: RowRecord | undefined;
      let witnessPk: Record<string, string | number | null> | undefined;
      for (const pkKey of [...b.rowsByPk.keys()].sort()) {
        if (!a.rowsByPk.has(pkKey)) continue;
        for (const row of b.rowsByPk.get(pkKey) ?? []) {
          if (row[removed] !== null && row[removed] !== undefined) {
            count += 1;
            if (witnessRecord === undefined) {
              witnessRecord = row;
              witnessPk = pkRecord(b.pkColumns, row);
            }
          }
        }
      }
      if (count > 0) {
        columnValuesDropped[`${table}.${removed}`] = count;
        columnValueLosses.push({ table, column: removed, droppedNonNullCount: count });
        findings.push({
          findingId: `COLUMN_VALUE_DROPPED:${table}.${removed}`,
          kind: "COLUMN_VALUE_DROPPED",
          severity: "high",
          table,
          summary:
            `column ${removed} was removed from table ${table} with ` +
            `${count} non-null value(s) before the migration`,
          witness:
            witnessRecord === undefined || witnessPk === undefined
              ? []
              : [{ table, pk: witnessPk, before: witnessRow(witnessRecord) }],
        });
      }
    }
  }

  // Per-row findings (one finding per change, deterministic ids).
  const changeFindings: Finding[] = changes.map((change, index) => {
    const kind =
      change.kind === "ROW_DELETED"
        ? "ROW_DELETED"
        : change.kind === "ROW_INSERTED"
          ? "ROW_INSERTED"
          : "ROW_VALUE_CHANGED";
    const witness =
      change.kind === "ROW_DELETED"
        ? [{ table: change.table, pk: change.pk, before: change.before === undefined ? undefined : witnessRow(change.before) }]
        : change.kind === "ROW_INSERTED"
          ? [{ table: change.table, pk: change.pk, after: change.after === undefined ? undefined : witnessRow(change.after) }]
          : [
              {
                table: change.table,
                pk: change.pk,
                before: change.before === undefined ? undefined : witnessRow(change.before),
                after: change.after === undefined ? undefined : witnessRow(change.after),
              },
            ];
    return {
      findingId: `${kind}:${change.table}:${index}`,
      kind,
      severity:
        change.kind === "ROW_VALUE_CHANGED" ? "medium" : "high",
      table: change.table,
      summary:
        change.kind === "ROW_DELETED"
          ? `row ${JSON.stringify(change.pk)} was deleted from ${change.table}`
          : change.kind === "ROW_INSERTED"
            ? `row ${JSON.stringify(change.pk)} was inserted into ${change.table}`
            : `row ${JSON.stringify(change.pk)} in ${change.table} changed (${change.changedColumns.join(", ")})`,
      witness,
    } as Finding;
  });

  return {
    summary: {
      rowsDeleted,
      rowsInserted,
      rowsChanged,
      orphanReferences,
    },
    changes,
    columnValuesDropped,
    columnValueLosses,
    orphanReferences,
    foreignKeyViolations: after.foreignKeyViolations.length,
    identityUncertain,
    findings: [...findings, ...changeFindings],
    complete: true,
    limitations,
  };
}
