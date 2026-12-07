// P041 MigrationDrill — fixture invariant oracle (T008).
//
// Pure function over a T006 runner result: it judges the COMMITTED
// after-state (afterRollback when the runner rolled a still-open
// transaction back, otherwise after) against the fixture's explicitly
// declared invariants — UNIQUE, NOT NULL and CHECK only (book §10.4:
// "仅对 fixture 声明的 invariants 做独立查询验证"; no constraint is
// invented, and no arbitrary CHECK expression is claimed to be parsed
// in general). Source of truth: PROJECT_BOOK.md §10.4, §6.1/§7.3 and
// IMPLEMENTATION_PLAN.md §5 T008 card ("固定约束用例 100% 命中").
//
// REGRESSION semantics — this is deliberate, and the golden set is
// what forces it: an invariant is reported as a finding only when it
// is violated after the migration and was NOT violated before it.
// MDD-20 is the proof: contacts.email already contains a duplicate
// pair before the migration, the migration (CREATE UNIQUE INDEX)
// fails on that pre-existing duplicate, and MDD-20 is a SAFE对照
// with expectedImpact NO_KNOWN_DAMAGE. Reporting the pre-existing
// duplicate as a regression finding would be a false positive
// against the golden oracle. Pre-existing violations are still
// recorded in the per-invariant detail (status "pre-existing") so
// the information is not hidden — it is just not blamed on the
// migration. The comparison is by violating ROW IDENTITY (canonical
// PK, multiset counts), not by duplicate group key (FIX-R2, T013
// P2-2): a new row joining a pre-existing duplicate group IS a
// regression, while the same rows violating before and after are
// not. Conversely MDD-09 is the true regression: the migration
// rebuilds the join table without its composite key and inserts a
// duplicate (org_id, user_id) pair that did not exist before.
// MDD-19/MDD-21/MDD-22 show the third case: a violation present
// before the migration is removed by it (filtered / backfilled),
// which is a pass, not a finding.
//
// Fail-closed rules:
//   - A table absent after the migration, or an invariant column
//     absent from the after table (MDD-01/MDD-02/MDD-14 table
//     dropped; MDD-15 email column dropped), makes the invariant
//     SKIPPED: no rows exist that could violate it, and the loss
//     itself is already reported by the schema/row diff. Skipped
//     is not a violation and not unprovable.
//   - An incomplete before or after capture, an uncommitted preview
//     with no committed capture, or a CHECK expression this module
//     cannot evaluate, makes that invariant (or the whole check)
//     UNPROVABLE: no finding is emitted for it, `complete` becomes
//     false, and the reason is recorded in `limitations`.
//   - SQLite CHECK semantics: a row violates a CHECK only when the
//     expression evaluates to false; NULL (unknown) passes.
//
// Determinism: rows are sorted by canonical primary key then
// canonical values, duplicate groups by canonical key, and
// invariants are visited in fixture order, so the same input always
// yields byte-identical JSON.

