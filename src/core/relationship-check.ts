// P041 MigrationDrill — foreign-key / relationship oracle (T008).
//
// Pure function over a T006 runner result: it judges the COMMITTED
// after-state (afterRollback when the runner rolled a still-open
// transaction back, otherwise after) against the fixture's pre-migration
// relationship contracts. Source of truth: PROJECT_BOOK.md §10.4
// (run `PRAGMA foreign_key_check` AND check the fixture relationship
// contracts; a deleted FK definition must not make an empty
// foreign_key_check read as safe) and §6.1/§7.3 (unprovable state fails
// closed, never defaults to safe); IMPLEMENTATION_PLAN.md §5 T008 card.
//
// Two independent sources, both always executed:
//   1. `PRAGMA foreign_key_check` rows carried in the after capture —
//      one ORPHAN_REFERENCE finding per violation row (MDD-24 shape:
//      the FK was retargeted at a nonexistent parent, the contract
//      still resolves, and only foreign_key_check sees the break).
//   2. The fixture relationship contracts, via the runner's
//      `contractChecks` (MDD-07 shape: the FK was retargeted at a
//      different parent table, foreign_key_check is empty, and only
//      the contract exposes the 2 orphans). One ORPHAN_REFERENCE
//      finding per contract with orphans, witnessed by the runner's
//      sample orphan rows.
//
// Fail-closed rules (never silently report "0 orphans"):
//   - A contract whose `orphanCount` is null (child or parent table
//     gone after the migration — MDD-01/MDD-02, where the parent was
//     dropped) is UNPROVABLE: an IDENTITY_MAPPING_UNCERTAIN finding
//     is emitted, `complete` becomes false, and no orphan count is
//     claimed for that contract.
//   - An incomplete after capture (or an uncommitted preview with no
//     committed capture) yields no findings at all and complete=false.
//   - `foreign_key_check` rows are identified by rowid, and the
//     runner's state capture carries no rowid column, so those
//     findings carry no row-level witness. That is stated in
//     `limitations` rather than papered over with a guessed row;
//     the contract-oracle findings next to them do carry row
//     witnesses. (Row-level witness extraction is T009's job.)
//
// Determinism: violations are sorted by (table, rowid, fkid),
// contracts are visited in fixture order, and sample orphans are
// sorted by canonical primary key, so the same input always yields
// byte-identical JSON.

import type {
  Finding,
  FixtureSpec,
  RelationshipContract,
} from "./types";
import {
  canonicalPrimaryKey,
  committedAfterCapture,
  normalizeSnapshot,
  pkRecord,
  witnessRow,
  type NormalizedSnapshot,
  type NormalizedTable,
  type RowRecord,
} from "./snapshot";
import { parseTableDefinition } from "./schema-diff";
import type {
  ForeignKeyViolation,
  RunnerResult,
} from "../worker/sql-runner";

/** One relationship contract as judged on the committed after-state. */
export type ContractOrphanResult = {
  contractIndex: number;
  childTable: string;
  childColumns: string[];
  parentTable: string;
  parentColumns: string[];
  onDelete: RelationshipContract["onDelete"];
  childExists: boolean;
  parentExists: boolean;
  /** Null when the runner could not check the contract (table gone). */
  orphanCount: number | null;
  /** Contract orphans in the before-state, null when uncheckable. */
  orphansBefore: number | null;
  /**
   * Diagnostic only (never part of the verdict): whether the after
   * CREATE TABLE of the child still declares an FK to this parent.
   * Null when the child table is gone or has no usable CREATE text.
   * False is the FK-removal / FK-retarget evidence (MDD-07, MDD-24).
   */
  fkDefinitionPresent: boolean | null;
  /** Null when the contract was checkable; otherwise why not. */
  unprovableReason: string | null;
  /** Deterministic witness rows for the contract's orphans (max 5). */
  sampleOrphans: RowRecord[];
};

/** Result of the relationship oracle over one runner result. */
export type RelationshipCheckResult = {
  findings: Finding[];
  /** Sorted foreign_key_check rows from the committed after capture. */
  foreignKeyViolations: ForeignKeyViolation[];
  /** Sum of the checkable contracts' orphan counts. */
  orphanReferences: number;
  contracts: ContractOrphanResult[];
  /** Contracts that could not be proved (orphanCount null / missing). */
  unprovableContracts: ContractOrphanResult[];
  /** True when foreign_key_check returned no rows. */
  foreignKeyCheckEmpty: boolean;
  foreignKeysEnabled: boolean | null;
  /** False when a capture was incomplete or any contract is unprovable. */
  complete: boolean;
  limitations: string[];
};

