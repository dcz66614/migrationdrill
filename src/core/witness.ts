// P041 MigrationDrill — minimal witness extractor (T009).
//
// Pure function over a T006 runner result plus the T007 diff results
// and the T008 oracle results: for each finding it emits the smallest
// record set that proves the damage, following PROJECT_BOOK.md §10.5
// ("最小" = fewest records under the witness rules below, not a global
// optimum over arbitrary SQL) and the task supplement (committed state
// only; uncommitted previews are labelled, never presented as
// committed evidence; witness rows come only from rows the runner
// actually captured; the same input always yields byte-identical
// output).
//
// Two minimality scopes (deliberate — do not collapse them):
//   1. Per-finding minimal: each returned finding carries the smallest
//      witness for THAT finding (one row, two rows for a UNIQUE
//      conflict, before+after for a value change). The T007/T008
//      findings already satisfy this except contract orphans (up to 5
//      sample rows -> first only) and fk-check orphans (no row -> one
//      row resolved from the after schema, see below).
//   2. Run-level minimal: the flat `witnesses` list is the smallest
//      record set proving the run's damage as a whole. It is NOT the
//      union of per-finding witnesses: seven deleted rows are seven
//      per-finding witnesses but one cascade pair plus one table-drop
//      representative prove the same loss (MDD-01 golden: 2 ids).
//
// What counts as damage (the golden oracle is the authority; the 30
// fixtures define it — see T009_PROGRESS.md for the case map):
//   - TABLE_DATA_DROPPED: one representative before-row per table.
//   - Cascade: ONE parent + ONE child pair per parent table (first
//     CASCADE contract in fixture order that yields a deleted parent
//     + a deleted child referencing it). A deleted child row whose
//     parent row was deleted under a CASCADE contract is covered by
//     the pair and gets no separate witness.
//   - Plain ROW_DELETED: damage only when the deletion is NOT the
//     migration's explicit, successful intent. An explicit DELETE
//     statement on a successful run is intended (MDD-06: DELETE
//     user_003, no children, SUCCEEDED -> no witness). Damage when:
//     the run FAILED (a committed side effect of a failed script,
//     MDD-25/MDD-28), the table was rebuilt (DROP + CREATE/RENAME in
//     the statement log, MDD-08/MDD-19/MDD-21), or no explanation
//     applies (fail-closed). A deleted row whose PK reappears as an
//     inserted row in another table moved, it was not lost (MDD-07
//     users -> people), and gets no witness.
//   - ROW_VALUE_CHANGED: damage only when the change is semantically
//     real (TEXT '10' -> INTEGER 10 is a type-only change, MDD-18)
//     AND not set by an explicit UPDATE on that column (MDD-22
//     backfill, MDD-29 intended update) AND (FAILED or table rebuilt
//     or otherwise unexplained). A damaging change carries before+after.
//   - COLUMN_VALUE_DROPPED: one before-row holding a non-null value.
//   - ORPHAN_REFERENCE (contract): one child row; its FK columns
//     carry the missing parent key. (fk-check): one violating row,
//     resolved from the after CREATE TABLE FK definition + the after
//     capture — the fk-check finding itself is rowid-identified and
//     carries no row.
//   - UNIQUE_VIOLATION: the two rows of the first new duplicate group.
//   - INVARIANT_FAILED (NOT_NULL / CHECK): one violating row.
//   - IDENTITY_MAPPING_UNCERTAIN: no witness (uncertainty, not damage).
//
// Fail-closed / WITNESS_NOT_MINIMAL: when a finding's witness cannot
// be minimised (fk-check FK unparsable, no violating row found, an
// orphan with no sample rows and no computable orphans, a UNIQUE
// finding with fewer than two rows), the FULL candidate set is
// emitted instead and the finding id is recorded in
// `notMinimalFindingIds` with a `WITNESS_NOT_MINIMAL:<findingId>`
// limitation. A minimal label is never attached to a non-minimal set.
// An incomplete before or committed-after capture yields no witnesses
// at all (`complete: false`), never a partial list presented as full.
//
// Committed state: the judged capture is `committedAfterCapture`
// (afterRollback preferred). When only an uncommitted preview exists,
// witnesses are still extracted from it but `preview: true` and a
// limitation say so; they must not be reported as committed evidence.
//
// Determinism: tables sorted by name, rows by canonical primary key
// then canonical values, contracts in fixture order, fk-check
// violations by (table, rowid, fkid). The same input yields the same
// JSON bytes.