import type {
  Finding,
  FixtureSpec,
  InvariantSpec,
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
import type { RunnerResult } from "../worker/sql-runner";

// ---------------------------------------------------------------------------
// CHECK expression evaluator (small, safe, pure — no SQL, no eval)
// ---------------------------------------------------------------------------
//
// Supported subset (enough for every fixture CHECK, which is of the
// form `age >= 0`): identifiers (columns of the row), number and
// string literals, NULL, parentheses, unary NOT / - / +, binary
// + - * / %, comparisons = == != <> < <= > >=, IS [NOT] NULL,
// IN (literal list), and AND / OR with SQLite three-valued logic.
// Anything else (function calls, LIKE, BETWEEN, CASE, subqueries,
// unknown identifiers) is an evaluation failure -> the invariant is
// UNPROVABLE, never silently passed or failed.

type EvalValue = string | number | null | boolean | Uint8Array;

class CheckExpressionError extends Error {}

type Token =
  | { type: "ident"; value: string }
  | { type: "number"; value: number }
  | { type: "string"; value: string }
  | { type: "op"; value: string }
  | { type: "lparen" }
  | { type: "rparen" }
  | { type: "comma" };

function tokenizeCheck(expr: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === "(") {
      tokens.push({ type: "lparen" });
      i += 1;
      continue;
    }
    if (ch === ")") {
      tokens.push({ type: "rparen" });
      i += 1;
      continue;
    }
    if (ch === ",") {
      tokens.push({ type: "comma" });
      i += 1;
      continue;
    }
    if (ch === "'") {
      let value = "";
      i += 1;
      while (i < expr.length) {
        if (expr[i] === "'") {
          if (expr[i + 1] === "'") {
            value += "'";
            i += 2;
          } else {
            i += 1;
            break;
          }
        } else {
          value += expr[i];
          i += 1;
        }
      }
      tokens.push({ type: "string", value });
      continue;
    }
    const two = expr.slice(i, i + 2);
    if (["<=", ">=", "!=", "<>"].includes(two)) {
      tokens.push({ type: "op", value: two });
      i += 2;
      continue;
    }
    if ("=<>+-*/%".includes(ch)) {
      tokens.push({ type: "op", value: ch });
      i += 1;
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === "." && /[0-9]/.test(expr[i + 1] ?? ""))) {
      const match = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(
        expr.slice(i),
      );
      if (match === null) throw new CheckExpressionError(`bad number at ${i}`);
      tokens.push({ type: "number", value: Number(match[0]) });
      i += match[0].length;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      const match = /^[A-Za-z_][\w$]*/.exec(expr.slice(i));
      if (match === null) throw new CheckExpressionError(`bad identifier at ${i}`);
      const word = match[0];
      const upper = word.toUpperCase();
      if (["AND", "OR", "NOT", "IS", "IN", "NULL"].includes(upper)) {
        tokens.push({ type: "op", value: upper });
      } else {
        tokens.push({ type: "ident", value: word });
      }
      i += word.length;
      continue;
    }
    if (ch === '"' || ch === "`" || ch === "[") {
      const closer = ch === "[" ? "]" : ch;
      const end = expr.indexOf(closer, i + 1);
      if (end < 0) throw new CheckExpressionError("unterminated quoted identifier");
      tokens.push({
        type: "ident",
        value: expr.slice(i + 1, end).replace(/""/g, '"'),
      });
      i = end + 1;
      continue;
    }
    throw new CheckExpressionError(`unexpected character ${JSON.stringify(ch)}`);
  }
  return tokens;
}

/** SQLite type order for cross-type comparison: NULL < number < text < blob. */
function sqliteTypeRank(v: EvalValue): number {
  if (v === null) return 0;
  if (typeof v === "number") return 1;
  if (typeof v === "string") return 2;
  if (v instanceof Uint8Array) return 3;
  return 1; // boolean is stored as a number in SQLite
}

function sqliteCompare(a: EvalValue, b: EvalValue): number | null {
  if (a === null || b === null) return null;
  const ra = sqliteTypeRank(a);
  const rb = sqliteTypeRank(b);
  if (ra !== rb) return ra < rb ? -1 : 1;
  if (typeof a === "number" && typeof b === "number") {
    return a < b ? -1 : a > b ? 1 : 0;
  }
  if (typeof a === "string" && typeof b === "string") {
    return a < b ? -1 : a > b ? 1 : 0;
  }
  if (a instanceof Uint8Array && b instanceof Uint8Array) {
    const n = Math.min(a.length, b.length);
    for (let k = 0; k < n; k += 1) {
      if (a[k] !== b[k]) return a[k] < b[k] ? -1 : 1;
    }
    return a.length < b.length ? -1 : a.length > b.length ? 1 : 0;
  }
  const na = typeof a === "boolean" ? (a ? 1 : 0) : (a as number);
  const nb = typeof b === "boolean" ? (b ? 1 : 0) : (b as number);
  return na < nb ? -1 : na > nb ? 1 : 0;
}

