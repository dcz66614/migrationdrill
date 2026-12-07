// P041 MigrationDrill — schema diff (T007; index capture T006-FIX-1).
//
// Deterministic structural comparison of the before/after snapshots:
// tables, columns, primary keys, foreign keys and unique constraints,
// from the CREATE TABLE text the T006 runner captured in
// `sqlite_master`, plus the captured index entries (book §10.3:
// `PRAGMA index_list` / `PRAGMA index_info` / `sqlite_master`).
// Source of truth: PROJECT_BOOK.md §10.3 (schema is collected from
// `sqlite_schema`, `PRAGMA table_info`, `PRAGMA index_list`, `PRAGMA
// index_info`, `PRAGMA foreign_key_list`) and IMPLEMENTATION_PLAN.md
// §5 T007 card.
//
// Index coverage: when BOTH snapshots carry captured index entries,
// standalone `CREATE INDEX` / `DROP INDEX` changes are visible as
// `indexesAdded` / `indexesRemoved`, `indexCoverage` is `"full"` and
// `indexDiffComplete` is true. Explicit indexes and UNIQUE-derived
// autoindexes share those two fields but stay distinguishable by
// their canonical string: explicit indexes render as
// `index:<name> on <table>(<ordered columns>)` (plus ` UNIQUE` when
// unique), autoindexes as `unique:<table>(<sorted columns>)`.
// PRIMARY KEY autoindexes (origin "pk") are captured but not diffed
// here — the primary key already has its own `primaryKeyChanged`
// channel. When either snapshot has NO captured index entries (a
// legacy / synthetic capture), the diff falls back to the
// UNIQUE-constraint strings parsed from CREATE TABLE text, reports
// `indexCoverage: "unique-constraints-only"` and
// `indexDiffComplete: false`, with a limitation saying so. Inventing
// index data from the migration SQL text would be guessing at state,
// not observing it, and is refused.
//
// Rename policy (fail-closed, book §10.3): this module never infers
// that a dropped table was renamed to an added table, or that a
// removed column was renamed to an added column. The same rule
// applies to indexes: a removed index and an added index with the
// same table and columns are reported as a removal plus an addition,
// never as a rename. When the evidence is consistent with a rename —
// a dropped table and an added table share primary-key values, i.e.
// rows that would match if the tables were the same — it reports both
// the drop and the addition separately AND emits an
// `IDENTITY_MAPPING_UNCERTAIN` finding. The same rule applies when a
// table's primary key changes between before and after: row identity
// can no longer be trusted, so the rows are reported as
// deleted/inserted by row-diff.ts and this module flags the mapping
// uncertain.

import type { FixtureSpec, Finding, TableDiff } from "./types";
import type { IndexCapture } from "../worker/sql-runner";
import {
  canonicalPrimaryKey,
  pkRecord,
  sortedTableNames,
  witnessRow,
  type NormalizedSnapshot,
  type NormalizedTable,
} from "./snapshot";

// ---------------------------------------------------------------------------
// CREATE TABLE parsing (SQLite DDL subset used by the fixtures)
// ---------------------------------------------------------------------------

/** One foreign-key clause, canonicalised for comparison. */
export type ParsedForeignKey = {
  columns: string[];
  parentTable: string;
  parentColumns: string[];
  onDelete: string;
  onUpdate: string;
};

/** Parsed CREATE TABLE definition. `null` when createSql is missing. */
export type ParsedTableDefinition = {
  /** Normalised CREATE TABLE text (whitespace collapsed, uppercased). */
  normalizedSql: string;
  /** Primary-key columns in order (table-level or inline). */
  primaryKey: string[];
  foreignKeys: ParsedForeignKey[];
  /** UNIQUE column sets (each set sorted), table-level or inline. */
  uniqueConstraints: string[][];
};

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

