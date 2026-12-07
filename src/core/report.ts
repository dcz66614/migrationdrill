// P041 MigrationDrill — JSON report assembler (T010).
//
// Pure assembly: a T006 runner result plus the T007 diffs, the T008
// oracles and the T009 witness extraction become one
// `migrationdrill.report/v1` JSON object (PROJECT_BOOK.md §11.4,
// §12; docs/REPORT_SCHEMA.md; frozen types in src/core/types.ts).
// This module executes no SQL, touches no Worker, changes no
// algorithm kernel and builds no UI. It only judges and assembles.
//
// Assembly order (book §9.1 steps 8–10):
//   1. normalise the before capture and the COMMITTED after capture
//      (afterRollback when the runner rolled an open transaction
//      back, otherwise after — snapshot.committedAfterCapture);
//   2. diffSchema / diffRows (T007), checkRelationships /
//      checkInvariants (T008), extractWitnesses (T009);
//   3. derive the two independent status axes (book §6.1);
//   4. emit the 18 frozen fields, in schema order.
//
// Impact derivation (see deriveImpactStatus): the damage-vs-intent
// rules live in T009 — the run-level minimal witness list IS the
// damage judgement (an explicit DELETE on a successful run is
// intended, a moved row is not lost, a type-only value change is
// not damage). The report does not re-implement those rules: a
// finding counts towards impact only when at least one of its
// witness records is in the extractor's flat witness list. That is
// what makes the report agree with the T005 golden oracle
// (e.g. MDD-01 DATA_LOSS, MDD-06 NO_KNOWN_DAMAGE, MDD-07
// RELATIONSHIP_BREAK, MDD-08 MIXED).
//
// Fail-closed (book §6.1, plan §7.3): INCOMPLETE execution, an
// incomplete capture/diff/extraction, or row/schema identity
// uncertainty (finding ids starting `IDENTITY_MAPPING_UNCERTAIN:`)
// all yield UNPROVABLE — never NO_KNOWN_DAMAGE. A T008
// `RELATIONSHIP_UNPROVABLE:` finding (a contract that cannot be
// checked because its child or parent table is gone) does NOT by
// itself flip the run to UNPROVABLE: the table drop that caused it
// is already proven damage (MDD-01/02/03 carry that finding and
// are DATA_LOSS in the golden oracle). It only forces UNPROVABLE
// when no damage is proven at all and an oracle could not be
// completed — claiming "no known damage" while an oracle is
// missing would be a false clean bill.
//
// The report schema has no `preview` field (additionalProperties:
// false), so an uncommitted preview is labelled in `limitations`
// with a `preview:` entry. Likewise the report never contains the
// full migration SQL text — only `migrationSha256` (book §7.2,
// §11.4); the SQL hash is computed by the caller with sha256Hex
// and passed in.

import {
  FINDING_KINDS,
  REPORT_SCHEMA_VERSION,
  SYNTHETIC_PREVIEW_DISCLAIMER,
  type ExecutionStatus,
  type Finding,
  type FindingKind,
  type FixtureSpec,
  type ImpactStatus,
  type MigrationDrillReport,
  type TableDiff,
  type WitnessRecord,
} from "./types";
import {
  committedAfterCapture,
  normalizeSnapshot,
} from "./snapshot";
import { diffSchema, type SchemaDiffResult } from "./schema-diff";
import { diffRows, type RowDiffResult } from "./row-diff";
import {
  checkRelationships,
  type RelationshipCheckResult,
} from "./relationship-check";
import {
  checkInvariants,
  type InvariantCheckResult,
} from "./invariant-check";
import {
  extractWitnesses,
  type WitnessExtractionResult,
} from "./witness";
import type { RunnerResult } from "../worker/sql-runner";

// ---------------------------------------------------------------------------
// SHA-256 of the migration SQL (T002 contract: lowercase hex, 64 chars)
// ---------------------------------------------------------------------------

