// P041 MigrationDrill — result-view helpers (T011).
//
// Pure helpers for the result view: grouping findings, formatting
// witness identities, and the two-axis summary. The two status axes
// stay separate here exactly as in the frozen types — execution says
// whether the SQL ran, impact says what happened to the data — and
// NO_KNOWN_DAMAGE is never relabelled as "safe".

import type {
  Finding,
  MigrationDrillReport,
  WitnessRecord,
} from "../core/types";

/** Findings grouped by kind, in first-seen order. */
export function groupFindingsByKind(
  findings: Finding[],
): { kind: Finding["kind"]; items: Finding[] }[] {
  const groups: { kind: Finding["kind"]; items: Finding[] }[] = [];
  for (const f of findings) {
    const existing = groups.find((g) => g.kind === f.kind);
    if (existing) existing.items.push(f);
    else groups.push({ kind: f.kind, items: [f] });
  }
  return groups;
}

/** Findings that touch one table (graph node drill-down / witness panel). */
export function findingsForTable(
  findings: Finding[],
  table: string,
): Finding[] {
  return findings.filter((f) => f.table === table);
}

/** Witness records that touch one table. */
export function witnessesForTable(
  witnesses: WitnessRecord[],
  table: string,
): WitnessRecord[] {
  return witnesses.filter((w) => w.table === table);
}

/** Stable display id of a witness record: `table:pk-json`. */
export function witnessDisplayId(witness: WitnessRecord): string {
  return `${witness.table}:${JSON.stringify(witness.pk)}`;
}

/** Human-readable one-line summary of a witness's before/after rows. */
export function witnessRowSummary(witness: WitnessRecord): string {
  const pk = Object.entries(witness.pk)
    .map(([k, v]) => `${k}=${String(v)}`)
    .join(", ");
  if (witness.before !== undefined && witness.after !== undefined) {
    return `${witness.table} (${pk}) — before ${JSON.stringify(witness.before)} → after ${JSON.stringify(witness.after)}`;
  }
  if (witness.before !== undefined) {
    return `${witness.table} (${pk}) — before ${JSON.stringify(witness.before)}, missing after`;
  }
  if (witness.after !== undefined) {
    return `${witness.table} (${pk}) — after ${JSON.stringify(witness.after)}, absent before`;
  }
  return `${witness.table} (${pk})`;
}

/** Counts shown on the impact card, straight from the report. */
export function impactCounts(report: MigrationDrillReport): {
  rowsDeleted: number;
  rowsInserted: number;
  rowsChanged: number;
  orphanReferences: number;
  findingCount: number;
} {
  return {
    rowsDeleted: report.rowDiffSummary.rowsDeleted,
    rowsInserted: report.rowDiffSummary.rowsInserted,
    rowsChanged: report.rowDiffSummary.rowsChanged,
    orphanReferences: report.rowDiffSummary.orphanReferences,
    findingCount: report.findings.length,
  };
}

/**
 * Plain-language note for the impact status. NO_KNOWN_DAMAGE is
 * reported as "no known damage found in these synthetic fixtures" —
 * never as a safety verdict (PROJECT_BOOK.md §15.2).
 */
export function impactNote(impactStatus: MigrationDrillReport["impactStatus"]): string {
  switch (impactStatus) {
    case "NO_KNOWN_DAMAGE":
      return "No known damage found in these synthetic fixtures. This is not a safety verdict for any real database.";
    case "DATA_LOSS":
      return "Data was lost: rows or tables present before the migration are gone afterwards.";
    case "RELATIONSHIP_BREAK":
      return "A relationship broke: child rows reference parent keys that no longer exist.";
    case "CONSTRAINT_REGRESSION":
      return "A declared constraint regressed: uniqueness, non-null or check invariants no longer hold.";
    case "MIXED":
      return "More than one kind of damage was found.";
    case "UNPROVABLE":
      return "The impact could not be proven from this run — do not read this as no damage.";
  }
}

/** Plain-language note for the execution status. */
export function executionNote(
  report: MigrationDrillReport,
): string {
  switch (report.executionStatus) {
    case "SUCCEEDED":
      return "The SQL ran to completion. A successful run can still lose data — see the impact card.";
    case "FAILED":
      return "The SQL failed. Statements before the failure may already have committed — see the impact card, not just the error.";
    case "INCOMPLETE":
      return "The run did not finish (cancelled, timed out, or the worker failed). Nothing is claimed about the data.";
  }
}