function emptyResult(limitations: string[]): RelationshipCheckResult {
  return {
    findings: [],
    foreignKeyViolations: [],
    orphanReferences: 0,
    contracts: [],
    unprovableContracts: [],
    foreignKeyCheckEmpty: true,
    foreignKeysEnabled: null,
    complete: false,
    limitations,
  };
}

/** Sort key for a foreign_key_check row: table, then rowid, then fkid. */
function violationSortKey(v: ForeignKeyViolation): string {
  return JSON.stringify([v.table, String(v.rowid), String(v.fkid)]);
}

/** Sort key for one captured row: canonical PK, then canonical values. */
function rowSortKey(
  pkColumns: string[],
  row: RowRecord,
): string {
  const values = Object.keys(row)
    .sort()
    .map((c) => [c, row[c] === undefined ? null : row[c]]);
  return JSON.stringify([
    canonicalPrimaryKey(pkColumns, row),
    values.map(([c, v]) => [c, v instanceof Uint8Array ? [...v] : v]),
  ]);
}

/**
 * Whether the child's after CREATE TABLE still declares an FK to the
 * contracted parent on the contracted columns. Diagnostic only.
 */
function fkDefinitionPresent(
  after: NormalizedSnapshot,
  contract: RelationshipContract,
): boolean | null {
  const child = after.tables.get(contract.childTable);
  if (child === undefined) return null;
  const parsed = parseTableDefinition(child.createSql);
  if (parsed === null) return null;
  const wantCols = contract.childColumns.map((c) => c.toLowerCase());
  const wantParent = contract.parentTable.toLowerCase();
  const wantParentCols = contract.parentColumns.map((c) =>
    c.toLowerCase(),
  );
  return parsed.foreignKeys.some(
    (fk) =>
      fk.parentTable.toLowerCase() === wantParent &&
      fk.columns.map((c) => c.toLowerCase()).join(",") ===
        wantCols.join(",") &&
      fk.parentColumns.map((c) => c.toLowerCase()).join(",") ===
        wantParentCols.join(","),
  );
}

/**
 * Check foreign-key relationships for one run. Pure function: no SQL,
 * no Worker. Input is the runner result plus the fixture spec; the
 * judged state is the committed after capture.
 */
