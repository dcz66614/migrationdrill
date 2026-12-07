// P041 MigrationDrill — frozen product contract types (T002).
//
// Single owner of all cross-module types. T003–T014 use these read-only.
// Source of truth: PROJECT_BOOK.md §6.1, §10–§11 and IMPLEMENTATION_PLAN.md
// §6.1/§6.2 (SPEC 1.0.0). Field names, literals and enum values are verbatim
// from those sections. Any incompatible change needs a new ADR; downstream
// tasks must not extend these types privately.
//
// Two status axes are deliberately independent (§0.1 / §6.1 of the book):
// execution status says whether the SQL ran; impact status says what
// happened to the data. They must never be merged into one "safe" label.
// Any timeout, unreadable state, uncertain identity mapping or missing
// oracle fails closed to INCOMPLETE / UNPROVABLE — never to "no damage".

/** Report schema identifier. The only schema version in this freeze. */
export const REPORT_SCHEMA_VERSION = "migrationdrill.report/v1" as const;
export type ReportSchemaVersion = typeof REPORT_SCHEMA_VERSION;

/** Resource limits (PROJECT_BOOK.md §6 FR-02/FR-14, plan §6.2). */
export const MAX_SQL_BYTES = 262144 as const;
export const MAX_ROWS = 2000 as const;
export const RUN_TIMEOUT_MS = 5000 as const;

/** Fixed disclaimer shown with every result (PROJECT_BOOK.md §15.2). */
export const SYNTHETIC_PREVIEW_DISCLAIMER =
  "SYNTHETIC PREVIEW — NOT A PRODUCTION SAFETY CERTIFICATION" as const;

// ---------------------------------------------------------------------------
// Status axes (two independent enums — never merge)
// ---------------------------------------------------------------------------

/** Execution axis: did the migration SQL run? (book §6.1) */
export type ExecutionStatus = "SUCCEEDED" | "FAILED" | "INCOMPLETE";
export const EXECUTION_STATUSES: readonly ExecutionStatus[] = [
  "SUCCEEDED",
  "FAILED",
  "INCOMPLETE",
];

/**
 * Data-impact axis: what happened to the data? (book §6.1)
 * Independent of ExecutionStatus: SUCCEEDED SQL can still cause DATA_LOSS,
 * and FAILED SQL can still leave committed side effects behind.
 */
export type ImpactStatus =
  | "NO_KNOWN_DAMAGE"
  | "DATA_LOSS"
  | "RELATIONSHIP_BREAK"
  | "CONSTRAINT_REGRESSION"
  | "MIXED"
  | "UNPROVABLE";
export const IMPACT_STATUSES: readonly ImpactStatus[] = [
  "NO_KNOWN_DAMAGE",
  "DATA_LOSS",
  "RELATIONSHIP_BREAK",
  "CONSTRAINT_REGRESSION",
  "MIXED",
  "UNPROVABLE",
];

// ---------------------------------------------------------------------------
// Fixture model (book §10.1, §11.1; plan §6.1 — verbatim)
// ---------------------------------------------------------------------------

/** The five fixture families (book §10.2; plan §6.1). */
export type FixtureFamily =
  | "cascade"
  | "many_to_many"
  | "rebuild"
  | "constraints"
  | "transactions";
export const FIXTURE_FAMILIES: readonly FixtureFamily[] = [
  "cascade",
  "many_to_many",
  "rebuild",
  "constraints",
  "transactions",
];

/**
 * A pre-migration foreign-key relationship declared by the fixture
 * (book §10.1 "relationshipContracts", §10.4). The oracle checks this
 * contract even when the migration deletes the FK definition, so an empty
 * `PRAGMA foreign_key_check` result alone never proves the relationship safe.
 */
export type RelationshipContract = {
  /** Child table holding the referencing key. */
  childTable: string;
  /** Child key column(s), in order. */
  childColumns: string[];
  /** Referenced parent table. */
  parentTable: string;
  /** Referenced parent key column(s), in order. */
  parentColumns: string[];
  /** FK referential action recorded for the fixture (plan Day 3). */
  onDelete: "CASCADE" | "RESTRICT" | "SET NULL" | "NO ACTION" | "SET DEFAULT";
};