function truthy(v: EvalValue): boolean | null {
  if (v === null) return null;
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  return null;
}

class CheckParser {
  private pos = 0;

  constructor(
    private readonly tokens: Token[],
    private readonly row: RowRecord,
    private readonly columns: Set<string>,
  ) {}

  parse(): EvalValue {
    const value = this.parseOr();
    if (this.pos !== this.tokens.length) {
      throw new CheckExpressionError("trailing tokens after expression");
    }
    return value;
  }

  private peek(): Token | undefined {
    return this.tokens[this.pos];
  }

  private peekOp(value: string): boolean {
    const t = this.peek();
    return t !== undefined && t.type === "op" && t.value === value;
  }

  private next(): Token | undefined {
    return this.tokens[this.pos++];
  }

  private expectOp(value: string): void {
    const t = this.next();
    if (t?.type !== "op" || t.value !== value) {
      throw new CheckExpressionError(`expected ${value}`);
    }
  }

  private parseOr(): EvalValue {
    let left = this.parseAnd();
    while (this.peekOp("OR")) {
      this.next();
      const right = this.parseAnd();
      const l = truthy(left);
      const r = truthy(right);
      left =
        l === true || r === true ? true : l === null || r === null ? null : false;
    }
    return left;
  }

  private parseAnd(): EvalValue {
    let left = this.parseNot();
    while (this.peekOp("AND")) {
      this.next();
      const right = this.parseNot();
      const l = truthy(left);
      const r = truthy(right);
      left =
        l === false || r === false ? false : l === null || r === null ? null : true;
    }
    return left;
  }

  private parseNot(): EvalValue {
    if (this.peekOp("NOT")) {
      this.next();
      const v = truthy(this.parseNot());
      return v === null ? null : !v;
    }
    return this.parseComparison();
  }

  private parseComparison(): EvalValue {
    let left = this.parseAdditive();
    for (;;) {
      const t = this.peek();
      if (t !== undefined && t.type === "op" && t.value === "IS") {
        this.next();
        let negated = false;
        if (this.peekOp("NOT")) {
          this.next();
          negated = true;
        }
        this.expectOp("NULL");
        const isNull = left === null;
        left = negated ? !isNull : isNull;
        continue;
      }
      if (t !== undefined && t.type === "op" && t.value === "IN") {
        this.next();
        const lparen = this.next();
        if (lparen?.type !== "lparen") {
          throw new CheckExpressionError("expected ( after IN");
        }
        const values: EvalValue[] = [];
        if (this.peek()?.type !== "rparen") {
          for (;;) {
            values.push(this.parseOr());
            if (this.peek()?.type === "comma") {
              this.next();
              continue;
            }
            break;
          }
        }
        const rparen = this.next();
        if (rparen?.type !== "rparen") {
          throw new CheckExpressionError("expected ) after IN list");
        }
        let found: boolean | null = false;
        for (const v of values) {
          const cmp = sqliteCompare(left, v);
          if (cmp === 0) {
            found = true;
            break;
          }
          if (cmp === null) found = null;
        }
        left = found;
        continue;
      }
      if (
        t !== undefined &&
        t.type === "op" &&
        ["=", "==", "!=", "<>", "<", "<=", ">", ">="].includes(t.value)
      ) {
        this.next();
        const right = this.parseAdditive();
        const cmp = sqliteCompare(left, right);
        if (cmp === null) {
          left = null;
        } else {
          left =
            t.value === "=" || t.value === "=="
              ? cmp === 0
              : t.value === "!=" || t.value === "<>"
                ? cmp !== 0
                : t.value === "<"
                  ? cmp < 0
                  : t.value === "<="
                    ? cmp <= 0
                    : t.value === ">"
                      ? cmp > 0
                      : cmp >= 0;
        }
        continue;
      }
      return left;
    }
  }