export function checkRelationships(
  result: RunnerResult,
  spec: FixtureSpec,
): RelationshipCheckResult {
  const after = normalizeSnapshot(committedAfterCapture(result), spec);
  const before = normalizeSnapshot(result.before, spec);
  if (!after.complete) {
    return emptyResult([
      ...after.limitations,
      "relationship check is unprovable: the committed after capture is incomplete",
    ]);
  }
  if (after.uncommittedPreview) {
    return emptyResult([
      ...after.limitations,
      "relationship check is unprovable: the judged capture is an uncommitted transaction preview with no committed capture",
    ]);
  }

  const limitations: string[] = [...after.limitations];
  const findings: Finding[] = [];

  // Source 1: PRAGMA foreign_key_check (always executed).
  const foreignKeyViolations = [...after.foreignKeyViolations].sort(
    (a, b) =>
      violationSortKey(a) < violationSortKey(b)
        ? -1
        : violationSortKey(a) > violationSortKey(b)
          ? 1
          : 0,
  );
  for (const violation of foreignKeyViolations) {
    findings.push({
      findingId: `ORPHAN_REFERENCE:fk-check:${violation.table}:${String(violation.rowid)}:${String(violation.fkid)}`,
      kind: "ORPHAN_REFERENCE",
      severity: "high",
      table: violation.table,
      summary:
        `PRAGMA foreign_key_check reports a violation in table ${violation.table} ` +
        `(rowid ${String(violation.rowid)}, fkid ${String(violation.fkid)}): ` +
        `the row references a parent row that does not exist`,
      // No row-level witness: the capture carries no rowid column,
      // so the violating row cannot be identified without guessing.
      witness: [],
    });
  }
  if (foreignKeyViolations.length > 0) {
    limitations.push(
      "foreign_key_check violations are identified by rowid; the state capture carries no rowid column, so those findings carry no row-level witness — see the contract-oracle findings for row evidence",
    );
  }

  // Source 2: fixture relationship contracts (always executed,
  // independent of whether the FK definition still exists).
  const contracts: ContractOrphanResult[] = [];
  const unprovableContracts: ContractOrphanResult[] = [];
  let orphanReferences = 0;
  for (const [contractIndex, contract] of spec.relationshipContracts.entries()) {
    const check = after.contractChecks.find(
      (c) => c.contractIndex === contractIndex,
    );
    const beforeCheck = before.contractChecks.find(
      (c) => c.contractIndex === contractIndex,
    );
    const base = {
      contractIndex,
      childTable: contract.childTable,
      childColumns: [...contract.childColumns],
      parentTable: contract.parentTable,
      parentColumns: [...contract.parentColumns],
      onDelete: contract.onDelete,
      childExists: check?.childExists ?? false,
      parentExists: check?.parentExists ?? false,
      orphansBefore: before.complete
        ? (beforeCheck?.orphanCount ?? null)
        : null,
      fkDefinitionPresent: fkDefinitionPresent(after, contract),
      sampleOrphans: [] as RowRecord[],
    };
    if (check === undefined || check.orphanCount === null) {
      const missing =
        check === undefined
          ? "no contract check was captured"
          : !check.childExists && !check.parentExists
            ? `both tables ${contract.childTable} and ${contract.parentTable} are absent after the migration`
            : !check.childExists
              ? `child table ${contract.childTable} is absent after the migration`
              : `parent table ${contract.parentTable} is absent after the migration`;
      const entry: ContractOrphanResult = {
        ...base,
        orphanCount: null,
        unprovableReason: missing,
      };
      contracts.push(entry);
      unprovableContracts.push(entry);
      findings.push({
        findingId: `RELATIONSHIP_UNPROVABLE:${contract.childTable}->${contract.parentTable}`,
        kind: "IDENTITY_MAPPING_UNCERTAIN",
        severity: "high",
        table: contract.childTable,
        summary:
          `relationship ${contract.childTable}(${contract.childColumns.join(", ")}) -> ` +
          `${contract.parentTable}(${contract.parentColumns.join(", ")}) cannot be proved: ${missing}; ` +
          `an empty foreign_key_check must not be read as this relationship being safe`,
        witness: [],
      });
      limitations.push(
        `relationship ${contract.childTable} -> ${contract.parentTable} is unprovable: ${missing}`,
      );
      continue;
    }
    orphanReferences += check.orphanCount;
    // Sample orphans, deterministically ordered by canonical PK.
    const childTable = after.tables.get(contract.childTable);
    const pkColumns =
      childTable === undefined
        ? [...contract.childColumns]
        : [...childTable.pkColumns];
    const samples = [...check.sampleOrphans]
      .map((row) => row as RowRecord)
      .sort((a, b) =>
        rowSortKey(pkColumns, a) < rowSortKey(pkColumns, b)
          ? -1
          : rowSortKey(pkColumns, a) > rowSortKey(pkColumns, b)
            ? 1
            : 0,
      );
    const entry: ContractOrphanResult = {
      ...base,
      orphanCount: check.orphanCount,
      unprovableReason: null,
      sampleOrphans: samples,
    };
    contracts.push(entry);
    if (check.orphanCount > 0) {
      const fkNote =
        entry.fkDefinitionPresent === false
          ? ` The after schema no longer declares this foreign key (FK removed or retargeted), so foreign_key_check alone cannot see the break.`
          : entry.fkDefinitionPresent === true
            ? ` The after schema still declares this foreign key.`
            : ``;
      findings.push({
        findingId: `ORPHAN_REFERENCE:contract:${contract.childTable}->${contract.parentTable}`,
        kind: "ORPHAN_REFERENCE",
        severity: "high",
        table: contract.childTable,
        summary:
          `${check.orphanCount} row(s) in ${contract.childTable} reference ` +
          `a missing ${contract.parentTable}(${contract.parentColumns.join(", ")}) key ` +
          `via ${contract.childColumns.join(", ")}.${fkNote}`,
        witness: samples.map((row) => ({
          table: contract.childTable,
          pk: pkRecord(pkColumns, row),
          after: witnessRow(row),
        })),
      });
    }
  }

  // Deterministic finding order: fk-check findings first (sorted by
  // violation key), then contract findings in fixture order — the
  // order they were pushed above already satisfies this.
  return {
    findings,
    foreignKeyViolations,
    orphanReferences,
    contracts,
    unprovableContracts,
    foreignKeyCheckEmpty: foreignKeyViolations.length === 0,
    foreignKeysEnabled: after.foreignKeysEnabled,
    complete: unprovableContracts.length === 0,
    limitations,
  };
}