/**
 * SHA-256 (hex) of the migration SQL text, via Web Crypto. Available
 * in browsers, Dedicated Workers and Node 19+. The report carries
 * only this hash — never the SQL text itself (book §7.2, §11.4).
 */
export async function sha256Hex(text: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (subtle === undefined) {
    throw new Error(
      "sha256Hex requires Web Crypto (globalThis.crypto.subtle), which is unavailable in this environment",
    );
  }
  const digest = await subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

// ---------------------------------------------------------------------------
// Canonical witness identity (for intersecting findings with the flat list)
// ---------------------------------------------------------------------------

/** Canonical JSON with sorted object keys (deterministic dedup key). */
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

/**
 * Identity of one witness record: table + PK + row versions. Same
 * shape as the dedup key in witness.ts, so a finding's witness and
 * the extractor's flat witness for the same row compare equal.
 */
export function witnessKey(witness: WitnessRecord): string {
  return canonicalJson([
    witness.table,
    witness.pk,
    witness.before ?? null,
    witness.after ?? null,
  ]);
}

// ---------------------------------------------------------------------------
// Impact derivation (data-impact axis, book §6.1)
// ---------------------------------------------------------------------------

/** Damage class of one finding kind (frozen kinds only). */
function damageClassOf(kind: FindingKind): ImpactStatus | null {
  switch (kind) {
    case "TABLE_DATA_DROPPED":
    case "ROW_DELETED":
    case "COLUMN_VALUE_DROPPED":
    case "ROW_VALUE_CHANGED":
      return "DATA_LOSS";
    case "ORPHAN_REFERENCE":
      return "RELATIONSHIP_BREAK";
    case "UNIQUE_VIOLATION":
    case "INVARIANT_FAILED":
      return "CONSTRAINT_REGRESSION";
    case "IDENTITY_MAPPING_UNCERTAIN":
      return null;
    default:
      return null;
  }
}

/** Input to the impact derivation: the stage results, not raw rows. */
export type ImpactDerivationInput = {
  executionStatus: ExecutionStatus;
  schemaDiff: SchemaDiffResult;
  rowDiff: RowDiffResult;
  relationships: RelationshipCheckResult;
  invariants: InvariantCheckResult;
  extraction: WitnessExtractionResult;
};

/**
 * Derive the data-impact axis from the stage results. See the module
 * header for the fail-closed rules. `RELATIONSHIP_UNPROVABLE:`
 * findings and unprovable contracts/invariants force UNPROVABLE
 * only when no damage class is proven — a dropped table already
 * proves DATA_LOSS, and must not be overwritten by the relationship
 * oracle's "cannot check this contract" note about the same drop.
 */
export function deriveImpactStatus(
  input: ImpactDerivationInput,
): ImpactStatus {
  const { executionStatus, schemaDiff, rowDiff, extraction } = input;

  // A run that did not finish proves nothing about the data.
  if (executionStatus === "INCOMPLETE") return "UNPROVABLE";

  // An incomplete capture / diff / extraction is unprovable, never
  // a clean bill. (relationships/invariants `complete` are NOT in
  // this list on purpose: they go false whenever a contract or
  // invariant is uncheckable because a table is gone — which is
  // itself proven damage, handled by the damage classes below.)
  if (!schemaDiff.complete || !rowDiff.complete || !extraction.complete) {
    return "UNPROVABLE";
  }

  // Row/schema identity uncertainty: the row matching itself cannot
  // be trusted, so no impact claim can be made. (Only the
  // `IDENTITY_MAPPING_UNCERTAIN:` ids from schema-diff/row-diff;
  // the relationship oracle's `RELATIONSHIP_UNPROVABLE:` ids are a
  // different signal — see the module header.)
  if (
    extraction.findings.some(
      (f) =>
        f.kind === "IDENTITY_MAPPING_UNCERTAIN" &&
        f.findingId.startsWith("IDENTITY_MAPPING_UNCERTAIN:"),
    )
  ) {
    return "UNPROVABLE";
  }

  // Damage-proving findings: at least one witness record in the
  // extractor's run-level minimal flat list.
  const flatKeys = new Set(extraction.witnesses.map(witnessKey));
  const classes = new Set<ImpactStatus>();
  for (const finding of extraction.findings) {
    if (!FINDING_KINDS.includes(finding.kind)) continue;
    const provesDamage = finding.witness.some((w) =>
      flatKeys.has(witnessKey(w)),
    );
    if (!provesDamage) continue;
    const damageClass = damageClassOf(finding.kind);
    if (damageClass !== null) classes.add(damageClass);
  }

  if (classes.size > 1) return "MIXED";
  if (classes.size === 1) return [...classes][0] as ImpactStatus;

  // No damage class proven. An oracle that could not be completed
  // (a contract or invariant left unprovable) must fail closed —
  // the run cannot be called undamaged on an unchecked oracle.
  if (
    input.relationships.unprovableContracts.length > 0 ||
    input.invariants.unprovableCount > 0
  ) {
    return "UNPROVABLE";
  }
  // Witnesses prove damage the findings cannot classify: do not
  // silently drop the damage, fail closed instead.
  if (extraction.witnesses.length > 0) return "UNPROVABLE";
  return "NO_KNOWN_DAMAGE";
}

// ---------------------------------------------------------------------------
// Assembly
// ---------------------------------------------------------------------------

/** Input to the report assembler. */
export type ReportAssemblyInput = {
  /** The T006 runner result for one run. */
  result: RunnerResult;
  /** The fixture the run was executed against. */
  spec: FixtureSpec;
  /** SHA-256 (hex) of the migration SQL — see sha256Hex. */
  migrationSha256: string;
  /** SQLite engine version string, e.g. "3.54.1". */
  sqliteVersion: string;
  /** Defaults to result.runId. */
  runId?: string;
  /** ISO 8601 start time; defaults to now. */
  startedAt?: string;
};

/** Deduplicate limitation strings, keeping first-seen order. */
function dedupLimitations(limitations: string[]): string[] {
  return [...new Set(limitations.filter((s) => s.length > 0))];
}

/**
 * Assemble one `migrationdrill.report/v1` report. Pure function:
 * normalises the captures, runs the T007 diffs, the T008 oracles
 * and the T009 witness extraction, derives the two status axes,
 * and emits the 18 frozen fields. Throws when the fixture does not
 * match the runner result, or when the migration hash is not a
 * 64-char lowercase hex SHA-256 (REPORT_SCHEMA.md §5 note 6).
 */
export function assembleReport(
  input: ReportAssemblyInput,
): MigrationDrillReport {
  const { result, spec, migrationSha256, sqliteVersion } = input;
  if (spec.fixtureId !== result.fixtureId) {
    throw new Error(
      `fixture mismatch: spec is ${spec.fixtureId} but runner result is for ${result.fixtureId}`,
    );
  }
  if (!/^[0-9a-f]{64}$/.test(migrationSha256)) {
    throw new Error(
      "migrationSha256 must be a 64-character lowercase hex SHA-256",
    );
  }
  if (sqliteVersion.length === 0) {
    throw new Error("sqliteVersion must not be empty");
  }

  const beforeSnap = normalizeSnapshot(result.before, spec);
  const committedSnap = normalizeSnapshot(
    committedAfterCapture(result),
    spec,
  );
  const schemaDiff = diffSchema(beforeSnap, committedSnap, spec);
  const rowDiff = diffRows(beforeSnap, committedSnap, spec);
  const relationships = checkRelationships(result, spec);
  const invariants = checkInvariants(result, spec);
  const extraction = extractWitnesses({
    result,
    spec,
    schemaDiff,
    rowDiff,
    relationships,
    invariants,
  });

  // Findings: the extractor's per-finding minimal list, restricted
  // to the 8 frozen FindingKinds. Row-diff emits one finding per
  // row change, including ROW_INSERTED — that kind is not in the
  // frozen contract (insertions are not damage) and would fail
  // schema validation, so it is excluded here, not in the diff.
  const findings: Finding[] = extraction.findings.filter((f) =>
    FINDING_KINDS.includes(f.kind),
  );
  const relationshipFindings = findings.filter(
    (f) => f.kind === "ORPHAN_REFERENCE",
  );
  const constraintFindings = findings.filter(
    (f) => f.kind === "UNIQUE_VIOLATION" || f.kind === "INVARIANT_FAILED",
  );

  const impactStatus = deriveImpactStatus({
    executionStatus: result.executionStatus,
    schemaDiff,
    rowDiff,
    relationships,
    invariants,
    extraction,
  });

  const limitations: string[] = [SYNTHETIC_PREVIEW_DISCLAIMER];
  limitations.push(
    ...schemaDiff.limitations,
    ...rowDiff.limitations,
    ...relationships.limitations,
    ...invariants.limitations,
    ...extraction.limitations,
  );
  if (result.executionStatus === "INCOMPLETE") {
    limitations.push(
      `run incomplete: ${result.incompleteReason ?? "unknown reason"}; the impact is unprovable, not "no known damage"`,
    );
  }
  if (result.transactionOpenAfterError) {
    limitations.push(
      "preview: the migration failed while an explicit transaction was still open; the failure-time snapshot describes uncommitted transaction state, which was rolled back during cleanup — this report judges committed state, not the preview",
    );
  }
  // FIX-FR1-04 (P2-R1-04): the success-path counterpart. A run that
  // SUCCEEDED with an explicit transaction still open (BEGIN; ...
  // no COMMIT) was rolled back during cleanup, so the committed state
  // this report judges is the pre-migration state — the user must be
  // told the migration did not commit. The runner’s internal flag
  // is surfaced through limitations in the v1 report.
  if (result.transactionOpenAfterRun && !result.transactionOpenAfterError) {
    limitations.push(
      "uncommitted: the migration succeeded but left an explicit transaction open (no COMMIT); it was rolled back during cleanup — this report judges committed state, not the uncommitted changes",
    );
  }

  const tableDiffs: TableDiff[] = schemaDiff.tables.map((t) => ({
    table: t.table,
    change: t.change,
    columnsAdded: [...t.columnsAdded],
    columnsRemoved: [...t.columnsRemoved],
  }));

  return {
    schemaVersion: REPORT_SCHEMA_VERSION,
    runId: input.runId ?? result.runId,
    fixtureId: result.fixtureId,
    sqliteVersion,
    migrationSha256,
    startedAt: input.startedAt ?? new Date().toISOString(),
    durationMs: result.durationMs,
    executionStatus: result.executionStatus,
    sqliteError: result.sqliteError,
    transactionOpenAfterError: result.transactionOpenAfterError,
    impactStatus,
    tableDiffs,
    rowDiffSummary: { ...rowDiff.summary },
    relationshipFindings,
    constraintFindings,
    findings,
    witnesses: [...extraction.witnesses],
    limitations: dedupLimitations(limitations),
  };
}

/** Input to the async convenience assembler (hashes the SQL first). */
export type ReportForSqlInput = {
  result: RunnerResult;
  spec: FixtureSpec;
  migrationSql: string;
  sqliteVersion: string;
  runId?: string;
  startedAt?: string;
};

/**
 * Hash the migration SQL with sha256Hex, then assemble the report.
 * The one place where the SQL text and its report hash are paired;
 * the report itself still never contains the SQL text.
 */
export async function assembleReportForSql(
  input: ReportForSqlInput,
): Promise<MigrationDrillReport> {
  const migrationSha256 = await sha256Hex(input.migrationSql);
  return assembleReport({
    result: input.result,
    spec: input.spec,
    migrationSha256,
    sqliteVersion: input.sqliteVersion,
    runId: input.runId,
    startedAt: input.startedAt,
  });
}