/** Split a comma list at depth 0, respecting parens and quotes. */
export function splitTopLevel(body: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = "";
  let quote: string | null = null;
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (quote !== null) {
      current += ch;
      if (ch === quote) {
        // '' / "" doubled-quote escape inside a quoted token.
        if (body[i + 1] === quote) {
          current += body[i + 1];
          i += 1;
        } else {
          quote = null;
        }
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "[") {
      quote = "]";
      current += ch;
      continue;
    }
    if (ch === "(") depth += 1;
    if (ch === ")") depth -= 1;
    if (ch === "," && depth === 0) {
      out.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim().length > 0) out.push(current.trim());
  return out;
}

/** Column names inside the first parenthesised list of `text`. */
function columnList(text: string): string[] {
  const m = /\(([^()]*)\)/.exec(text);
  if (m === null) return [];
  return m[1]
    .split(",")
    .map((c) => stripQuotes(c))
    .filter((c) => c.length > 0);
}

function parseOnAction(text: string, kind: "DELETE" | "UPDATE"): string {
  const m = new RegExp(`\\bON\\s+${kind}\\s+(CASCADE|RESTRICT|SET\\s+NULL|SET\\s+DEFAULT|NO\\s+ACTION)`, "i").exec(
    text,
  );
  return m === null
    ? "NO ACTION"
    : m[1].toUpperCase().replace(/\s+/g, " ");
}

function parseReferences(text: string): {
  parentTable: string;
  parentColumns: string[];
  onDelete: string;
  onUpdate: string;
} | null {
  const m = /\bREFERENCES\s+("[^"]+"|`[^`]+`|\[[^\]]+\]|[A-Za-z_][\w$]*)\s*(\([^()]*\))?/i.exec(text);
  if (m === null) return null;
  return {
    parentTable: stripQuotes(m[1]),
    parentColumns: m[2] === undefined ? [] : columnList(m[2]),
    onDelete: parseOnAction(text, "DELETE"),
    onUpdate: parseOnAction(text, "UPDATE"),
  };
}

function canonicalFk(fk: ParsedForeignKey): string {
  return (
    `${fk.columns.join(",")} -> ${fk.parentTable}(${fk.parentColumns.join(",")}) ` +
    `ON DELETE ${fk.onDelete} ON UPDATE ${fk.onUpdate}`
  );
}

/** Canonical key for a UNIQUE column set (order-insensitive). */
export function canonicalUnique(columns: string[]): string {
  return [...columns].sort().join(",");
}

/**
 * Parse a CREATE TABLE statement into PK / FK / UNIQUE structure.
 * Returns null when there is no usable CREATE TABLE text. Parsing is
 * deliberately conservative: anything it cannot recognise is ignored
 * for the structural fields, but the normalised-SQL comparison still
 * catches the definition change (TABLE_CHANGED).
 */
export function parseTableDefinition(
  createSql: string | null,
): ParsedTableDefinition | null {
  if (createSql === null) return null;
  const normalizedSql = createSql
    .replace(/\s+/g, " ")
    .replace(/;\s*$/, "")
    .trim()
    .toUpperCase();
  const bodyStart = createSql.indexOf("(");
  const bodyEnd = createSql.lastIndexOf(")");
  if (bodyStart < 0 || bodyEnd <= bodyStart) {
    return { normalizedSql, primaryKey: [], foreignKeys: [], uniqueConstraints: [] };
  }
  const body = createSql.slice(bodyStart + 1, bodyEnd);
  const parts = splitTopLevel(body);
  const primaryKey: string[] = [];
  const foreignKeys: ParsedForeignKey[] = [];
  const uniqueConstraints: string[][] = [];
  // Column-level PRIMARY KEY / UNIQUE are collected here, then merged
  // with table-level constraints below (a table has one PK).
  const inlinePk: string[] = [];
  for (let rawPart of parts) {
    let part = rawPart.trim();
    // Strip a leading CONSTRAINT <name> wrapper and re-dispatch.
    const constraintMatch = /^CONSTRAINT\s+("[^"]+"|`[^`]+`|\[[^\]]+\]|[A-Za-z_][\w$]*)\s+(.*)$/is.exec(part);
    if (constraintMatch !== null) part = constraintMatch[2].trim();
    const upper = part.toUpperCase();
    if (/^PRIMARY\s+KEY\b/.test(upper)) {
      primaryKey.push(...columnList(part));
      continue;
    }
    if (/^FOREIGN\s+KEY\b/.test(upper)) {
      const cols = columnList(part);
      const ref = parseReferences(part);
      if (ref !== null) {
        foreignKeys.push({
          columns: cols,
          parentTable: ref.parentTable,
          parentColumns: ref.parentColumns,
          onDelete: ref.onDelete,
          onUpdate: ref.onUpdate,
        });
      }
      continue;
    }
    if (/^UNIQUE\b/.test(upper)) {
      const cols = columnList(part);
      if (cols.length > 0) uniqueConstraints.push([...cols].sort());
      continue;
    }
    if (/^CHECK\b/.test(upper)) continue;
    // Column definition: name, then type + constraints.
    const nameMatch = /^("[^"]+"|`[^`]+`|\[[^\]]+\]|[A-Za-z_][\w$]*)/.exec(part);
    if (nameMatch === null) continue;
    const colName = stripQuotes(nameMatch[1]);
    const rest = part.slice(nameMatch[1].length);
    if (/\bPRIMARY\s+KEY\b/i.test(rest)) inlinePk.push(colName);
    if (/\bUNIQUE\b/i.test(rest)) uniqueConstraints.push([colName]);
    const ref = parseReferences(rest);
    if (ref !== null) {
      foreignKeys.push({
        columns: [colName],
        parentTable: ref.parentTable,
        parentColumns: ref.parentColumns,
        onDelete: ref.onDelete,
        onUpdate: ref.onUpdate,
      });
    }
  }
  return {
    normalizedSql,
    primaryKey: primaryKey.length > 0 ? primaryKey : inlinePk,
    foreignKeys,
    uniqueConstraints,
  };
}

/**
 * Effective primary key of a table: parsed from its CREATE TABLE
 * text when available, otherwise the fixture's declared PK. Returns
 * null when neither source names a key.
 *
 * This is the ROW-IDENTITY channel (tableIdentityUsable, row-diff):
 * rows are matched on these columns. The declared-PK fallback is
 * deliberate — when a migration rebuilds a table WITHOUT its PK
 * constraint, the declared columns still exist and still identify
 * rows deterministically (MDD-09: members rebuilt without its
 * composite key; rows keep matching on (org_id, user_id) so the
 * duplicate pair is still detected as a UNIQUE violation, not
 * misreported as 3 deletions + 4 insertions). The PK *constraint*
 * removal itself is reported separately — see constraintPrimaryKey.
 */
export function effectivePrimaryKey(
  table: NormalizedTable,
  spec: FixtureSpec,
): string[] | null {
  const parsed = parseTableDefinition(table.createSql);
  if (parsed !== null && parsed.primaryKey.length > 0) {
    return parsed.primaryKey;
  }
  const declared = spec.primaryKeys[table.name];
  if (declared !== undefined && declared.length > 0) return [...declared];
  return null;
}

/**
 * The primary-key CONSTRAINT of a table as written in its CREATE
 * TABLE text (parsed), or the fixture's declared PK when there is no
 * CREATE TABLE text to parse at all (legacy / synthetic capture).
 * Returns null when the table has no PK constraint.
 *
 * This is the FR-06 REPORTING channel (primaryKeyBefore/After,
 * primaryKeyChanged). Unlike effectivePrimaryKey it does NOT fall
 * back to the declared PK when the CREATE TABLE text was parsed
 * successfully but names no PK — a wholly removed PK constraint
 * must show as null, not be masked by the declared PK (FIX-FR1-04,
 * P2-R1-02 / old P3-1: the old code fell back, so a complete removal
 * never raised primaryKeyChanged).
 */
export function constraintPrimaryKey(
  table: NormalizedTable,
  spec: FixtureSpec,
): string[] | null {
  const parsed = parseTableDefinition(table.createSql);
  if (parsed !== null) {
    return parsed.primaryKey.length > 0 ? parsed.primaryKey : null;
  }
  const declared = spec.primaryKeys[table.name];
  if (declared !== undefined && declared.length > 0) return [...declared];
  return null;
}

/**
 * Whether row identity can be trusted across before/after for one
 * table: the effective PK must be present on both sides and identical
 * (same columns, same order). Used by row-diff.ts to decide whether
 * to match rows by PK or report them as deleted/inserted.
 */
export function tableIdentityUsable(
  before: NormalizedTable,
  after: NormalizedTable,
  spec: FixtureSpec,
): boolean {
  const beforePk = effectivePrimaryKey(before, spec);
  const afterPk = effectivePrimaryKey(after, spec);
  if (beforePk === null || afterPk === null) return false;
  return (
    beforePk.length === afterPk.length &&
    beforePk.every((c, i) => c === afterPk[i])
  );
}

// ---------------------------------------------------------------------------
// Schema diff
// ---------------------------------------------------------------------------

/** Per-table schema diff: the frozen TableDiff plus T007 detail. */
export type TableSchemaDiff = TableDiff & {
  primaryKeyBefore: string[] | null;
  primaryKeyAfter: string[] | null;
  primaryKeyChanged: boolean;
  foreignKeysAdded: string[];
  foreignKeysRemoved: string[];
  /** Index changes: explicit CREATE/DROP INDEX plus UNIQUE-derived autoindexes (see module header). */
  indexesAdded: string[];
  indexesRemoved: string[];
  definitionChanged: boolean;
};

export type SchemaDiffResult = {
  tables: TableSchemaDiff[];
  tablesAdded: string[];
  tablesDropped: string[];
  /** Any IDENTITY_MAPPING_UNCERTAIN signal fired. */
  identityUncertain: boolean;
  findings: Finding[];
  /** False when a capture failed outright (not mere row truncation). */
  complete: boolean;
  /**
   * Index coverage of this diff (see module header): `"full"` when
   * both snapshots carried captured index entries, otherwise
   * `"unique-constraints-only"` (UNIQUE-derived fallback).
   */
  indexCoverage: "unique-constraints-only" | "full";
  /** True only when both snapshots carried captured index entries. */
  indexDiffComplete: boolean;
  limitations: string[];
};

function emptyResult(limitations: string[]): SchemaDiffResult {
  return {
    tables: [],
    tablesAdded: [],
    tablesDropped: [],
    identityUncertain: false,
    findings: [],
    complete: false,
    indexCoverage: "unique-constraints-only",
    indexDiffComplete: false,
    limitations,
  };
}

const INDEX_LIMITATION =
  "index diff covers UNIQUE-derived autoindexes only: at least one " +
  "snapshot carries no captured index entries (no PRAGMA index_list / " +
  "index_info output), so standalone CREATE INDEX / DROP INDEX changes " +
  "are not visible to this diff";

/**
 * Canonical string for one captured index (T006-FIX-1). Explicit
 * indexes keep their name, table, ordered columns and UNIQUE flag, so
 * a composite-index column reorder changes the string (removed +
 * added) and a rename — same table and columns, different name —
 * reports as removed + added, never as a rename. UNIQUE-constraint
 * autoindexes (origin "u") render exactly like the legacy
 * UNIQUE-derived strings (`unique:<table>(<sorted cols>)`), so the
 * two sources agree. PRIMARY KEY autoindexes (origin "pk") return
 * null: the primary key is diffed through `primaryKeyChanged`, not
 * through the index fields.
 *
 * Expression indexes have no plain columns, and partial indexes may
 * differ in their predicate while sharing name and columns; both
 * cases append the normalised CREATE INDEX text so a same-name
 * change is not silently missed.
 */
export function canonicalCapturedIndex(idx: IndexCapture): string | null {
  if (idx.origin === "pk") return null;
  if (idx.origin === "u") {
    return `unique:${idx.table}(${[...idx.columns].sort().join(",")})`;
  }
  const unique = idx.unique ? " UNIQUE" : "";
  const base = `index:${idx.name} on ${idx.table}(${idx.columns.join(",")})`;
  if (idx.columns.length === 0 || idx.partial) {
    const sql = (idx.createSql ?? "").replace(/\s+/g, " ").trim();
    return `${base}${unique} ${sql}`;
  }
  return `${base}${unique}`;
}

/** UNIQUE-derived strings from a parsed CREATE TABLE (fallback path). */
function uniqueIndexStrings(
  def: ParsedTableDefinition | null,
  table: string,
): string[] {
  return (def?.uniqueConstraints ?? []).map(
    (cols) => `unique:${table}(${cols.join(",")})`,
  );
}

/** Captured-index strings for one table (full-coverage path). */
function capturedIndexStrings(
  indexes: IndexCapture[],
  table: string,
): string[] {
  return indexes
    .filter((idx) => idx.table === table)
    .map(canonicalCapturedIndex)
    .filter((s): s is string => s !== null)
    .sort();
}

/** Set difference of two canonical index string lists, sorted. */
function indexDiffStrings(before: string[], after: string[]): {
  added: string[];
  removed: string[];
} {
  const b = new Set(before);
  const a = new Set(after);
  return {
    added: [...a].filter((s) => !b.has(s)).sort(),
    removed: [...b].filter((s) => !a.has(s)).sort(),
  };
}

/**
 * Diff the schemas of two normalised snapshots. Pure function.
 * Tables are compared by name; a table present on one side only is
 * TABLE_ADDED / TABLE_DROPPED, never silently renamed. A dropped
 * table that held rows also yields a TABLE_DATA_DROPPED finding
 * (book §10.3) with the first row (PK order) as representative
 * witness and the pre-migration row count in `beforeCount`.
 */
export function diffSchema(
  before: NormalizedSnapshot,
  after: NormalizedSnapshot,
  spec: FixtureSpec,
): SchemaDiffResult {
  // Index coverage (T006-FIX-1): full only when BOTH snapshots
  // carried captured index entries. A one-sided capture cannot prove
  // an index diff, so it falls back to the UNIQUE-derived strings
  // with the limitation attached.
  const indexesCaptured = before.indexesCaptured && after.indexesCaptured;
  const limitations: string[] = [
    ...before.limitations,
    ...after.limitations,
  ];
  if (!indexesCaptured) limitations.push(INDEX_LIMITATION);
  // A capture that failed outright has no tables at all: reporting
  // every before-table as dropped would be a lie. Row truncation
  // alone does not invalidate the schema (columns / CREATE TABLE
  // text are still fully captured), so only the failed-capture case
  // fails closed here.
  const failedCapture =
    before.captureError !== null || after.captureError !== null;
  if (failedCapture && (!before.complete || !after.complete)) {
    const unprovable =
      before.captureError !== null && before.tables.size === 0;
    const unprovableAfter =
      after.captureError !== null && after.tables.size === 0;
    if (unprovable || unprovableAfter) {
      return emptyResult([
        ...limitations,
        "schema diff is unprovable: a state capture failed outright",
      ]);
    }
  }
  const complete = before.complete && after.complete;
  const tables: TableSchemaDiff[] = [];
  const findings: Finding[] = [];
  let identityUncertain = false;
  const beforeNames = sortedTableNames(before);
  const afterNames = sortedTableNames(after);
  const beforeSet = new Set(beforeNames);
  const afterSet = new Set(afterNames);
  const tablesAdded = afterNames.filter((t) => !beforeSet.has(t));
  const tablesDropped = beforeNames.filter((t) => !afterSet.has(t));

  for (const name of [...new Set([...beforeNames, ...afterNames])].sort()) {
    const b = before.tables.get(name);
    const a = after.tables.get(name);
    if (b === undefined && a !== undefined) {
      const addedIdx = indexesCaptured
        ? capturedIndexStrings(after.indexes, name)
        : uniqueIndexStrings(parseTableDefinition(a.createSql), name);
      tables.push({
        table: name,
        change: "TABLE_ADDED",
        columnsAdded: [...a.columns],
        columnsRemoved: [],
        primaryKeyBefore: null,
        primaryKeyAfter: constraintPrimaryKey(a, spec),
        primaryKeyChanged: false,
        foreignKeysAdded: (parseTableDefinition(a.createSql)?.foreignKeys ?? []).map(canonicalFk),
        foreignKeysRemoved: [],
        indexesAdded: addedIdx,
        indexesRemoved: [],
        definitionChanged: true,
      });
      continue;
    }
    if (b !== undefined && a === undefined) {
      const removedIdx = indexesCaptured
        ? capturedIndexStrings(before.indexes, name)
        : uniqueIndexStrings(parseTableDefinition(b.createSql), name);
      tables.push({
        table: name,
        change: "TABLE_DROPPED",
        columnsAdded: [],
        columnsRemoved: [...b.columns],
        primaryKeyBefore: constraintPrimaryKey(b, spec),
        primaryKeyAfter: null,
        primaryKeyChanged: false,
        foreignKeysAdded: [],
        foreignKeysRemoved: (parseTableDefinition(b.createSql)?.foreignKeys ?? []).map(canonicalFk),
        indexesAdded: [],
        indexesRemoved: removedIdx,
        definitionChanged: true,
      });
      // TABLE_DATA_DROPPED (book §10.3): table gone, rows held.
      if (b.rowCount > 0) {
        const firstKey = [...b.rowsByPk.keys()].sort()[0];
        const witnessRecord =
          firstKey === undefined ? undefined : b.rowsByPk.get(firstKey)?.[0];
        findings.push({
          findingId: `TABLE_DATA_DROPPED:${name}`,
          kind: "TABLE_DATA_DROPPED",
          severity: "critical",
          table: name,
          summary:
            `table ${name} was dropped with ${b.rowCount} row(s) ` +
            `before the migration`,
          beforeCount: b.rowCount,
          afterCount: 0,
          witness:
            witnessRecord === undefined
              ? []
              : [{ table: name, pk: pkRecord(b.pkColumns, witnessRecord), before: witnessRow(witnessRecord) }],
        });
      }
      continue;
    }
    // Table present on both sides.
    if (b !== undefined && a !== undefined) {
      const bCols = b.columns.map((c) => c.toLowerCase());
      const aCols = a.columns.map((c) => c.toLowerCase());
      const columnsAdded = a.columns.filter(
        (c) => !bCols.includes(c.toLowerCase()),
      );
      const columnsRemoved = b.columns.filter(
        (c) => !aCols.includes(c.toLowerCase()),
      );
      const bDef = parseTableDefinition(b.createSql);
      const aDef = parseTableDefinition(a.createSql);
      const definitionChanged =
        bDef?.normalizedSql !== aDef?.normalizedSql ||
        columnsAdded.length > 0 ||
        columnsRemoved.length > 0;
      const pkBefore = constraintPrimaryKey(b, spec);
      const pkAfter = constraintPrimaryKey(a, spec);
      // FIX-FR1-04 (P2-R1-02 / old P3-1): the PK *constraint* is
      // compared as parsed, null-aware — a primary key that is
      // wholly removed (pkAfter null) or wholly added (pkBefore null)
      // IS a change. The old test required both sides non-null (and
      // effectivePrimaryKey masked a removal with the declared PK),
      // so a complete removal never fired primaryKeyChanged.
      const primaryKeyChanged =
        (pkBefore === null) !== (pkAfter === null) ||
        (pkBefore !== null &&
          pkAfter !== null &&
          (pkBefore.length !== pkAfter.length ||
            pkBefore.some((c, i) => c !== pkAfter[i])));
      const fkBefore = new Set((bDef?.foreignKeys ?? []).map(canonicalFk));
      const fkAfter = new Set((aDef?.foreignKeys ?? []).map(canonicalFk));
      const indexPair = indexesCaptured
        ? indexDiffStrings(
            capturedIndexStrings(before.indexes, name),
            capturedIndexStrings(after.indexes, name),
          )
        : indexDiffStrings(
            uniqueIndexStrings(bDef, name),
            uniqueIndexStrings(aDef, name),
          );
      tables.push({
        // FIX-FR1-04 (P2-R1-02): `change` is the table's structural
        // verdict, not just its CREATE TABLE text. A pure index
        // addition/removal (MDD-30 `CREATE INDEX idx_only ...`) or a
        // primary-key change is a structural change: the report
        // schema (docs/REPORT_SCHEMA.md) has no index-only value, so
        // TABLE_CHANGED is the honest value — TABLE_UNCHANGED would
        // claim the table is untouched while its indexes differ.
        table: name,
        change:
          definitionChanged ||
          indexPair.added.length > 0 ||
          indexPair.removed.length > 0 ||
          primaryKeyChanged
            ? "TABLE_CHANGED"
            : "TABLE_UNCHANGED",
        columnsAdded,
        columnsRemoved,
        primaryKeyBefore: pkBefore,
        primaryKeyAfter: pkAfter,
        primaryKeyChanged,
        foreignKeysAdded: [...fkAfter].filter((f) => !fkBefore.has(f)),
        foreignKeysRemoved: [...fkBefore].filter((f) => !fkAfter.has(f)),
        indexesAdded: indexPair.added,
        indexesRemoved: indexPair.removed,
        definitionChanged,
      });
      // The uncertainty finding fires only when the PK change
      // actually breaks row identity (tableIdentityUsable false):
      // a wholly removed PK constraint whose declared columns still
      // exist keeps deterministic matching (MDD-09), so it is
      // reported as a PK change above but NOT as identity
      // uncertainty — the rows are not deleted/inserted, and the
      // duplicate-pair verdict (CONSTRAINT_REGRESSION) stands. When
      // no declared PK survives the removal, identity IS unusable
      // and the finding fires fail-closed (see the unit test with an
      // undeclared PK).
      if (primaryKeyChanged && !tableIdentityUsable(b, a, spec)) {
        identityUncertain = true;
        findings.push({
          findingId: `IDENTITY_MAPPING_UNCERTAIN:${name}:primary-key-changed`,
          kind: "IDENTITY_MAPPING_UNCERTAIN",
          severity: "high",
          table: name,
          summary:
            `primary key of table ${name} changed from ` +
            `(${pkBefore?.join(",") ?? "?"}) to (${pkAfter?.join(",") ?? "?"}); ` +
            `rows cannot be matched by identity and are reported as deleted/inserted`,
          witness: [],
        });
      }
    }
  }

  // Table-rename suspicion (fail-closed, no inference): a dropped
  // table and an added table share primary-key VALUES — rows that
  // would match if the tables were the same. Both sides are still
  // reported as dropped/added; the finding only records that the
  // mapping is uncertain. A dropped table whose would-be successor
  // holds no overlapping rows (e.g. MDD-14 new_items, 0 rows) does
  // not fire.
  for (const dropped of tablesDropped) {
    const b = before.tables.get(dropped);
    if (b === undefined) continue;
    for (const added of tablesAdded) {
      const a = after.tables.get(added);
      if (a === undefined) continue;
      let overlap = 0;
      let pkRenamedNote = "";
      if (
        b.pkColumns.length === a.pkColumns.length &&
        b.pkColumns.every((c, i) => c === a.pkColumns[i])
      ) {
        // Same identity columns: PK-value overlap on the row keys.
        overlap = [...b.rowsByPk.keys()].filter((k) =>
          a.rowsByPk.has(k),
        ).length;
      } else {
        // FIX-FR1-04 (P2-R1-03): the table AND its primary-key
        // column were renamed together (MDD-26: legacy_items.id ->
        // migrated_items.item_id). The row keys above cannot match:
        // the added table is not in spec.primaryKeys, so its rows
        // are keyed by full-row identity. Compare the effective
        // primary keys instead: same arity, and the multisets of PK
        // VALUES overlap — the same rows may have moved, so identity
        // is uncertain. No inference is made; both sides are still
        // reported as dropped/added. (Book §10.3: when identity
        // cannot be mapped reliably, report uncertainty, not a
        // 3-deleted/3-inserted DATA_LOSS.)
        const bPk = effectivePrimaryKey(b, spec);
        const aPk = effectivePrimaryKey(a, spec);
        if (bPk === null || aPk === null || bPk.length !== aPk.length) {
          continue;
        }
        if (bPk.some((c, i) => c !== aPk[i])) {
          pkRenamedNote =
            ` (primary-key column also renamed: ` +
            `${bPk.join(",")} -> ${aPk.join(",")})`;
        }
        const bValues = new Map<string, number>();
        for (const rows of b.rowsByPk.values()) {
          for (const row of rows) {
            const k = canonicalPrimaryKey(bPk, row);
            bValues.set(k, (bValues.get(k) ?? 0) + 1);
          }
        }
        const aValues = new Map<string, number>();
        for (const rows of a.rowsByPk.values()) {
          for (const row of rows) {
            const k = canonicalPrimaryKey(aPk, row);
            aValues.set(k, (aValues.get(k) ?? 0) + 1);
          }
        }
        for (const [k, n] of bValues) {
          overlap += Math.min(n, aValues.get(k) ?? 0);
        }
      }
      if (overlap === 0) continue;
      identityUncertain = true;
      findings.push({
        findingId: `IDENTITY_MAPPING_UNCERTAIN:${dropped}~${added}`,
        kind: "IDENTITY_MAPPING_UNCERTAIN",
        severity: "high",
        table: dropped,
        summary:
          `table ${dropped} was dropped and table ${added} was added ` +
          `with ${overlap} shared primary-key value(s)${pkRenamedNote}; this may be a ` +
          `rename, but identity is not inferred — rows are reported as ` +
          `deleted from ${dropped} and inserted into ${added}`,
        witness: [],
      });
    }
  }

  return {
    tables,
    tablesAdded,
    tablesDropped,
    identityUncertain,
    findings,
    complete,
    indexCoverage: indexesCaptured ? "full" : "unique-constraints-only",
    indexDiffComplete: indexesCaptured,
    limitations,
  };
}