  private parseAdditive(): EvalValue {
    let left = this.parseMultiplicative();
    for (;;) {
      const t = this.peek();
      if (t !== undefined && t.type === "op" && (t.value === "+" || t.value === "-")) {
        this.next();
        const right = this.parseMultiplicative();
        left = arithmetic(t.value, left, right);
        continue;
      }
      return left;
    }
  }

  private parseMultiplicative(): EvalValue {
    let left = this.parseUnary();
    for (;;) {
      const t = this.peek();
      if (t !== undefined && t.type === "op" && ["*", "/", "%"].includes(t.value)) {
        this.next();
        const right = this.parseUnary();
        left = arithmetic(t.value, left, right);
        continue;
      }
      return left;
    }
  }

  private parseUnary(): EvalValue {
    const t = this.peek();
    if (t !== undefined && t.type === "op" && (t.value === "-" || t.value === "+")) {
      this.next();
      const v = this.parseUnary();
      if (v === null) return null;
      if (typeof v !== "number") return null;
      return t.value === "-" ? -v : v;
    }
    return this.parsePrimary();
  }

  private parsePrimary(): EvalValue {
    const t = this.next();
    if (t === undefined) throw new CheckExpressionError("unexpected end");
    if (t.type === "number" || t.type === "string") return t.value;
    if (t.type === "op" && t.value === "NULL") return null;
    if (t.type === "lparen") {
      const value = this.parseOr();
      const close = this.next();
      if (close?.type !== "rparen") {
        throw new CheckExpressionError("expected )");
      }
      return value;
    }
    if (t.type === "ident") {
      const col = [...this.columns].find(
        (c) => c.toLowerCase() === t.value.toLowerCase(),
      );
      if (col === undefined) {
        throw new CheckExpressionError(
          `unknown column ${JSON.stringify(t.value)} in CHECK expression`,
        );
      }
      const v = this.row[col];
      return v === undefined ? null : (v as EvalValue);
    }
    throw new CheckExpressionError(`unexpected token ${JSON.stringify(t)}`);
  }
}

function arithmetic(
  op: string,
  a: EvalValue,
  b: EvalValue,
): EvalValue {
  if (a === null || b === null) return null;
  const na = typeof a === "boolean" ? (a ? 1 : 0) : a;
  const nb = typeof b === "boolean" ? (b ? 1 : 0) : b;
  if (typeof na !== "number" || typeof nb !== "number") return null;
  if (op === "+") return na + nb;
  if (op === "-") return na - nb;
  if (op === "*") return na * nb;
  if (op === "/") return nb === 0 ? null : na / nb;
  return nb === 0 ? null : na % nb;
}

/**
 * Evaluate a fixture CHECK expression against one row. Returns
 * `{ ok: true, value }` (value is boolean | null, null = unknown,
 * which passes a CHECK), or `{ ok: false, reason }` when the
 * expression uses a construct outside the supported subset.
 */
export function evaluateCheckExpression(
  checkSql: string,
  row: RowRecord,
): { ok: true; value: boolean | null } | { ok: false; reason: string } {
  try {
    const tokens = tokenizeCheck(checkSql);
    const parser = new CheckParser(
      tokens,
      row,
      new Set(Object.keys(row)),
    );
    const value = parser.parse();
    const t = truthy(value);
    return { ok: true, value: t };
  } catch (e) {
    return {
      ok: false,
      reason: e instanceof Error ? e.message : String(e),
    };
  }
}

// ---------------------------------------------------------------------------
// Invariant checking
// ---------------------------------------------------------------------------

/** Per-invariant verdict of the oracle. */
export type InvariantStatus =
  | "pass"
  | "regression"
  | "pre-existing"
  | "skipped"
  | "unprovable";