import type {
  Finding,
  FixtureSpec,
  WitnessRecord,
} from "./types";
import {
  canonicalPrimaryKey,
  canonicalValue,
  committedAfterCapture,
  normalizeSnapshot,
  pkRecord,
  witnessRow,
  type NormalizedSnapshot,
  type NormalizedTable,
  type RowRecord,
  type RowValue,
} from "./snapshot";
import { parseTableDefinition } from "./schema-diff";
import type { RowDiffResult } from "./row-diff";
import type { SchemaDiffResult } from "./schema-diff";
import type { RelationshipCheckResult } from "./relationship-check";
import type { InvariantCheckResult } from "./invariant-check";
import type { RunnerResult } from "../worker/sql-runner";

/** Marker used in `limitations` for a non-minimal witness set. */
export const WITNESS_NOT_MINIMAL = "WITNESS_NOT_MINIMAL" as const;

/** Input to the witness extractor: runner result + diff/oracle results. */
export type WitnessInput = {
  result: RunnerResult;
  spec: FixtureSpec;
  schemaDiff: SchemaDiffResult;
  rowDiff: RowDiffResult;
  relationships: RelationshipCheckResult;
  invariants: InvariantCheckResult;
};

/** Output of the witness extractor. */
export type WitnessExtractionResult = {
  /** Run-level minimal witness list (deduped, stable order). */
  witnesses: WitnessRecord[];
  /** The same witness ids, deduped, in emission order. */
  witnessIds: string[];
  /** Input findings with per-finding minimal witnesses attached. */
  findings: Finding[];
  /** False when at least one finding was emitted non-minimally. */
  minimal: boolean;
  /** True when the witnesses describe uncommitted preview state. */
  preview: boolean;
  /** False when a capture was incomplete (no witnesses emitted). */
  complete: boolean;
  limitations: string[];
  /** Finding ids whose witness set is NOT minimal (see limitations). */
  notMinimalFindingIds: string[];
};

/**
 * Stable witness id: `table:pk1,pk2` with PK values in PK-column
 * order, comma-joined — the `expectedWitnessIds` format (cf.
 * fixtures.test.ts, which splits on ":" then "," to resolve the id
 * against the before snapshot).
 */
export function witnessId(record: WitnessRecord): string {
  const values = Object.values(record.pk).map((v) =>
    v === null || v === undefined ? "null" : String(v),
  );
  return `${record.table}:${values.join(",")}`;
}