/** Kinds of fixture-level invariant the oracle checks (book §10.4). */
export type InvariantKind = "UNIQUE" | "NOT_NULL" | "CHECK";
export const INVARIANT_KINDS: readonly InvariantKind[] = [
  "UNIQUE",
  "NOT_NULL",
  "CHECK",
];

/**
 * One fixture-level invariant assertion (book §10.1 "invariants", §10.4).
 * Only invariants declared here are checked; the product does not claim
 * to parse arbitrary CHECK expressions. `checkSql` is used only when
 * kind is "CHECK".
 */
export type InvariantSpec = {
  /** Stable invariant id within the fixture, e.g. "INV-01". */
  invariantId: string;
  kind: InvariantKind;
  table: string;
  /** Column(s) the invariant covers, in order. */
  columns: string[];
  /** Human-readable statement of the invariant. */
  description: string;
  /** The CHECK expression, for kind "CHECK" only. */
  checkSql?: string;
};

/**
 * FixtureSpec (book §11.1, plan §6.1 — verbatim).
 * `expectedImpact` is typed `string` exactly as frozen in both spec
 * documents; T005 fills it with one of the ImpactStatus values.
 */
export type FixtureSpec = {
  fixtureId: string;
  title: string;
  family: FixtureFamily;
  schemaSql: string;
  seedSql: string;
  migrationSql: string;
  primaryKeys: Record<string, string[]>;
  relationshipContracts: RelationshipContract[];
  invariants: InvariantSpec[];
  expectedExecution: "SUCCEEDED" | "FAILED";
  expectedImpact: string;
  expectedWitnessIds: string[];
};

// ---------------------------------------------------------------------------
// Findings and witnesses (book §10.5, §11.3)
// ---------------------------------------------------------------------------

/** Finding kinds (book §11.3 — verbatim). */
export type FindingKind =
  | "TABLE_DATA_DROPPED"
  | "ROW_DELETED"
  | "COLUMN_VALUE_DROPPED"
  | "ROW_VALUE_CHANGED"
  | "ORPHAN_REFERENCE"
  | "UNIQUE_VIOLATION"
  | "INVARIANT_FAILED"
  | "IDENTITY_MAPPING_UNCERTAIN";
export const FINDING_KINDS: readonly FindingKind[] = [
  "TABLE_DATA_DROPPED",
  "ROW_DELETED",
  "COLUMN_VALUE_DROPPED",
  "ROW_VALUE_CHANGED",
  "ORPHAN_REFERENCE",
  "UNIQUE_VIOLATION",
  "INVARIANT_FAILED",
  "IDENTITY_MAPPING_UNCERTAIN",
];

/** Finding severity (book §11.3 — verbatim). */
export type FindingSeverity = "critical" | "high" | "medium" | "info";
export const FINDING_SEVERITIES: readonly FindingSeverity[] = [
  "critical",
  "high",
  "medium",
  "info",
];

/**
 * One record (or record pair) that proves a finding (book §10.5, §12.1).
 * `pk` is the canonical primary-key value tuple of the record. `before` /
 * `after` carry the row versions when the witness rule needs them
 * (ROW_VALUE_CHANGED: both versions; COLUMN_VALUE_DROPPED: `before` holds
 * the pre-migration non-null value). A witness is a record identity plus
 * its evidence versions — never a bare id string.
 */
export type WitnessRecord = {
  table: string;
  pk: Record<string, string | number | null>;
  before?: Record<string, string | number | null | boolean>;
  after?: Record<string, string | number | null | boolean>;
};

/**
 * Finding (book §11.3 — verbatim). `beforeCount` / `afterCount` are used
 * for table-level findings (e.g. TABLE_DATA_DROPPED carries the table's
 * pre-migration row count in `beforeCount`).
 */
