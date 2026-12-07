// P041 MigrationDrill — JSON report export (T010).
//
// Thin export layer over the frozen `migrationdrill.report/v1`
// contract (docs/REPORT_SCHEMA.md): serialise, validate, and — in a
// browser only — trigger a file download via Blob + anchor. Nothing
// here writes localStorage, IndexedDB, or any other persistence
// (PROJECT_BOOK.md §13.1, FR-13): the report is offered as a file
// the user chooses to save, and the in-memory database is destroyed
// by the runner regardless.
//
// The report JSON never contains the full migration SQL text, only
// its SHA-256 (book §7.2, §11.4). A caller that wants the SQL kept
// alongside the report must download it as a SEPARATE file via
// buildMigrationSqlDownload — it is never embedded in the report
// JSON, not even as an opt-in field, because the frozen schema sets
// additionalProperties: false.

import {
  REPORT_SCHEMA_VERSION,
  SYNTHETIC_PREVIEW_DISCLAIMER,
  isMigrationDrillReport,
  type MigrationDrillReport,
} from "../core/types";

/** The 18 frozen field names of migrationdrill.report/v1. */
export const REPORT_FIELD_NAMES: readonly string[] = [
  "schemaVersion",
  "runId",
  "fixtureId",
  "sqliteVersion",
  "migrationSha256",
  "startedAt",
  "durationMs",
  "executionStatus",
  "sqliteError",
  "transactionOpenAfterError",
  "impactStatus",
  "tableDiffs",
  "rowDiffSummary",
  "relationshipFindings",
  "constraintFindings",
  "findings",
  "witnesses",
  "limitations",
];

/** MIME type of an exported report file. */
export const REPORT_MIME_TYPE = "application/json" as const;

/** MIME type of a separately downloaded migration SQL file. */
export const SQL_MIME_TYPE = "text/plain" as const;

/** File-name safe version of a run/fixture id (anything unsafe → "-"). */
function safeFilePart(value: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9._-]+/g, "-");
  return cleaned.length > 0 ? cleaned : "run";
}

/** Deterministic file name for an exported report. */
export function reportFilename(report: MigrationDrillReport): string {
  return `migrationdrill-report-${safeFilePart(report.fixtureId)}-${safeFilePart(report.runId)}.json`;
}

/** Deterministic file name for a separately downloaded SQL file. */
export function migrationSqlFilename(
  fixtureId: string,
  runId: string,
): string {
  return `migrationdrill-sql-${safeFilePart(fixtureId)}-${safeFilePart(runId)}.sql`;
}

/**
 * Serialise a report to its JSON text (2-space indent, trailing
 * newline). The field order is the assembly order in
 * src/core/report.ts, which follows the frozen schema field list.
 */
export function serializeReport(report: MigrationDrillReport): string {
  return `${JSON.stringify(report, null, 2)}\n`;
}

/** Result of validateReport: valid plus human-readable errors. */
export type ReportValidation = {
  valid: boolean;
  errors: string[];
};

/**
 * Validate a value as a `migrationdrill.report/v1` report. Entry
 * point for the export layer's schema check (the standalone
 * `verify:report-schema` script does the full JSON Schema pass over
 * the 30 golden reports; this is the cheap in-app gate that runs
 * before any download is offered).
 *
 * Checks, beyond the frozen `isMigrationDrillReport` type guard:
 *   - `migrationSha256` is 64 lowercase hex chars (REPORT_SCHEMA.md
 *     §5 note 6 — the type guard only checks `string`);
 *   - `startedAt` parses as an ISO 8601 date;
 *   - `limitations` carries the fixed synthetic-preview disclaimer.
 */
export function validateReport(value: unknown): ReportValidation {
  const errors: string[] = [];
  if (!isMigrationDrillReport(value)) {
    errors.push(
      `not a valid ${REPORT_SCHEMA_VERSION} report (frozen type guard failed: check schemaVersion, the 18 required fields, the status enums and the finding/witness shapes)`,
    );
    return { valid: false, errors };
  }
  if (!/^[0-9a-f]{64}$/.test(value.migrationSha256)) {
    errors.push(
      "migrationSha256 must be a 64-character lowercase hex SHA-256",
    );
  }
  // The frozen type guard checks every required field but does not
  // reject extra properties; the JSON Schema sets
  // additionalProperties: false, so this gate enforces the exact
  // 18-field key set here.
  const extraKeys = Object.keys(value).filter(
    (k) => !REPORT_FIELD_NAMES.includes(k),
  );
  if (extraKeys.length > 0) {
    errors.push(
      `additional properties are not allowed: ${extraKeys.map((k) => JSON.stringify(k)).join(", ")}`,
    );
  }
  if (Number.isNaN(Date.parse(value.startedAt))) {
    errors.push(`startedAt is not a parseable ISO 8601 date: ${value.startedAt}`);
  }
  if (!value.limitations.includes(SYNTHETIC_PREVIEW_DISCLAIMER)) {
    errors.push(
      `limitations must include the fixed disclaimer ${JSON.stringify(SYNTHETIC_PREVIEW_DISCLAIMER)}`,
    );
  }
  return { valid: errors.length === 0, errors };
}

/** A report download prepared for the browser (pure, testable). */
export type ReportDownload = {
  filename: string;
  json: string;
  mimeType: typeof REPORT_MIME_TYPE;
};

/**
 * Prepare a report download. Throws on an invalid report — an
 * invalid report is never offered as a file. The returned JSON
 * contains no migration SQL text (only the hash); callers must not
 * append SQL to it.
 */
export function buildReportDownload(
  report: MigrationDrillReport,
): ReportDownload {
  const { valid, errors } = validateReport(report);
  if (!valid) {
    throw new Error(
      `refusing to export an invalid report: ${errors.join("; ")}`,
    );
  }
  return {
    filename: reportFilename(report),
    json: serializeReport(report),
    mimeType: REPORT_MIME_TYPE,
  };
}

/**
 * Trigger the browser download for a prepared report: Blob +
 * temporary anchor click, URL revoked afterwards. Requires a
 * browser DOM (Blob, URL, document); throws a descriptive error
 * outside one instead of silently doing nothing. Writes nothing
 * to localStorage / IndexedDB / cookies.
 */
export function downloadReport(report: MigrationDrillReport): void {
  const { filename, json, mimeType } = buildReportDownload(report);
  if (
    typeof document === "undefined" ||
    typeof Blob === "undefined" ||
    typeof URL === "undefined" ||
    typeof URL.createObjectURL !== "function"
  ) {
    throw new Error(
      "downloadReport requires a browser DOM (Blob / URL / document); it cannot run in Node or a bare worker without DOM access",
    );
  }
  const blob = new Blob([json], { type: mimeType });
  const url = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** A migration SQL text prepared as a SEPARATE download. */
export type MigrationSqlDownload = {
  filename: string;
  sql: string;
  mimeType: typeof SQL_MIME_TYPE;
};

/**
 * Prepare the migration SQL as its own file. This is the only
 * opt-in route for keeping the SQL text next to a report: the SQL
 * is a separate download, never a field inside the report JSON.
 */
export function buildMigrationSqlDownload(
  migrationSql: string,
  fixtureId: string,
  runId: string,
): MigrationSqlDownload {
  return {
    filename: migrationSqlFilename(fixtureId, runId),
    sql: migrationSql,
    mimeType: SQL_MIME_TYPE,
  };
}