/** Canonical JSON with sorted object keys (for dedup / sort keys). */
function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  if (value instanceof Uint8Array) {
    return JSON.stringify([...value]);
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`);
  return `{${entries.join(",")}}`;
}

/** Dedup key for one witness record (table + PK + row versions). */
function witnessDedupKey(w: WitnessRecord): string {
  return canonicalJson([w.table, w.pk, w.before ?? null, w.after ?? null]);
}

/** Sort key for one captured row: canonical PK, then canonical values. */
function rowSortKey(pkColumns: string[], row: RowRecord): string {
  const values = Object.keys(row)
    .sort()
    .map((c) => [c, canonicalValue(row[c])]);
  return JSON.stringify([canonicalPrimaryKey(pkColumns, row), values]);
}

function sortRows(
  table: NormalizedTable,
  rows: RowRecord[],
): RowRecord[] {
  return [...rows].sort((a, b) =>
    rowSortKey(table.pkColumns, a) < rowSortKey(table.pkColumns, b)
      ? -1
      : rowSortKey(table.pkColumns, a) > rowSortKey(table.pkColumns, b)
        ? 1
        : 0,
  );
}

function sortWitnesses(rows: WitnessRecord[]): WitnessRecord[] {
  return [...rows].sort((a, b) =>
    witnessId(a) < witnessId(b)
      ? -1
      : witnessId(a) > witnessId(b)
        ? 1
        : canonicalJson(a) < canonicalJson(b)
          ? -1
          : canonicalJson(a) > canonicalJson(b)
            ? 1
            : 0,
  );
}

// ---------------------------------------------------------------------------
// Statement-log facts (pure string parsing of already-logged SQL; the
// extractor never executes SQL)
// ---------------------------------------------------------------------------

/** Facts read off the runner's per-statement log (OK statements only). */
export type StatementFacts = {
  droppedTables: Set<string>;
  createdTables: Set<string>;
  renameTargets: Set<string>;
  deleteTargets: Set<string>;
  /** table (lower) -> UPDATE'd columns (lower). */
  updateColumns: Map<string, Set<string>>;
};

const NAME_TOKEN = `"[^"]+"|` + "`[^`]+`" + `|\\[[^\\]]+\\]|[A-Za-z_][\\w$]*`;

function stripQuotes(name: string): string {
  const t = name.trim();
  if (
    (t.startsWith('"') && t.endsWith('"')) ||
    (t.startsWith("`") && t.endsWith("`")) ||
    (t.startsWith("[") && t.endsWith("]"))
  ) {
    return t.slice(1, -1).replace(/""/g, '"');
  }
  return t;
}

export function statementFacts(result: RunnerResult): StatementFacts {
  const facts: StatementFacts = {
    droppedTables: new Set(),
    createdTables: new Set(),
    renameTargets: new Set(),
    deleteTargets: new Set(),
    updateColumns: new Map(),
  };
  for (const entry of result.statementLog) {
    if (entry.status !== "OK") continue;
    const sql = entry.sql.trim();
    let m: RegExpExecArray | null;
    m = new RegExp(`^DROP\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?(${NAME_TOKEN})`, "i").exec(sql);
    if (m !== null) {
      facts.droppedTables.add(stripQuotes(m[1]).toLowerCase());
      continue;
    }
    m = new RegExp(`^CREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?(${NAME_TOKEN})`, "i").exec(sql);
    if (m !== null) {
      facts.createdTables.add(stripQuotes(m[1]).toLowerCase());
      continue;
    }
    m = new RegExp(`^ALTER\\s+TABLE\\s+(${NAME_TOKEN})\\s+RENAME\\s+TO\\s+(${NAME_TOKEN})`, "i").exec(sql);
    if (m !== null) {
      facts.renameTargets.add(stripQuotes(m[2]).toLowerCase());
      continue;
    }
    m = new RegExp(`^DELETE\\s+FROM\\s+(${NAME_TOKEN})`, "i").exec(sql);
    if (m !== null) {
      facts.deleteTargets.add(stripQuotes(m[1]).toLowerCase());
      continue;
    }
    m = new RegExp(`^UPDATE\\s+(${NAME_TOKEN})\\s+SET\\s+(.+)$`, "is").exec(sql);
    if (m !== null) {
      const table = stripQuotes(m[1]).toLowerCase();
      const setClause = m[2].split(/\bWHERE\b/i)[0] ?? "";
      const cols = new Set<string>();
      for (const assignment of setClause.split(",")) {
        const colMatch = new RegExp(`^\\s*(${NAME_TOKEN})\\s*=`).exec(assignment);
        if (colMatch !== null) cols.add(stripQuotes(colMatch[1]).toLowerCase());
      }
      // An UPDATE whose SET clause cannot be parsed at all is
      // recorded with an empty column set: the change is then NOT
      // treated as an explained update (fail-closed, V5).
      const prev = facts.updateColumns.get(table) ?? new Set<string>();
      for (const c of cols) prev.add(c);
      facts.updateColumns.set(table, prev);
      continue;
    }
  }
  return facts;
}

/** True when table T was rebuilt: DROP TABLE T + CREATE TABLE T or a rename onto T. */
function tableWasRebuilt(facts: StatementFacts, table: string): boolean {
  const lower = table.toLowerCase();
  return (
    facts.droppedTables.has(lower) &&
    (facts.createdTables.has(lower) || facts.renameTargets.has(lower))
  );
}

// ---------------------------------------------------------------------------
// Semantic value equality (type-only changes are not damage)
// ---------------------------------------------------------------------------

function numericStringEquals(text: string, num: number): boolean {
  const t = text.trim();
  if (t === "") return false;
  const parsed = Number(t);
  return Number.isFinite(parsed) && parsed === num;
}

/**
 * Whether two captured values are the same value for damage purposes:
 * identical canonical values, or a TEXT/INTEGER pair with the same
 * numeric value (TEXT '10' vs INTEGER 10 — MDD-18's CAST rebuild).
 */
function valuesSemanticallyEqual(
  a: RowValue | undefined,
  b: RowValue | undefined,
): boolean {
  if (a === b) return true;
  if (canonicalValue(a) === canonicalValue(b)) return true;
  if (typeof a === "number" && typeof b === "string") {
    return numericStringEquals(b, a);
  }
  if (typeof a === "string" && typeof b === "number") {
    return numericStringEquals(a, b);
  }
  return false;
}

/**
 * Resolve one PRAGMA foreign_key_check violation to a single violating
 * row: the after CREATE TABLE FK definition (by fkid) plus the after
 * capture. Returns null when the FK cannot be parsed or no violating
 * row can be found — callers must then fail closed
 * (WITNESS_NOT_MINIMAL), never guess a row.
 *
 * fkid mapping (verified by a live probe, 2026-12-06): SQLite assigns
 * foreign_key_list ids in REVERSE definition order — the last-defined
 * FK is id 0. A 3-FK table (a->p1, b->p2, c->p3 in definition order)
 * lists ids 0:p3, 1:p2, 2:p1, and MDD-08's members table lists
 * id 0:user_id->users, id 1:org_id->organizations although org_id is
 * defined first. So fkid maps to
 * foreignKeys[foreignKeys.length - 1 - fkid] of the definition-order
 * parse. If the mapped FK yields no violating row (defensive: the
 * mapping is engine behaviour, not a parsed guarantee), the other
 * FKs of the table are tried in id order before giving up.
 */
function resolveFkCheckRow(
  afterSnap: NormalizedSnapshot,
  table: string,
  fkid: number,
): { pk: Record<string, string | number | null>; row: RowRecord } | null {
  const afterTable = afterSnap.tables.get(table);
  if (afterTable === undefined || Number.isNaN(fkid)) return null;
  const parsed = parseTableDefinition(afterTable.createSql);
  if (parsed === null || parsed.foreignKeys.length === 0) return null;
  const tryFk = (
    fk: { columns: string[]; parentTable: string; parentColumns: string[] },
  ): { pk: Record<string, string | number | null>; row: RowRecord } | null => {
    const parent = afterSnap.tables.get(fk.parentTable);
    if (parent === undefined) return null;
    const parentKeys = new Set<string>();
    for (const pkKey of parent.rowsByPk.keys()) {
      for (const row of parent.rowsByPk.get(pkKey) ?? []) {
        parentKeys.add(
          JSON.stringify(
            fk.parentColumns.map((c) => canonicalValue(row[c])),
          ),
        );
      }
    }
    const violating: RowRecord[] = [];
    for (const pkKey of [...afterTable.rowsByPk.keys()].sort()) {
      for (const row of afterTable.rowsByPk.get(pkKey) ?? []) {
        const fkValues = fk.columns.map((c) => row[c]);
        if (fkValues.some((v) => v === null || v === undefined)) continue;
        if (
          !parentKeys.has(JSON.stringify(fkValues.map((v) => canonicalValue(v))))
        ) {
          violating.push(row);
        }
      }
    }
    if (violating.length === 0) return null;
    const first = sortRows(afterTable, violating)[0];
    return { pk: pkRecord(afterTable.pkColumns, first), row: first };
  };
  // fkid -> definition-order index (reverse id assignment, see above).
  const mappedIndex = parsed.foreignKeys.length - 1 - fkid;
  if (mappedIndex >= 0 && mappedIndex < parsed.foreignKeys.length) {
    const resolved = tryFk(parsed.foreignKeys[mappedIndex]);
    if (resolved !== null) return resolved;
  }
  for (const fk of parsed.foreignKeys) {
    const resolved = tryFk(fk);
    if (resolved !== null) return resolved;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Extractor
// ---------------------------------------------------------------------------

function emptyResult(
  findings: Finding[],
  limitations: string[],
  preview: boolean,
): WitnessExtractionResult {
  return {
    witnesses: [],
    witnessIds: [],
    findings,
    minimal: true,
    preview,
    complete: false,
    limitations,
    notMinimalFindingIds: [],
  };
}

export function extractWitnesses(input: WitnessInput): WitnessExtractionResult {
  const { result, spec, schemaDiff, rowDiff, relationships, invariants } =
    input;
  const allFindings: Finding[] = [
    ...schemaDiff.findings,
    ...rowDiff.findings,
    ...relationships.findings,
    ...invariants.findings,
  ];

  const beforeSnap = normalizeSnapshot(result.before, spec);
  const committedCapture = committedAfterCapture(result);
  const afterSnap = normalizeSnapshot(committedCapture, spec);
  const preview = afterSnap.uncommittedPreview;

  if (!beforeSnap.complete || !afterSnap.complete) {
    return emptyResult(
      allFindings,
      [
        ...beforeSnap.limitations,
        ...afterSnap.limitations,
        "witness extraction is unprovable: a state capture is incomplete",
      ],
      preview,
    );
  }

  const limitations: string[] = [...beforeSnap.limitations, ...afterSnap.limitations];
  const notMinimalFindingIds: string[] = [];
  const flat: WitnessRecord[] = [];
  const seen = new Set<string>();
  const addWitness = (w: WitnessRecord): void => {
    const key = witnessDedupKey(w);
    if (seen.has(key)) return;
    seen.add(key);
    flat.push(w);
  };
  const flagNotMinimal = (
    findingId: string,
    reason: string,
    candidates: WitnessRecord[],
  ): void => {
    notMinimalFindingIds.push(findingId);
    limitations.push(
      `${WITNESS_NOT_MINIMAL}:${findingId}: ${reason}; emitting the full candidate set (${candidates.length} record(s)) instead of a minimal witness`,
    );
    for (const c of candidates) addWitness(c);
  };

  const facts = statementFacts(result);
  const failed = result.executionStatus === "FAILED";

  // --- Deleted / inserted identity sets (from the row diff) --------------
  const deletedByTable = new Map<string, Set<string>>();
  const deletedChanges: {
    table: string;
    pkKey: string;
    pk: Record<string, string | number | null>;
    before: RowRecord;
  }[] = [];
  const insertedPkKeys = new Map<string, Set<string>>();
  const insertedPkColumns = new Map<string, string[]>();
  for (const change of rowDiff.changes) {
    if (change.kind === "ROW_DELETED" && change.before !== undefined) {
      const set = deletedByTable.get(change.table) ?? new Set<string>();
      set.add(change.pkKey);
      deletedByTable.set(change.table, set);
      deletedChanges.push({
        table: change.table,
        pkKey: change.pkKey,
        pk: change.pk,
        before: change.before,
      });
    }
    if (change.kind === "ROW_INSERTED") {
      const set = insertedPkKeys.get(change.table) ?? new Set<string>();
      set.add(change.pkKey);
      insertedPkKeys.set(change.table, set);
      const table = afterSnap.tables.get(change.table);
      if (table !== undefined) {
        insertedPkColumns.set(change.table, [...table.pkColumns]);
      }
    }
  }
  const tableDropped = new Set(schemaDiff.tablesDropped);

  /** Whether a before-row (table, pkKey) is gone after the migration. */
  const isDeleted = (table: string, pkKey: string): boolean =>
    deletedByTable.get(table)?.has(pkKey) ?? false;

  /**
   * Whether a deleted row moved to another table: its canonical PK
   * (same values AND same PK column names) appears among that
   * table's inserted rows (MDD-07: users.user_001 -> people.user_001).
   */
  const rowMoved = (table: string, pkKey: string): boolean => {
    const beforeTable = beforeSnap.tables.get(table);
    if (beforeTable === undefined) return false;
    for (const [otherTable, keys] of insertedPkKeys) {
      if (otherTable === table) continue;
      if (!keys.has(pkKey)) continue;
      const otherCols = insertedPkColumns.get(otherTable);
      if (
        otherCols !== undefined &&
        otherCols.length === beforeTable.pkColumns.length &&
        otherCols.every((c, i) => c === beforeTable.pkColumns[i])
      ) {
        return true;
      }
    }
    return false;
  };

  // --- Cascade detection ---------------------------------------------------
  // A deleted child row is a cascade child when a CASCADE contract
  // links it to a parent row that is itself deleted (or whose table
  // was dropped). Returns the referenced deleted parent row, if any.
  const cascadeParentOf = (
    childTable: string,
    childRow: RowRecord,
    contractIndex: number,
  ): { parentTable: string; parentRow: RowRecord } | null => {
    const contract = spec.relationshipContracts[contractIndex];
    if (contract === undefined || contract.onDelete !== "CASCADE") return null;
    if (contract.childTable !== childTable) return null;
    const parentTable = beforeSnap.tables.get(contract.parentTable);
    if (parentTable === undefined) return null;
    const fkValues = contract.childColumns.map((c) => childRow[c]);
    if (fkValues.some((v) => v === null || v === undefined)) return null;
    const candidates: RowRecord[] = [];
    for (const pkKey of [...parentTable.rowsByPk.keys()].sort()) {
      for (const parentRow of parentTable.rowsByPk.get(pkKey) ?? []) {
        const matches = contract.parentColumns.every((pc, i) =>
          canonicalValue(parentRow[pc]) === canonicalValue(fkValues[i]),
        );
        if (matches && isDeleted(contract.parentTable, pkKey)) {
          candidates.push(parentRow);
        }
      }
    }
    if (candidates.length === 0) return null;
    return {
      parentTable: contract.parentTable,
      parentRow: sortRows(parentTable, candidates)[0],
    };
  };

  /** Deleted child rows that are cascade children (any CASCADE contract). */
  const cascadeCovered = new Set<string>(); // `${table}\0${pkKey}`
  for (const change of deletedChanges) {
    for (const [i] of spec.relationshipContracts.entries()) {
      if (cascadeParentOf(change.table, change.before, i) !== null) {
        cascadeCovered.add(`${change.table}\0${change.pkKey}`);
        break;
      }
    }
  }

  // --- Step 1: TABLE_DATA_DROPPED (tables sorted by name) -----------------
  const tableDropFindings = schemaDiff.findings
    .filter((f) => f.kind === "TABLE_DATA_DROPPED")
    .sort((a, b) => (a.table < b.table ? -1 : a.table > b.table ? 1 : 0));
  for (const finding of tableDropFindings) {
    if (finding.witness.length > 0) {
      addWitness(finding.witness[0]);
      continue;
    }
    // No representative row captured although the table held rows:
    // cannot minimise — emit every captured before-row as candidates.
    const table = beforeSnap.tables.get(finding.table);
    const candidates =
      table === undefined
        ? []
        : sortRows(
            table,
            [...table.rowsByPk.values()].flat(),
          ).map((row) => ({
            table: finding.table,
            pk: pkRecord(table.pkColumns, row),
            before: witnessRow(row),
          }));
    if (candidates.length === 0) continue;
    flagNotMinimal(
      finding.findingId,
      `table ${finding.table} was dropped but no representative row was captured`,
      candidates,
    );
  }

  // --- Step 2: plain ROW_DELETED groups (tables sorted by name) -----------
  const deletedByTableName = new Map<
    string,
    typeof deletedChanges
  >();
  for (const change of deletedChanges) {
    // Rows of a dropped table are covered by the table-drop witness;
    // cascade children are covered by the cascade pair (step 3);
    // moved rows were not lost.
    if (tableDropped.has(change.table)) continue;
    if (cascadeCovered.has(`${change.table}\0${change.pkKey}`)) continue;
    if (rowMoved(change.table, change.pkKey)) continue;
    const list = deletedByTableName.get(change.table) ?? [];
    list.push(change);
    deletedByTableName.set(change.table, list);
  }
  for (const table of [...deletedByTableName.keys()].sort()) {
    const rows = [...(deletedByTableName.get(table) ?? [])].sort((a, b) =>
      a.pkKey < b.pkKey ? -1 : a.pkKey > b.pkKey ? 1 : 0,
    );
    // Damage test, in order: failed run -> damage; rebuilt table ->
    // damage; explicit DELETE on a successful run -> intended, not
    // damage; otherwise fail-closed -> damage.
    let damage: boolean;
    if (failed) damage = true;
    else if (tableWasRebuilt(facts, table)) damage = true;
    else if (facts.deleteTargets.has(table.toLowerCase())) damage = false;
    else damage = true;
    if (!damage) continue;
    const first = rows[0];
    addWitness({
      table,
      pk: first.pk,
      before: witnessRow(first.before),
    });
  }

  // --- Step 3: cascade pair(s) — one parent + one child per parent table --
  const coveredParents = new Set<string>();
  for (const [contractIndex, contract] of spec.relationshipContracts.entries()) {
    if (contract.onDelete !== "CASCADE") continue;
    if (coveredParents.has(contract.parentTable)) continue;
    const childChanges = deletedChanges
      .filter((c) => c.table === contract.childTable)
      .sort((a, b) => (a.pkKey < b.pkKey ? -1 : a.pkKey > b.pkKey ? 1 : 0));
    for (const child of childChanges) {
      const parent = cascadeParentOf(child.table, child.before, contractIndex);
      if (parent === null) continue;
      coveredParents.add(contract.parentTable);
      const parentTable = beforeSnap.tables.get(parent.parentTable);
      if (parentTable !== undefined) {
        addWitness({
          table: parent.parentTable,
          pk: pkRecord(parentTable.pkColumns, parent.parentRow),
          before: witnessRow(parent.parentRow),
        });
      }
      addWitness({
        table: child.table,
        pk: child.pk,
        before: witnessRow(child.before),
      });
      break;
    }
  }

  // --- Step 4: COLUMN_VALUE_DROPPED (losses in table.column order) ---------
  for (const loss of [...rowDiff.columnValueLosses].sort((a, b) => {
    const ka = `${a.table}.${a.column}`;
    const kb = `${b.table}.${b.column}`;
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  })) {
    const finding = rowDiff.findings.find(
      (f) =>
        f.kind === "COLUMN_VALUE_DROPPED" &&
        f.findingId === `COLUMN_VALUE_DROPPED:${loss.table}.${loss.column}`,
    );
    if (finding !== undefined && finding.witness.length > 0) {
      addWitness(finding.witness[0]);
      continue;
    }
    // Fallback: first surviving before-row with a non-null value.
    const beforeTable = beforeSnap.tables.get(loss.table);
    const afterTable = afterSnap.tables.get(loss.table);
    const candidates: WitnessRecord[] = [];
    if (beforeTable !== undefined && afterTable !== undefined) {
      for (const pkKey of [...beforeTable.rowsByPk.keys()].sort()) {
        if (!afterTable.rowsByPk.has(pkKey)) continue;
        for (const row of beforeTable.rowsByPk.get(pkKey) ?? []) {
          if (row[loss.column] !== null && row[loss.column] !== undefined) {
            candidates.push({
              table: loss.table,
              pk: pkRecord(beforeTable.pkColumns, row),
              before: witnessRow(row),
            });
          }
        }
      }
    }
    if (candidates.length === 0) continue;
    if (finding !== undefined) {
      flagNotMinimal(
        finding.findingId,
        `column ${loss.table}.${loss.column} lost values but no witness row was captured`,
        candidates,
      );
    } else {
      // No finding carried the loss: the first candidate proves it.
      addWitness(candidates[0]);
    }
  }

  // --- Step 5: ORPHAN_REFERENCE from the contract oracle -------------------
  const contractIndexOf = (finding: Finding): number => {
    const m = /^ORPHAN_REFERENCE:contract:(.+)->(.+)$/.exec(finding.findingId);
    if (m === null) return Number.MAX_SAFE_INTEGER;
    const idx = spec.relationshipContracts.findIndex(
      (c) => c.childTable === m[1] && c.parentTable === m[2],
    );
    return idx < 0 ? Number.MAX_SAFE_INTEGER : idx;
  };
  const contractOrphans = relationships.findings
    .filter((f) => f.findingId.startsWith("ORPHAN_REFERENCE:contract:"))
    .sort((a, b) => contractIndexOf(a) - contractIndexOf(b));
  for (const finding of contractOrphans) {
    if (finding.witness.length > 0) {
      addWitness(sortWitnesses(finding.witness)[0]);
      continue;
    }
    // Fallback: compute the orphan rows from the after capture.
    const contract = spec.relationshipContracts[contractIndexOf(finding)];
    const candidates: WitnessRecord[] = [];
    if (contract !== undefined) {
      const childTable = afterSnap.tables.get(contract.childTable);
      const parentTable = afterSnap.tables.get(contract.parentTable);
      if (childTable !== undefined && parentTable !== undefined) {
        const parentKeys = new Set<string>();
        for (const pkKey of parentTable.rowsByPk.keys()) {
          for (const row of parentTable.rowsByPk.get(pkKey) ?? []) {
            parentKeys.add(
              JSON.stringify(
                contract.parentColumns.map((c) => canonicalValue(row[c])),
              ),
            );
          }
        }
        const orphans: RowRecord[] = [];
        for (const pkKey of [...childTable.rowsByPk.keys()].sort()) {
          for (const row of childTable.rowsByPk.get(pkKey) ?? []) {
            const fk = contract.childColumns.map((c) => row[c]);
            if (fk.some((v) => v === null || v === undefined)) continue;
            const key = JSON.stringify(fk.map((v) => canonicalValue(v)));
            if (!parentKeys.has(key)) orphans.push(row);
          }
        }
        for (const row of sortRows(childTable, orphans)) {
          candidates.push({
            table: contract.childTable,
            pk: pkRecord(childTable.pkColumns, row),
            after: witnessRow(row),
          });
        }
      }
    }
    if (candidates.length === 0) continue;
    flagNotMinimal(
      finding.findingId,
      `orphan finding carries no sample row; emitting all computed orphan rows as candidates`,
      candidates,
    );
  }

  // --- Step 6: ORPHAN_REFERENCE from PRAGMA foreign_key_check --------------
  const fkCheckOrphans = relationships.findings
    .filter((f) => f.findingId.startsWith("ORPHAN_REFERENCE:fk-check:"))
    .sort((a, b) => (a.findingId < b.findingId ? -1 : a.findingId > b.findingId ? 1 : 0));
  for (const finding of fkCheckOrphans) {
    const m = /^ORPHAN_REFERENCE:fk-check:(.+):(.+):(.+)$/.exec(finding.findingId);
    const table = m === null ? finding.table : m[1];
    const fkid = m === null ? NaN : Number(m[3]);
    const afterTable = afterSnap.tables.get(table);
    const resolved = resolveFkCheckRow(afterSnap, table, fkid);
    if (resolved !== null) {
      addWitness({
        table,
        pk: resolved.pk,
        after: witnessRow(resolved.row),
      });
      continue;
    }
    // Cannot resolve the violating row from the capture: emit every
    // row of the table as the full candidate set, flagged not-minimal.
    const candidates: WitnessRecord[] =
      afterTable === undefined
        ? []
        : sortRows(
            afterTable,
            [...afterTable.rowsByPk.values()].flat(),
          ).map((row) => ({
            table,
            pk: pkRecord(afterTable.pkColumns, row),
            after: witnessRow(row),
          }));
    if (candidates.length === 0) continue;
    flagNotMinimal(
      finding.findingId,
      `foreign_key_check violation cannot be resolved to a single row from the captured state (FK definition or parent rows unavailable)`,
      candidates,
    );
  }

  // --- Step 7: UNIQUE_VIOLATION (two rows of the first new group) ----------
  for (const finding of invariants.findings.filter(
    (f) => f.kind === "UNIQUE_VIOLATION",
  )) {
    if (finding.witness.length >= 2) {
      for (const w of finding.witness.slice(0, 2)) addWitness(w);
      continue;
    }
    const afterTable = afterSnap.tables.get(finding.table);
    const candidates: WitnessRecord[] =
      afterTable === undefined
        ? []
        : sortRows(
            afterTable,
            [...afterTable.rowsByPk.values()].flat(),
          ).map((row) => ({
            table: finding.table,
            pk: pkRecord(afterTable.pkColumns, row),
            after: witnessRow(row),
          }));
    if (candidates.length === 0) continue;
    flagNotMinimal(
      finding.findingId,
      `unique violation carries fewer than two witness rows; emitting all rows of the table as candidates`,
      candidates,
    );
  }

  // --- Step 8: INVARIANT_FAILED (NOT_NULL / CHECK: one violating row) ------
  for (const finding of invariants.findings.filter(
    (f) => f.kind === "INVARIANT_FAILED",
  )) {
    if (finding.witness.length > 0) {
      addWitness(finding.witness[0]);
      continue;
    }
    const afterTable = afterSnap.tables.get(finding.table);
    const candidates: WitnessRecord[] =
      afterTable === undefined
        ? []
        : sortRows(
            afterTable,
            [...afterTable.rowsByPk.values()].flat(),
          ).map((row) => ({
            table: finding.table,
            pk: pkRecord(afterTable.pkColumns, row),
            after: witnessRow(row),
          }));
    if (candidates.length === 0) continue;
    flagNotMinimal(
      finding.findingId,
      `invariant failure carries no witness row; emitting all rows of the table as candidates`,
      candidates,
    );
  }

  // --- Step 9: ROW_VALUE_CHANGED (first damaging row per table) ------------
  const changedByTable = new Map<
    string,
    { pk: Record<string, string | number | null>; before: RowRecord; after: RowRecord; changedColumns: string[] }[]
  >();
  for (const change of rowDiff.changes) {
    if (
      change.kind !== "ROW_VALUE_CHANGED" ||
      change.before === undefined ||
      change.after === undefined
    ) {
      continue;
    }
    const list = changedByTable.get(change.table) ?? [];
    list.push({
      pk: change.pk,
      before: change.before,
      after: change.after,
      changedColumns: change.changedColumns,
    });
    changedByTable.set(change.table, list);
  }
  for (const table of [...changedByTable.keys()].sort()) {
    const rows = [...(changedByTable.get(table) ?? [])].sort((a, b) => {
      const ka = JSON.stringify(a.pk);
      const kb = JSON.stringify(b.pk);
      return ka < kb ? -1 : ka > kb ? 1 : 0;
    });
    const updatedCols =
      facts.updateColumns.get(table.toLowerCase()) ?? new Set<string>();
    for (const row of rows) {
      // A changed column is damaging when its value really changed
      // (not type-only) and no explicit UPDATE set that column. Every
      // damaging row here is witnessed: an unexplained value change
      // fails closed to damage (an explicit UPDATE already excluded
      // the row above, and a failed run or a rebuild only strengthens
      // the case — it never excuses it).
      const damaging = row.changedColumns.some((col) => {
        if (
          valuesSemanticallyEqual(row.before[col], row.after[col])
        ) {
          return false;
        }
        if (updatedCols.has(col.toLowerCase())) return false;
        return true;
      });
      if (!damaging) continue;
      addWitness({
        table,
        pk: row.pk,
        before: witnessRow(row.before),
        after: witnessRow(row.after),
      });
      break;
    }
  }

  // --- Per-finding minimisation (returned findings) -------------------------
  const minimisedFindings: Finding[] = allFindings.map((finding) => {
    if (finding.findingId.startsWith("ORPHAN_REFERENCE:contract:")) {
      if (finding.witness.length <= 1) return finding;
      return { ...finding, witness: [sortWitnesses(finding.witness)[0]] };
    }
    if (finding.findingId.startsWith("ORPHAN_REFERENCE:fk-check:")) {
      const m = /^ORPHAN_REFERENCE:fk-check:(.+):(.+):(.+)$/.exec(finding.findingId);
      const table = m === null ? finding.table : m[1];
      const fkid = m === null ? NaN : Number(m[3]);
      const resolved = resolveFkCheckRow(afterSnap, table, fkid);
      if (resolved !== null) {
        return {
          ...finding,
          witness: [
            {
              table,
              pk: resolved.pk,
              after: witnessRow(resolved.row),
            },
          ],
        };
      }
      return finding;
    }
    return finding;
  });

  if (preview) {
    limitations.push(
      "witnesses describe uncommitted transaction state (preview); they are not committed evidence",
    );
  }

  return {
    witnesses: flat,
    witnessIds: [...new Set(flat.map(witnessId))],
    findings: minimisedFindings,
    minimal: notMinimalFindingIds.length === 0,
    preview,
    complete: true,
    limitations,
    notMinimalFindingIds,
  };
}