export type Finding = {
  findingId: string;
  kind: FindingKind;
  severity: FindingSeverity;
  table: string;
  summary: string;
  beforeCount?: number;
  afterCount?: number;
  witness: WitnessRecord[];
};

// ---------------------------------------------------------------------------
// Report: migrationdrill.report/v1 (book §11.4, §12)
// ---------------------------------------------------------------------------

/** Per-table schema change (book §10.3, §11.4 "tableDiffs"). */
export type TableDiff = {
  table: string;
  change: "TABLE_ADDED" | "TABLE_DROPPED" | "TABLE_CHANGED" | "TABLE_UNCHANGED";
  columnsAdded: string[];
  columnsRemoved: string[];
};

/**
 * Row-level diff totals (book §7.1 result card: deleted / changed /
 * orphan counts; §11.4 "rowDiffSummary").
 */
export type RowDiffSummary = {
  rowsDeleted: number;
  rowsInserted: number;
  rowsChanged: number;
  orphanReferences: number;
};

/**
 * migrationdrill.report/v1 (book §11.4 — field list verbatim; §12.1).
 * Default export contains no full SQL text, only `migrationSha256`
 * (book §7.2, §11.4). `sqliteError` is null when the run did not fail
 * with a SQLite error. `startedAt` is an ISO 8601 timestamp.
 */
export type MigrationDrillReport = {
  schemaVersion: ReportSchemaVersion;
  runId: string;
  fixtureId: string;
  sqliteVersion: string;
  migrationSha256: string;
  startedAt: string;
  durationMs: number;
  executionStatus: ExecutionStatus;
  sqliteError: string | null;
  transactionOpenAfterError: boolean;
  impactStatus: ImpactStatus;
  tableDiffs: TableDiff[];
  rowDiffSummary: RowDiffSummary;
  relationshipFindings: Finding[];
  constraintFindings: Finding[];
  findings: Finding[];
  witnesses: WitnessRecord[];
  limitations: string[];
};

// ---------------------------------------------------------------------------
// Runtime guards (used by the contract tests; T002 freezes the shapes,
// these guards let callers reject values that are not in the contract)
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === "string");
}

export function isExecutionStatus(value: unknown): value is ExecutionStatus {
  return (
    typeof value === "string" &&
    (EXECUTION_STATUSES as readonly string[]).includes(value)
  );
}

export function isImpactStatus(value: unknown): value is ImpactStatus {
  return (
    typeof value === "string" &&
    (IMPACT_STATUSES as readonly string[]).includes(value)
  );
}

export function isFindingKind(value: unknown): value is FindingKind {
  return (
    typeof value === "string" &&
    (FINDING_KINDS as readonly string[]).includes(value)
  );
}

export function isFindingSeverity(value: unknown): value is FindingSeverity {
  return (
    typeof value === "string" &&
    (FINDING_SEVERITIES as readonly string[]).includes(value)
  );
}

export function isFixtureFamily(value: unknown): value is FixtureFamily {
  return (
    typeof value === "string" &&
    (FIXTURE_FAMILIES as readonly string[]).includes(value)
  );
}

export function isWitnessRecord(value: unknown): value is WitnessRecord {
  if (!isRecord(value)) return false;
  if (typeof value.table !== "string") return false;
  if (!isRecord(value.pk)) return false;
  if (
    !Object.values(value.pk).every(
      (v) => typeof v === "string" || typeof v === "number" || v === null,
    )
  ) {
    return false;
  }
  for (const key of ["before", "after"] as const) {
    if (value[key] !== undefined && !isRecord(value[key])) return false;
  }
  return true;
}

export function isFinding(value: unknown): value is Finding {
  if (!isRecord(value)) return false;
  return (
    typeof value.findingId === "string" &&
    isFindingKind(value.kind) &&
    isFindingSeverity(value.severity) &&
    typeof value.table === "string" &&
    typeof value.summary === "string" &&
    (value.beforeCount === undefined ||
      typeof value.beforeCount === "number") &&
    (value.afterCount === undefined ||
      typeof value.afterCount === "number") &&
    Array.isArray(value.witness) &&
    value.witness.every(isWitnessRecord)
  );
}