/** One invariant as judged (before vs committed after). */
export type InvariantCheckDetail = {
  invariantId: string;
  kind: InvariantSpec["kind"];
  table: string;
  columns: string[];
  description: string;
  status: InvariantStatus;
  reason: string;
  /** Rows violating the invariant before the migration. */
  violationsBefore: number;
  /** Rows violating the invariant after the migration. */
  violationsAfter: number;
  /** After-violating identities that did not violate before. */
  newViolations: number;
  /** Canonical violating identities after (sorted, for determinism). */
  violatingKeysAfter: string[];
};

/** Result of the invariant oracle over one runner result. */
export type InvariantCheckResult = {
  findings: Finding[];
  details: InvariantCheckDetail[];
  /** Invariants whose status is "regression". */
  regressions: number;
  /** Total violating rows after the migration (all invariants). */
  violationsAfter: number;
  /** After-violating rows that already violated before. */
  preExistingViolations: number;
  checkedCount: number;
  skippedCount: number;
  unprovableCount: number;
  /** False when a capture was incomplete or any invariant is unprovable. */
  complete: boolean;
  limitations: string[];
};

function emptyResult(limitations: string[]): InvariantCheckResult {
  return {
    findings: [],
    details: [],
    regressions: 0,
    violationsAfter: 0,
    preExistingViolations: 0,
    checkedCount: 0,
    skippedCount: 0,
    unprovableCount: 0,
    complete: false,
    limitations,
  };
}

/** Sort key for one captured row: canonical PK, then canonical values. */
function rowSortKey(table: NormalizedTable, row: RowRecord): string {
  const values = Object.keys(row)
    .sort()
    .map((c) => [c, canonicalValue(row[c] as RowValue | undefined)]);
  return JSON.stringify([canonicalPrimaryKey(table.pkColumns, row), values]);
}

function sortedRows(table: NormalizedTable): RowRecord[] {
  const rows: RowRecord[] = [];
  for (const pkKey of [...table.rowsByPk.keys()].sort()) {
    rows.push(...(table.rowsByPk.get(pkKey) ?? []));
  }
  return rows.sort((a, b) =>
    rowSortKey(table, a) < rowSortKey(table, b)
      ? -1
      : rowSortKey(table, a) > rowSortKey(table, b)
        ? 1
        : 0,
  );
}

/**
 * Violating rows of one invariant in one snapshot, keyed by a
 * canonical violation identity. For UNIQUE the identity is the
 * duplicate key; for NOT_NULL / CHECK it is the row's canonical PK.
 * Returns null when the invariant cannot be evaluated in this
 * snapshot (table/column missing -> caller maps to skipped; CHECK
 * unsupported -> caller maps to unprovable).
 */
function violatingIdentities(
  snapshot: NormalizedSnapshot,
  inv: InvariantSpec,
): {
  outcome: "ok" | "table-missing" | "column-missing" | "check-unsupported";
  reason?: string;
  /** identity -> violating rows (deterministic order). */
  groups: Map<string, RowRecord[]>;
} {
  const table = snapshot.tables.get(inv.table);
  if (table === undefined) {
    return { outcome: "table-missing", groups: new Map() };
  }
  const lowerColumns = table.columns.map((c) => c.toLowerCase());
  if (
    inv.columns.some((c) => !lowerColumns.includes(c.toLowerCase()))
  ) {
    return { outcome: "column-missing", groups: new Map() };
  }
  const groups = new Map<string, RowRecord[]>();
  const rows = sortedRows(table);
  if (inv.kind === "UNIQUE") {
    const byKey = new Map<string, RowRecord[]>();
    for (const row of rows) {
      const keyValues = inv.columns.map((c) => {
        const actual = table.columns.find(
          (x) => x.toLowerCase() === c.toLowerCase(),
        ) as string;
        return canonicalValue(row[actual] as RowValue | undefined);
      });
      // SQLite UNIQUE treats NULLs as distinct: a row with any NULL
      // key column can never be part of a duplicate group.
      if (
        inv.columns.some((c) => {
          const actual = table.columns.find(
            (x) => x.toLowerCase() === c.toLowerCase(),
          ) as string;
          return row[actual] === null || row[actual] === undefined;
        })
      ) {
        continue;
      }
      const key = JSON.stringify(keyValues);
      const list = byKey.get(key) ?? [];
      list.push(row);
      byKey.set(key, list);
    }
    for (const key of [...byKey.keys()].sort()) {
      const list = byKey.get(key) as RowRecord[];
      if (list.length > 1) groups.set(key, list);
    }
    return { outcome: "ok", groups };
  }
  if (inv.kind === "NOT_NULL") {
    for (const row of rows) {
      const violates = inv.columns.some((c) => {
        const actual = table.columns.find(
          (x) => x.toLowerCase() === c.toLowerCase(),
        ) as string;
        return row[actual] === null || row[actual] === undefined;
      });
      if (violates) {
        const id = canonicalPrimaryKey(table.pkColumns, row);
        const list = groups.get(id) ?? [];
        list.push(row);
        groups.set(id, list);
      }
    }
    return { outcome: "ok", groups };
  }
  // CHECK
  if (inv.checkSql === undefined || inv.checkSql.trim() === "") {
    return {
      outcome: "check-unsupported",
      reason: `invariant ${inv.invariantId} is a CHECK with no checkSql expression`,
      groups: new Map(),
    };
  }
  for (const row of rows) {
    const evaluated = evaluateCheckExpression(inv.checkSql, row);
    if (!evaluated.ok) {
      return {
        outcome: "check-unsupported",
        reason: `CHECK expression ${JSON.stringify(inv.checkSql)} cannot be evaluated: ${evaluated.reason}`,
        groups: new Map(),
      };
    }
    if (evaluated.value === false) {
      const id = canonicalPrimaryKey(table.pkColumns, row);
      const list = groups.get(id) ?? [];
      list.push(row);
      groups.set(id, list);
    }
  }
  return { outcome: "ok", groups };
}

/**
 * Check fixture invariants for one run. Pure function: no SQL, no
 * Worker. Input is the runner result plus the fixture spec; the
 * judged state is the committed after capture, compared against the
 * before capture for regression semantics.
 */