function isTableDiff(value: unknown): value is TableDiff {
  if (!isRecord(value)) return false;
  return (
    typeof value.table === "string" &&
    (value.change === "TABLE_ADDED" ||
      value.change === "TABLE_DROPPED" ||
      value.change === "TABLE_CHANGED" ||
      value.change === "TABLE_UNCHANGED") &&
    isStringArray(value.columnsAdded) &&
    isStringArray(value.columnsRemoved)
  );
}

function isRowDiffSummary(value: unknown): value is RowDiffSummary {
  if (!isRecord(value)) return false;
  return (
    typeof value.rowsDeleted === "number" &&
    typeof value.rowsInserted === "number" &&
    typeof value.rowsChanged === "number" &&
    typeof value.orphanReferences === "number"
  );
}

export function isFixtureSpec(value: unknown): value is FixtureSpec {
  if (!isRecord(value)) return false;
  return (
    typeof value.fixtureId === "string" &&
    typeof value.title === "string" &&
    isFixtureFamily(value.family) &&
    typeof value.schemaSql === "string" &&
    typeof value.seedSql === "string" &&
    typeof value.migrationSql === "string" &&
    isRecord(value.primaryKeys) &&
    Object.values(value.primaryKeys).every(isStringArray) &&
    Array.isArray(value.relationshipContracts) &&
    value.relationshipContracts.every((c) => {
      if (!isRecord(c)) return false;
      return (
        typeof c.childTable === "string" &&
        isStringArray(c.childColumns) &&
        typeof c.parentTable === "string" &&
        isStringArray(c.parentColumns) &&
        (c.onDelete === "CASCADE" ||
          c.onDelete === "RESTRICT" ||
          c.onDelete === "SET NULL" ||
          c.onDelete === "NO ACTION" ||
          c.onDelete === "SET DEFAULT")
      );
    }) &&
    Array.isArray(value.invariants) &&
    value.invariants.every((inv) => {
      if (!isRecord(inv)) return false;
      return (
        typeof inv.invariantId === "string" &&
        (inv.kind === "UNIQUE" ||
          inv.kind === "NOT_NULL" ||
          inv.kind === "CHECK") &&
        typeof inv.table === "string" &&
        isStringArray(inv.columns) &&
        typeof inv.description === "string" &&
        (inv.checkSql === undefined || typeof inv.checkSql === "string")
      );
    }) &&
    (value.expectedExecution === "SUCCEEDED" ||
      value.expectedExecution === "FAILED") &&
    typeof value.expectedImpact === "string" &&
    isStringArray(value.expectedWitnessIds)
  );
}

export function isMigrationDrillReport(
  value: unknown,
): value is MigrationDrillReport {
  if (!isRecord(value)) return false;
  return (
    value.schemaVersion === REPORT_SCHEMA_VERSION &&
    typeof value.runId === "string" &&
    typeof value.fixtureId === "string" &&
    typeof value.sqliteVersion === "string" &&
    typeof value.migrationSha256 === "string" &&
    typeof value.startedAt === "string" &&
    typeof value.durationMs === "number" &&
    isExecutionStatus(value.executionStatus) &&
    (value.sqliteError === null || typeof value.sqliteError === "string") &&
    typeof value.transactionOpenAfterError === "boolean" &&
    isImpactStatus(value.impactStatus) &&
    Array.isArray(value.tableDiffs) &&
    value.tableDiffs.every(isTableDiff) &&
    isRowDiffSummary(value.rowDiffSummary) &&
    Array.isArray(value.relationshipFindings) &&
    value.relationshipFindings.every(isFinding) &&
    Array.isArray(value.constraintFindings) &&
    value.constraintFindings.every(isFinding) &&
    Array.isArray(value.findings) &&
    value.findings.every(isFinding) &&
    Array.isArray(value.witnesses) &&
    value.witnesses.every(isWitnessRecord) &&
    isStringArray(value.limitations)
  );
}