export function checkInvariants(
  result: RunnerResult,
  spec: FixtureSpec,
): InvariantCheckResult {
  const after = normalizeSnapshot(committedAfterCapture(result), spec);
  const before = normalizeSnapshot(result.before, spec);
  if (!after.complete) {
    return emptyResult([
      ...after.limitations,
      "invariant check is unprovable: the committed after capture is incomplete",
    ]);
  }
  if (after.uncommittedPreview) {
    return emptyResult([
      ...after.limitations,
      "invariant check is unprovable: the judged capture is an uncommitted transaction preview with no committed capture",
    ]);
  }
  if (!before.complete) {
    // Without a trustworthy before-state, no regression can be
    // established: every invariant is unprovable, not "passing".
    const details: InvariantCheckDetail[] = spec.invariants.map(
      (inv) => ({
        invariantId: inv.invariantId,
        kind: inv.kind,
        table: inv.table,
        columns: [...inv.columns],
        description: inv.description,
        status: "unprovable" as const,
        reason: "the before capture is incomplete, so a regression cannot be established",
        violationsBefore: 0,
        violationsAfter: 0,
        newViolations: 0,
        violatingKeysAfter: [],
      }),
    );
    return {
      findings: [],
      details,
      regressions: 0,
      violationsAfter: 0,
      preExistingViolations: 0,
      checkedCount: 0,
      skippedCount: 0,
      unprovableCount: details.length,
      complete: false,
      limitations: [
        ...before.limitations,
        "invariant check is unprovable: the before capture is incomplete",
      ],
    };
  }

  const limitations: string[] = [
    ...after.limitations,
    ...before.limitations,
  ];
  const findings: Finding[] = [];
  const details: InvariantCheckDetail[] = [];
  let regressions = 0;
  let violationsAfter = 0;
  let preExistingViolations = 0;
  let checkedCount = 0;
  let skippedCount = 0;
  let unprovableCount = 0;

  for (const inv of spec.invariants) {
    const afterViol = violatingIdentities(after, inv);
    if (afterViol.outcome === "table-missing") {
      skippedCount += 1;
      details.push({
        invariantId: inv.invariantId,
        kind: inv.kind,
        table: inv.table,
        columns: [...inv.columns],
        description: inv.description,
        status: "skipped",
        reason: `table ${inv.table} is absent after the migration, so no row can violate this invariant`,
        violationsBefore: 0,
        violationsAfter: 0,
        newViolations: 0,
        violatingKeysAfter: [],
      });
      continue;
    }
    if (afterViol.outcome === "column-missing") {
      skippedCount += 1;
      details.push({
        invariantId: inv.invariantId,
        kind: inv.kind,
        table: inv.table,
        columns: [...inv.columns],
        description: inv.description,
        status: "skipped",
        reason: `a column of this invariant is absent from table ${inv.table} after the migration, so it cannot be violated`,
        violationsBefore: 0,
        violationsAfter: 0,
        newViolations: 0,
        violatingKeysAfter: [],
      });
      continue;
    }
    if (afterViol.outcome === "check-unsupported") {
      unprovableCount += 1;
      details.push({
        invariantId: inv.invariantId,
        kind: inv.kind,
        table: inv.table,
        columns: [...inv.columns],
        description: inv.description,
        status: "unprovable",
        reason: afterViol.reason ?? "CHECK expression cannot be evaluated",
        violationsBefore: 0,
        violationsAfter: 0,
        newViolations: 0,
        violatingKeysAfter: [],
      });
      limitations.push(
        `invariant ${inv.invariantId} is unprovable: ${afterViol.reason ?? "CHECK expression cannot be evaluated"}`,
      );
      continue;
    }
    checkedCount += 1;
    const beforeViol = violatingIdentities(before, inv);
    // Before cannot be table/column-missing for a different reason
    // than after except when the migration ADDED the table/column:
    // then the before violation set is simply empty.
    const beforeGroups =
      beforeViol.outcome === "ok" ? beforeViol.groups : new Map<string, RowRecord[]>();
    if (beforeViol.outcome === "check-unsupported") {
      unprovableCount += 1;
      checkedCount -= 1;
      details.push({
        invariantId: inv.invariantId,
        kind: inv.kind,
        table: inv.table,
        columns: [...inv.columns],
        description: inv.description,
        status: "unprovable",
        reason: beforeViol.reason ?? "CHECK expression cannot be evaluated",
        violationsBefore: 0,
        violationsAfter: 0,
        newViolations: 0,
        violatingKeysAfter: [],
      });
      limitations.push(
        `invariant ${inv.invariantId} is unprovable: ${beforeViol.reason ?? "CHECK expression cannot be evaluated"}`,
      );
      continue;
    }
    const afterKeys = [...afterViol.groups.keys()].sort();
    let afterRows = 0;
    for (const list of afterViol.groups.values()) afterRows += list.length;
    let beforeRows = 0;
    for (const list of beforeGroups.values()) beforeRows += list.length;

    const table = after.tables.get(inv.table) as NormalizedTable;
    // FIX-R2 (T013 P2-2): compare violating ROW IDENTITIES, not
    // duplicate group keys. A new row joining a pre-existing
    // duplicate group adds no new key, so the old comparison missed
    // it entirely. Identities are the after table's canonical PK
    // (book §10.3; snapshot.ts canonicalPrimaryKey); counts are
    // multisets, so two rows sharing one PK count separately
    // (MDD-09: both members rows are new violations). A row whose
    // identity already violated before is pre-existing, even when
    // it now sits in a different group — that is what keeps MDD-20
    // safe (same two rows before and after: zero new violations).
    const rowIdentity = (row: RowRecord): string =>
      canonicalPrimaryKey(table.pkColumns, row);
    const beforeCounts = new Map<string, number>();
    for (const list of beforeGroups.values()) {
      for (const row of list) {
        const id = rowIdentity(row);
        beforeCounts.set(id, (beforeCounts.get(id) ?? 0) + 1);
      }
    }
    let newRows = 0;
    const newGroupKeys: string[] = [];
    let firstNewRow: RowRecord | null = null;
    let firstNewGroupKey: string | null = null;
    for (const key of afterKeys) {
      const group = afterViol.groups.get(key) as RowRecord[];
      let groupHasNew = false;
      for (const row of group) {
        const id = rowIdentity(row);
        const remaining = beforeCounts.get(id) ?? 0;
        if (remaining > 0) {
          beforeCounts.set(id, remaining - 1);
        } else {
          newRows += 1;
          groupHasNew = true;
          if (firstNewRow === null) {
            firstNewRow = row;
            firstNewGroupKey = key;
          }
        }
      }
      if (groupHasNew) newGroupKeys.push(key);
    }
    violationsAfter += afterRows;
    preExistingViolations += afterRows - newRows;

    if (newRows > 0) {
      regressions += 1;
      const kind = inv.kind === "UNIQUE" ? "UNIQUE_VIOLATION" : "INVARIANT_FAILED";
      // Witness (book §10.5): a UNIQUE conflict needs two records;
      // NOT_NULL / CHECK need one violating row. The witness must
      // include the newly violating row: first new group, rows in
      // deterministic order, plus one other row from its group.
      const firstGroup = afterViol.groups.get(
        firstNewGroupKey as string,
      ) as RowRecord[];
      const witnessRows =
        inv.kind === "UNIQUE"
          ? [
              firstNewRow as RowRecord,
              firstGroup.find((r) => r !== firstNewRow) ?? firstGroup[0],
            ]
          : [firstNewRow as RowRecord];
      findings.push({
        findingId: `${kind}:${inv.invariantId}`,
        kind,
        severity: "high",
        table: inv.table,
        summary:
          `invariant ${inv.invariantId} (${inv.description}) is violated after the migration: ` +
          `${newRows} newly violating row(s) in ${newGroupKeys.length} group(s); ` +
          `${beforeRows} violating row(s) existed before the migration`,
        witness: witnessRows.map((row) => ({
          table: inv.table,
          pk: pkRecord(table.pkColumns, row),
          after: witnessRow(row),
        })),
      });
      details.push({
        invariantId: inv.invariantId,
        kind: inv.kind,
        table: inv.table,
        columns: [...inv.columns],
        description: inv.description,
        status: "regression",
        reason: `${newRows} newly violating row(s) in ${newGroupKeys.length} group(s)`,
        violationsBefore: beforeRows,
        violationsAfter: afterRows,
        newViolations: newRows,
        violatingKeysAfter: afterKeys,
      });
    } else if (afterRows > 0) {
      details.push({
        invariantId: inv.invariantId,
        kind: inv.kind,
        table: inv.table,
        columns: [...inv.columns],
        description: inv.description,
        status: "pre-existing",
        reason: `${afterRows} violating row(s) after the migration already violated it before the migration`,
        violationsBefore: beforeRows,
        violationsAfter: afterRows,
        newViolations: 0,
        violatingKeysAfter: afterKeys,
      });
    } else {
      details.push({
        invariantId: inv.invariantId,
        kind: inv.kind,
        table: inv.table,
        columns: [...inv.columns],
        description: inv.description,
        status: "pass",
        reason:
          beforeRows > 0
            ? `no violating rows after the migration (${beforeRows} violating row(s) before it were removed by the migration)`
            : "no violating rows before or after the migration",
        violationsBefore: beforeRows,
        violationsAfter: 0,
        newViolations: 0,
        violatingKeysAfter: [],
      });
    }
  }

  return {
    findings,
    details,
    regressions,
    violationsAfter,
    preExistingViolations,
    checkedCount,
    skippedCount,
    unprovableCount,
    complete: unprovableCount === 0,
    limitations,
  };
}
