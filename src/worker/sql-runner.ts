// P041 MigrationDrill — SQL Runner with transaction / failure forensics (T006).
//
// Runs user migration SQL against a fresh `:memory:` database built by the
// T003 adapter, in SQLite's native semantics, and takes forensic evidence
// when it fails. Source of truth: PROJECT_BOOK.md §9.1 (core execution
// order), §9.2 (SQL execution safety boundary), §12.2/§12.3 (failure
// examples), §6.1 (two status axes); IMPLEMENTATION_PLAN.md §5 T006 card,
// §7.3 (failure semantics that must be covered).
//
// Rules honoured here, in order:
//   1. No outer transaction is added; explicit BEGIN/COMMIT/ROLLBACK/
//      SAVEPOINT in the input keep their SQLite meaning (book §9.1 step 5,
//      FR-04).
//   2. Dangerous SQL is rejected BEFORE execution, fail-closed (§9.2):
//      ATTACH / DETACH, extension loading, PRAGMA writable_schema=ON and
//      any PRAGMA carrying a file path. PRAGMA foreign_keys=ON/OFF is
//      explicitly allowed (fixtures such as MDD-08 depend on it).
//   3. On failure, evidence is collected on the SAME connection BEFORE
//      any rollback: the SQLite error, the failing statement, the live
//      transaction state, and the after-state (which is an uncommitted
//      preview while a transaction is still open, book §12.3). Only after
//      capture does cleanup roll back an open transaction and destroy the
//      database (book §9.1 steps 6-7, 10).
//   4. PRAGMA foreign_key_check always runs after the migration, and the
//      per-contract orphan data needed by the T008 oracle is collected
//      alongside it — an empty foreign_key_check never proves a
//      relationship safe on its own (plan §7.3; book §10.4).
//   5. Timeout / cancellation / unreadable state fail closed to
//      INCOMPLETE, never to NO_KNOWN_DAMAGE (book §6.1, FR-14). A
//      progress handler interrupts a running statement mid-execution;
//      without it, a long statement could not be cancelled at all.
//
// Scope: runner + forensics only. Schema/row diff is T007, the FK /
// invariant oracle is T008, witness extraction is T009, the report is
// T010. State capture here is direct SQL queries only (table list, row
// counts, full rows, index_list / index_info / sqlite_master index
// entries, foreign_key_check, contract orphan counts); it hands
// T007/T008 the raw material, it does not judge it. The internal probe
// table `__migrationdrill_probe` (db-factory.verifyFreshDb) is excluded
// from every capture: it must never appear in a snapshot, a count or a
// report.

import {
  MAX_ROWS,
  RUN_TIMEOUT_MS,
  type ExecutionStatus,
  type FixtureSpec,
} from "../core/types";
import {
  createMemoryDb,
  destroyDb,
  PROBE_TABLE,
  readTransactionState,
  verifyFreshDb,
  type ManagedDb,
  type TxnState,
} from "./db-factory";
import type { Database, Sqlite3Static, SqlValue } from "@sqlite.org/sqlite-wasm";

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/** Cancellation input for a run. Polled by the progress handler while SQL runs. */
export type CancelToken = {
  isCancelled: () => boolean;
};

/** One rejected statement: the rule that fired and why. */
export type SqlRejection = {
  statementIndex: number;
  statement: string;
  rule:
    | "ATTACH"
    | "DETACH"
    | "LOAD_EXTENSION"
    | "PRAGMA_WRITABLE_SCHEMA"
    | "PRAGMA_FILE_PATH"
    | "VACUUM_INTO";
  message: string;
};

/** Per-statement outcome of the migration script, in input order. */
export type StatementOutcome = {
  index: number;
  sql: string;
  status: "OK" | "FAILED";
  error?: string;
};

/** One row of `PRAGMA foreign_key_check` output. */
export type ForeignKeyViolation = {
  table: string;
  rowid: SqlValue;
  fkid: SqlValue;
};

/**
 * The raw material the T008 oracle needs for one relationship contract:
 * whether both tables still exist, how many child rows reference a
 * missing parent key, and up to five sample orphan rows. `orphanCount`
 * is null when either table is gone — the runner reports "cannot check",
 * never "zero orphans", because a dropped table must not be read as a
 * safe relationship (plan §7.3).
 */
export type ContractCheck = {
  contractIndex: number;
  childTable: string;
  childColumns: string[];
  parentTable: string;
  parentColumns: string[];
  childExists: boolean;
  parentExists: boolean;
  orphanCount: number | null;
  sampleOrphans: Record<string, SqlValue>[];
};

/** One table as captured by direct SQL queries (probe table excluded). */
export type TableCapture = {
  name: string;
  rowCount: number;
  columns: string[];
  createSql: string | null;
  rows: Record<string, SqlValue>[];
  /** True when the table held more than maxRowsPerTable rows: rows were not read. */
  rowsTruncated: boolean;
};

/**
 * One index as captured by direct SQL queries (probe-table indexes
 * excluded). Sources, per book §10.3: `PRAGMA index_list` (name,
 * unique, origin, partial) and `PRAGMA index_info` (ordered columns)
 * per table, cross-checked against the `sqlite_master` /
 * `sqlite_temp_master` index entries (which also supply `createSql`).
 *
 * `origin` is SQLite's own classification: `"c"` = created by an
 * explicit `CREATE INDEX`, `"u"` = autoindex for a UNIQUE constraint,
 * `"pk"` = autoindex for a PRIMARY KEY. `columns` holds plain column
 * names in index order; it is empty for an expression index (whose
 * columns are expressions, not plain names — `createSql` then carries
 * the definition). `createSql` is null for autoindexes: SQLite stores
 * no SQL text for them.
 */
export type IndexCapture = {
  name: string;
  table: string;
  columns: string[];
  unique: boolean;
  origin: "c" | "u" | "pk";
  partial: boolean;
  createSql: string | null;
};

/**
 * One database state capture. `captured` is false when the state could
 * not be read completely (query error or a table over the row cap); the
 * run then fails closed to INCOMPLETE. `uncommittedPreview` is true when
 * a transaction was still open at capture time: the rows describe
 * uncommitted state and must never be reported as persisted (book §12.3).
 *
 * `indexes` / `tempIndexes` are the T006-FIX-1 index capture (book
 * §10.3): every index on every captured table, including UNIQUE- and
 * PK-derived autoindexes. They are optional so a capture built without
 * index data (e.g. a legacy synthetic capture in tests) stays valid;
 * `undefined` means "indexes were not captured" and the diff falls back
 * to UNIQUE-derived coverage only. The runner always sets both fields.
 */
export type StateCapture = {
  captured: boolean;
  captureError: string | null;
  uncommittedPreview: boolean;
  tables: TableCapture[];
  /** TEMP tables live apart from main-table counts (MDD-28). */
  tempTables: TableCapture[];
  indexes?: IndexCapture[];
  tempIndexes?: IndexCapture[];
  rowCounts: Record<string, number>;
  foreignKeyViolations: ForeignKeyViolation[];
  contractChecks: ContractCheck[];
  foreignKeysEnabled: boolean | null;
};

/** Everything the runner learned from one run, including its cleanup. */
export type RunnerResult = {
  runId: string;
  fixtureId: string;
  executionStatus: ExecutionStatus;
  sqliteError: string | null;
  failedStatementIndex: number | null;
  failedStatement: string | null;
  statementLog: StatementOutcome[];
  transactionOpenAfterError: boolean;
  transactionStateAfterError: TxnState | null;
  /** True when a transaction was still open at the end of the run (error or not). */
  transactionOpenAfterRun: boolean;
  before: StateCapture | null;
  after: StateCapture | null;
  /** Committed-state capture taken after the cleanup rollback, if one happened. */
  afterRollback: StateCapture | null;
  incompleteReason: string | null;
  rejected: boolean;
  rejections: SqlRejection[];
  cancelled: boolean;
  timedOut: boolean;
  /** The internal probe table existed in the run DB; captures exclude it. */
  probeTablePresentDuringRun: boolean;
  /** How many times the progress handler fired during this run (0 when no handler was installed). */
  progressHandlerCalls: number;
  dbInstanceId: number | null;
  dbDestroyed: boolean;
  rolledBack: boolean;
  durationMs: number;
};

export type RunMigrationOptions = {
  runId?: string;
  /** Per-run wall-clock limit; default RUN_TIMEOUT_MS (5000). */
  timeoutMs?: number;
  cancelToken?: CancelToken;
  /** Per-table row cap for state capture; default MAX_ROWS (2000). */
  maxRowsPerTable?: number;
};

// ---------------------------------------------------------------------------
// SQL text handling: splitting + dangerous-statement detection
// ---------------------------------------------------------------------------

type ScanMode =
  | "code"
  | "single-quote"
  | "double-quote"
  | "backtick"
  | "bracket"
  | "line-comment"
  | "block-comment";

/**
 * Split SQL on `;` outside string literals, quoted identifiers and
 * comments. Single quotes honour `''` escapes; double quotes, backticks
 * and `[...]` identifiers honour their doubled closers. Empty fragments
 * are dropped. This is the splitter the runner executes by — a statement
 * is never silently merged with its neighbour.
 */
export function splitStatements(sql: string): string[] {
  const out: string[] = [];
  let current = "";
  let mode: ScanMode = "code";
  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    const next = sql[i + 1];
    if (mode === "code") {
      if (ch === "'") {
        mode = "single-quote";
        current += ch;
      } else if (ch === '"') {
        mode = "double-quote";
        current += ch;
      } else if (ch === "`") {
        mode = "backtick";
        current += ch;
      } else if (ch === "[") {
        mode = "bracket";
        current += ch;
      } else if (ch === "-" && next === "-") {
        mode = "line-comment";
        current += "--";
        i += 1;
      } else if (ch === "/" && next === "*") {
        mode = "block-comment";
        current += "/*";
        i += 1;
      } else if (ch === ";") {
        if (current.trim().length > 0) out.push(current.trim());
        current = "";
      } else {
        current += ch;
      }
      continue;
    }
    if (mode === "line-comment") {
      current += ch;
      if (ch === "\n") mode = "code";
      continue;
    }
    if (mode === "block-comment") {
      current += ch;
      if (ch === "*" && next === "/") {
        current += "/";
        i += 1;
        mode = "code";
      }
      continue;
    }
    // Inside a string or quoted identifier: only its own closer ends it.
    current += ch;
    if (mode === "single-quote" && ch === "'") {
      if (next === "'") {
        current += "'";
        i += 1;
      } else {
        mode = "code";
      }
    } else if (mode === "double-quote" && ch === '"') {
      if (next === '"') {
        current += '"';
        i += 1;
      } else {
        mode = "code";
      }
    } else if (mode === "backtick" && ch === "`") {
      if (next === "`") {
        current += "`";
        i += 1;
      } else {
        mode = "code";
      }
    } else if (mode === "bracket" && ch === "]") {
      mode = "code";
    }
  }
  if (current.trim().length > 0) out.push(current.trim());
  return out;
}

/**
 * Strip string literals and comments, leaving SQL code only. Used for
 * dangerous-statement detection so a keyword inside a string (e.g.
 * `INSERT ... VALUES ('ATTACH')`) can never trigger — or hide — a rule.
 * Literals are replaced by spaces so keyword positions stay aligned.
 */
function codeOnly(sql: string): string {
  let out = "";
  let mode: ScanMode = "code";
  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    const next = sql[i + 1];
    if (mode === "code") {
      if (ch === "'") {
        mode = "single-quote";
        out += " ";
      } else if (ch === '"') {
        mode = "double-quote";
        out += " ";
      } else if (ch === "`") {
        mode = "backtick";
        out += " ";
      } else if (ch === "[") {
        mode = "bracket";
        out += " ";
      } else if (ch === "-" && next === "-") {
        mode = "line-comment";
        out += "  ";
        i += 1;
      } else if (ch === "/" && next === "*") {
        mode = "block-comment";
        out += "  ";
        i += 1;
      } else {
        out += ch;
      }
      continue;
    }
    if (mode === "line-comment") {
      out += ch === "\n" ? "\n" : " ";
      if (ch === "\n") mode = "code";
      continue;
    }
    if (mode === "block-comment") {
      out += " ";
      if (ch === "*" && next === "/") {
        out += " ";
        i += 1;
        mode = "code";
      }
      continue;
    }
    out += " ";
    if (mode === "single-quote" && ch === "'") {
      if (next === "'") {
        out += " ";
        i += 1;
      } else {
        mode = "code";
      }
    } else if (mode === "double-quote" && ch === '"') {
      if (next === '"') {
        out += " ";
        i += 1;
      } else {
        mode = "code";
      }
    } else if (mode === "backtick" && ch === "`") {
      if (next === "`") {
        out += " ";
        i += 1;
      } else {
        mode = "code";
      }
    } else if (mode === "bracket" && ch === "]") {
      mode = "code";
    }
  }
  return out;
}

/**
 * Values that explicitly disable `PRAGMA writable_schema` (book §9.2).
 * SQLite treats any non-zero value as true, so the allow-list is the
 * falsy spellings only — `0`, `OFF`, `FALSE`, `NO` (case-insensitive,
 * quoted or bare) — plus a bare read with no value at all. Everything
 * else (`ON`, `1`, `2`, `0x1`, `'ON'`, …) is an enable and is
 * rejected. Fail-closed: a value we cannot recognise is not falsy.
 */
const FALSY_PRAGMA_VALUES = new Set(["0", "off", "false", "no"]);

/**
 * First keyword of a code-only statement, read the way SQLite lexes
 * it: skip leading whitespace (comments and string literals are
 * already blanked to spaces by codeOnly), then read one bare
 * identifier (`[A-Za-z_][A-Za-z0-9_$]*`). Returns "" when the
 * statement does not start with an identifier.
 *
 * A whitespace split misreads `ATTACH(':memory:')` as the word
 * `ATTACH(` — the keyword is glued to the opening paren with no
 * space between them — so the ATTACH rule never fired (FIX-FR1-02,
 * GPT R1 P1-R1-02). Reading the full identifier token also keeps
 * `ATTACH2` or `attached_items` from matching ATTACH.
 */
function firstKeyword(code: string): string {
  const m = /^[A-Za-z_][A-Za-z0-9_$]*/.exec(code.trimStart());
  return m === null ? "" : m[0].toUpperCase();
}

type QuotedToken = {
  text: string;
  quoted: boolean;
};

/**
 * A tiny scanner for one PRAGMA statement. SQLite accepts the pragma
 * name (and the optional schema prefix) as a bare identifier or as a
 * quoted identifier (`"name"`, `` `name` ``, `[name]`), and the value
 * as a bare token, a quoted string, or a parenthesised value. This
 * reads the name unquoted and the value with its quoting recorded,
 * so `PRAGMA "writable_schema"=ON`, `PRAGMA main."writable_schema"=ON`
 * and `PRAGMA writable_schema=0x1` are all judged on what SQLite
 * will actually do with them — the old code-only regex only saw
 * bare names and the old truthy set only knew `on/1/true/yes`
 * (T013 P1-1). Returns null when the statement does not parse as a
 * PRAGMA at all; callers fail closed on that.
 */
function scanPragma(statement: string): {
  name: string;
  value: QuotedToken | null;
} | null {
  let i = 0;
  const n = statement.length;
  const skipWsAndComments = (): void => {
    for (;;) {
      while (i < n && /\s/.test(statement[i])) i += 1;
      if (statement[i] === "-" && statement[i + 1] === "-") {
        while (i < n && statement[i] !== "\n") i += 1;
        continue;
      }
      if (statement[i] === "/" && statement[i + 1] === "*") {
        i += 2;
        while (i < n && !(statement[i] === "*" && statement[i + 1] === "/")) {
          i += 1;
        }
        i += 2;
        continue;
      }
      return;
    }
  };
  /** One identifier, bare or quoted; returns its unquoted text. */
  const readIdentifier = (): QuotedToken | null => {
    const ch = statement[i];
    if (ch === '"' || ch === "`") {
      const quote = ch;
      let j = i + 1;
      let text = "";
      while (j < n) {
        if (statement[j] === quote) {
          if (statement[j + 1] === quote) {
            text += quote;
            j += 2;
            continue;
          }
          i = j + 1;
          return { text, quoted: true };
        }
        text += statement[j];
        j += 1;
      }
      return null; // unterminated
    }
    if (ch === "[") {
      const j = statement.indexOf("]", i + 1);
      if (j === -1) return null;
      const text = statement.slice(i + 1, j);
      i = j + 1;
      return { text, quoted: true };
    }
    const m = /^[A-Za-z_][A-Za-z0-9_$]*/.exec(statement.slice(i));
    if (m === null) return null;
    i += m[0].length;
    return { text: m[0], quoted: false };
  };
  /** One pragma value: quoted string / quoted identifier / bare token. */
  const readValue = (): QuotedToken | null => {
    const ch = statement[i];
    if (ch === "'") {
      let j = i + 1;
      let text = "";
      while (j < n) {
        if (statement[j] === "'") {
          if (statement[j + 1] === "'") {
            text += "'";
            j += 2;
            continue;
          }
          i = j + 1;
          return { text, quoted: true };
        }
        text += statement[j];
        j += 1;
      }
      return null; // unterminated
    }
    if (ch === '"' || ch === "`" || ch === "[") {
      return readIdentifier();
    }
    const m = /^[^\s;)]+/.exec(statement.slice(i));
    if (m === null) return null;
    i += m[0].length;
    return { text: m[0], quoted: false };
  };

  skipWsAndComments();
  const keyword = readIdentifier();
  if (keyword === null || keyword.text.toLowerCase() !== "pragma") return null;
  skipWsAndComments();
  const first = readIdentifier();
  if (first === null) return null;
  let name = first.text;
  skipWsAndComments();
  if (statement[i] === ".") {
    i += 1;
    skipWsAndComments();
    const second = readIdentifier();
    if (second === null) return null;
    name = second.text;
  }
  skipWsAndComments();
  if (i >= n || statement[i] === ";") return { name, value: null };
  if (statement[i] === "=") {
    i += 1;
    skipWsAndComments();
    const value = readValue();
    if (value === null) return null;
    return { name, value };
  }
  if (statement[i] === "(") {
    i += 1;
    skipWsAndComments();
    if (statement[i] === ")") {
      // Empty parens: a value slot is present but holds nothing —
      // not a bare read and not an explicit falsy value.
      return { name, value: { text: "", quoted: false } };
    }
    const value = readValue();
    if (value === null) return null;
    return { name, value };
  }
  return null;
}

/**
 * Contents of every single-quoted string literal and every
 * double-quoted span in a statement. A double-quoted span is a
 * quoted identifier in strict SQLite, but with double-quoted-string
 * (DQS) fallback it is a string literal whenever no such column
 * exists, so for the file-path check it is treated as a string too
 * (e.g. `PRAGMA temp_store_directory="/tmp"` — T013 P1-1).
 */
function quotedContents(sql: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    if (ch === "'" || ch === '"') {
      const quote = ch;
      let j = i + 1;
      let text = "";
      let closed = false;
      while (j < sql.length) {
        if (sql[j] === quote) {
          if (sql[j + 1] === quote) {
            text += quote;
            j += 2;
            continue;
          }
          closed = true;
          break;
        }
        text += sql[j];
        j += 1;
      }
      if (closed) {
        out.push(text);
        i = j + 1;
      } else {
        i = sql.length; // unterminated: nothing more to collect
      }
    } else {
      i += 1;
    }
  }
  return out;
}

/**
 * Whether a statement calls `load_extension` — bare or quoted
 * (`"load_extension"`, `` `load_extension` ``, `[load_extension]`),
 * in any case — outside string literals and comments. SQLite parses a
 * quoted function name as a call, but `codeOnly()` blanks quoted
 * spans, so the old `/\bload_extension\s*\(/` test on code-only text
 * missed `SELECT "load_extension"('/tmp/x.so')` (FIX-R2-01, GPT R2
 * P2-R2-01). A quoted span that is not a bare identifier (spaces,
 * parens, …) is a string literal, not a call, and is skipped — as is
 * a `load_extension` name with no `(` after it (a column name or an
 * alias, not a call). Single-quoted strings and comments are
 * skipped, so a mention inside them never triggers, matching the
 * other rules. The UI detector (src/ui/dangerous-sql.ts) carries the
 * same helper, kept in sync.
 */
function hasLoadExtensionCall(statement: string): boolean {
  const n = statement.length;
  let i = 0;
  /** One identifier at `i`, bare or quoted; null when unterminated. */
  const readIdentifier = (): { text: string; next: number } | null => {
    const ch = statement[i];
    if (ch === '"' || ch === "`") {
      const quote = ch;
      let j = i + 1;
      let text = "";
      while (j < n) {
        if (statement[j] === quote) {
          if (statement[j + 1] === quote) {
            text += quote;
            j += 2;
            continue;
          }
          return { text, next: j + 1 };
        }
        text += statement[j];
        j += 1;
      }
      return null; // unterminated
    }
    if (ch === "[") {
      const j = statement.indexOf("]", i + 1);
      if (j === -1) return null; // unterminated
      return { text: statement.slice(i + 1, j), next: j + 1 };
    }
    const m = /^[A-Za-z_][A-Za-z0-9_$]*/.exec(statement.slice(i));
    if (m === null) return null;
    return { text: m[0], next: i + m[0].length };
  };
  /** True when the identifier just read is a `load_extension` call. */
  const isCall = (text: string, next: number): boolean => {
    if (text.toLowerCase() !== "load_extension") return false;
    let j = next;
    while (j < n && /\s/.test(statement[j])) j += 1;
    return statement[j] === "(";
  };
  while (i < n) {
    const ch = statement[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === "-" && statement[i + 1] === "-") {
      while (i < n && statement[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && statement[i + 1] === "*") {
      i += 2;
      while (i < n && !(statement[i] === "*" && statement[i + 1] === "/")) {
        i += 1;
      }
      i += 2;
      continue;
    }
    if (ch === "'") {
      i += 1;
      while (i < n) {
        if (statement[i] === "'") {
          if (statement[i + 1] === "'") {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (ch === '"' || ch === "`" || ch === "[") {
      const id = readIdentifier();
      if (id === null) return false; // unterminated quote: rest is string content
      i = id.next;
      if (isCall(id.text, id.next)) return true;
      continue;
    }
    const m = /^[A-Za-z_][A-Za-z0-9_$]*/.exec(statement.slice(i));
    if (m !== null) {
      i += m[0].length;
      if (isCall(m[0], i)) return true;
      continue;
    }
    i += 1;
  }
  return false;
}

/**
 * Reject dangerous SQL before execution (book §9.2), fail-closed.
 * Returns every rejection; an empty list means the SQL may run.
 *
 *   - ATTACH / DETACH as a statement's first keyword;
 *   - `load_extension(` anywhere in code, bare or quoted — see
 *     `hasLoadExtensionCall` (string literals excluded);
 *   - `VACUUM ... INTO ...` (writes a database file to the host);
 *   - `PRAGMA [schema.]writable_schema` set to anything other than
 *     an explicit falsy value (`0` / `OFF` / `FALSE` / `NO`,
 *     quoted or bare) — the pragma name may be quoted (`"…"`,
 *     `` `…` ``, `[…]`, with an optional quoted schema prefix) and
 *     the value may be `=` or `(…)` form, a non-1 non-zero number
 *     (`2`, `0x1`), or a quoted string (`'ON'`);
 *   - any PRAGMA whose argument is a quoted string (single- or
 *     double-quoted, DQS fallback) containing a path separator
 *     (`/` or `\`): pragmas that take a file path.
 *
 * Deliberately allowed: PRAGMA foreign_keys=ON/OFF (MDD-08 and other
 * fixtures depend on it), PRAGMA journal_mode / encoding / application_id
 * and other non-path pragmas, and a bare `PRAGMA writable_schema` read.
 */
export function validateMigrationSql(sql: string): SqlRejection[] {
  const rejections: SqlRejection[] = [];
  const statements = splitStatements(sql);
  for (let index = 0; index < statements.length; index += 1) {
    const statement = statements[index];
    const code = codeOnly(statement);
    const firstWord = firstKeyword(code);
    const reject = (rule: SqlRejection["rule"], message: string): void => {
      rejections.push({ statementIndex: index, statement, rule, message });
    };
    if (firstWord === "ATTACH") {
      reject("ATTACH", `statement ${index + 1} rejected: ATTACH is forbidden (book §9.2)`);
      continue;
    }
    if (firstWord === "DETACH") {
      reject("DETACH", `statement ${index + 1} rejected: DETACH is forbidden (book §9.2)`);
      continue;
    }
    if (hasLoadExtensionCall(statement)) {
      reject(
        "LOAD_EXTENSION",
        `statement ${index + 1} rejected: load_extension is forbidden (book §9.2)`,
      );
      continue;
    }
    if (firstWord === "VACUUM" && /\bINTO\b/i.test(code)) {
      reject(
        "VACUUM_INTO",
        `statement ${index + 1} rejected: VACUUM INTO writes a database file (book §9.2)`,
      );
      continue;
    }
    if (firstWord === "PRAGMA") {
      // The pragma name is read unquoted (scanPragma), so quoted
      // names (`"writable_schema"`, `[writable_schema]`,
      // `` `writable_schema` ``, `main."writable_schema"`) match
      // exactly like bare ones. The value is judged fail-closed:
      // only an explicit falsy value (0 / OFF / FALSE / NO, quoted
      // or bare) or a bare read with no value is allowed — any other
      // value (`ON`, `1`, `2`, `0x1`, `'ON'`, …) enables the pragma
      // in SQLite and is rejected.
      const parsed = scanPragma(statement);
      if (parsed !== null) {
        if (
          parsed.name.toLowerCase() === "writable_schema" &&
          parsed.value !== null &&
          !FALSY_PRAGMA_VALUES.has(parsed.value.text.trim().toLowerCase())
        ) {
          reject(
            "PRAGMA_WRITABLE_SCHEMA",
            `statement ${index + 1} rejected: PRAGMA writable_schema=${parsed.value.text} is forbidden (book §9.2)`,
          );
          continue;
        }
      } else if (/\bwritable_schema\b/i.test(statement)) {
        // Unparseable PRAGMA that still names writable_schema: not
        // provably a bare read or a falsy set, so reject fail-closed.
        reject(
          "PRAGMA_WRITABLE_SCHEMA",
          `statement ${index + 1} rejected: PRAGMA writable_schema could not be verified safe (book §9.2)`,
        );
        continue;
      }
      // Any quoted content inside a PRAGMA that looks like a file
      // path is a file escape, whatever the pragma name. Single-
      // and double-quoted spans both count (DQS fallback).
      const pathLiteral = quotedContents(statement).find(
        (lit) => lit.includes("/") || lit.includes("\\"),
      );
      if (pathLiteral !== undefined) {
        reject(
          "PRAGMA_FILE_PATH",
          `statement ${index + 1} rejected: PRAGMA with file path ${JSON.stringify(pathLiteral)} is forbidden (book §9.2)`,
        );
        continue;
      }
    }
  }
  return rejections;
}

// ---------------------------------------------------------------------------
// Cross-thread cancellation
// ---------------------------------------------------------------------------

/**
 * A cancel token backed by a SharedArrayBuffer flag: the token can be
 * read inside the worker thread running the SQL while another thread
 * sets the flag (Atomics.store) mid-run. `buffer` is what the other
 * thread receives (via workerData or postMessage); the token itself is
 * only valid in the thread that created it.
 */
export function createSharedCancelToken(): {
  token: CancelToken;
  cancel: () => void;
  buffer: SharedArrayBuffer;
} {
  const buffer = new SharedArrayBuffer(4);
  const flag = new Int32Array(buffer);
  return {
    token: { isCancelled: () => Atomics.load(flag, 0) === 1 },
    cancel: () => {
      Atomics.store(flag, 0, 1);
    },
    buffer,
  };
}

/** Rebuild a CancelToken from a SharedArrayBuffer received from another thread. */
export function cancelTokenFromBuffer(buffer: SharedArrayBuffer): CancelToken {
  const flag = new Int32Array(buffer);
  return { isCancelled: () => Atomics.load(flag, 0) === 1 };
}

// ---------------------------------------------------------------------------
// State capture (direct SQL only; T007/T008 judge what is captured)
// ---------------------------------------------------------------------------

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

/**
 * Capture one table's columns, CREATE text, row count and rows.
 *
 * Schema identity (FIX-FR1-01, book §6 FR-07 / §9.1 / §10.3): every
 * query is qualified with the table's own schema (`main.` or `temp.`).
 * An unqualified `PRAGMA table_info` / `SELECT ... FROM "name"` resolves
 * a TEMP table first, so a TEMP table shadowing a main table used to
 * make the main capture return the TEMP table's columns and rows
 * (GPT R1 P0: a committed delete of main.users was reported as 0 rows
 * deleted because the capture read temp.users instead). The CREATE text
 * already came from the schema's own catalog (sqlite_master vs
 * sqlite_temp_master); the PRAGMA and the row queries now match it.
 *
 * ORDER BY uses the fixture's declared PK only when every PK column is
 * actually present in the captured columns: a TEMP table that shadows a
 * main table may have a different column set, and ordering by a missing
 * column would throw and fail the whole capture over a legitimate
 * migration intermediate. Row order is only a determinism aid — the
 * diff keys rows by PK regardless — so omitting it is safe.
 */
function captureTable(
  db: Database,
  name: string,
  spec: FixtureSpec,
  maxRows: number,
  temp = false,
): TableCapture {
  const schema = temp ? "temp" : "main";
  const info = db.selectObjects(
    `PRAGMA ${schema}.table_info(${quoteIdent(name)})`,
  );
  const columns = info.map((row) => String(row["name"]));
  // CREATE sql lives in sqlite_master for main tables, sqlite_temp_master
  // for TEMP tables.
  const catalog = temp ? "sqlite_temp_master" : "sqlite_master";
  const createRow = db.selectObjects(
    `SELECT sql FROM ${catalog} WHERE type='table' AND name='${name.replace(/'/g, "''")}'`,
  );
  const createSql =
    createRow.length > 0 ? String(createRow[0]["sql"] ?? "") || null : null;
  const rowCount = Number(
    db.selectValue(`SELECT COUNT(*) FROM ${schema}.${quoteIdent(name)}`),
  );
  let rows: Record<string, SqlValue>[] = [];
  let rowsTruncated = false;
  if (rowCount > maxRows) {
    rowsTruncated = true;
  } else {
    const pk = spec.primaryKeys[name];
    const orderBy =
      pk !== undefined &&
      pk.length > 0 &&
      pk.every((c) => columns.includes(c))
        ? `ORDER BY ${pk.map((c) => quoteIdent(c)).join(", ")}`
        : "";
    rows = db.selectObjects(
      `SELECT * FROM ${schema}.${quoteIdent(name)} ${orderBy}`,
    ) as Record<string, SqlValue>[];
  }
  return { name, rowCount, columns, createSql, rows, rowsTruncated };
}

/**
 * Capture every index on the given tables (T006-FIX-1, book §10.3).
 * Per table: `PRAGMA index_list` for name / unique / origin /
 * partial, then `PRAGMA index_info` for the ordered columns. The
 * result is cross-checked against the catalog's index entries
 * (`sqlite_master` / `sqlite_temp_master`, which also supply the
 * CREATE INDEX text): every index_list entry must have a catalog
 * entry for the same table, and every catalog entry for a captured
 * table must appear in index_list. Any query failure or mismatch
 * throws: an unreadable or inconsistent index state must fail the
 * whole capture closed, never silently report a partial index set
 * as complete. Probe-table indexes are excluded (the probe table
 * itself never appears in `tableNames`, and catalog entries for it
 * are skipped in the cross-check).
 *
 * Schema identity (FIX-FR1-01): `PRAGMA index_list` / `PRAGMA
 * index_info` are qualified with the table's own schema (`main.` /
 * `temp.`). Unqualified, a TEMP index of the same name shadows the
 * main one, so the main capture would report the TEMP index's
 * columns. The catalog cross-check was already schema-separated and
 * is unchanged.
 */
function captureIndexes(
  db: Database,
  tableNames: string[],
  temp = false,
): IndexCapture[] {
  const schema = temp ? "temp" : "main";
  const catalog = temp ? "sqlite_temp_master" : "sqlite_master";
  const master = new Map<string, { table: string; sql: string | null }>();
  for (const row of db.selectObjects(
    `SELECT name, tbl_name, sql FROM ${catalog} WHERE type='index'`,
  )) {
    master.set(String(row["name"]), {
      table: String(row["tbl_name"]),
      sql: row["sql"] === null ? null : String(row["sql"]),
    });
  }
  const out: IndexCapture[] = [];
  for (const table of tableNames) {
    const list = db.selectObjects(
      `PRAGMA ${schema}.index_list(${quoteIdent(table)})`,
    );
    for (const entry of list) {
      const name = String(entry["name"]);
      const origin = String(entry["origin"]);
      if (origin !== "c" && origin !== "u" && origin !== "pk") {
        throw new Error(
          `unexpected PRAGMA index_list origin ${JSON.stringify(origin)} for index ${name} on table ${table}`,
        );
      }
      const info = db.selectObjects(
        `PRAGMA ${schema}.index_info(${quoteIdent(name)})`,
      );
      const columns = info
        .map((r) => ({
          seqno: Number(r["seqno"]),
          // Expression-index columns come back with a null name
          // (cid -2); they are not plain columns.
          name: r["name"] === null ? null : String(r["name"]),
        }))
        .sort((a, b) => a.seqno - b.seqno)
        .map((c) => c.name)
        .filter((c): c is string => c !== null);
      const masterEntry = master.get(name);
      if (masterEntry === undefined) {
        throw new Error(
          `index ${name} on table ${table} is in PRAGMA index_list but missing from ${catalog}`,
        );
      }
      if (masterEntry.table !== table) {
        throw new Error(
          `index ${name} belongs to table ${masterEntry.table} in ${catalog} but was listed under ${table}`,
        );
      }
      out.push({
        name,
        table,
        columns,
        unique: Number(entry["unique"]) === 1,
        origin,
        partial: Number(entry["partial"]) === 1,
        createSql: masterEntry.sql,
      });
    }
  }
  const seen = new Set(out.map((i) => i.name));
  for (const [name, entry] of master) {
    if (entry.table === PROBE_TABLE) continue;
    if (!tableNames.includes(entry.table)) continue;
    if (!seen.has(name)) {
      throw new Error(
        `index ${name} on table ${entry.table} is in ${catalog} but missing from PRAGMA index_list`,
      );
    }
  }
  out.sort((a, b) =>
    a.table === b.table
      ? a.name.localeCompare(b.name)
      : a.table.localeCompare(b.table),
  );
  return out;
}

/**
 * Capture the current database state with direct SQL queries. The probe
 * table is excluded from every list, count and row set. TEMP tables are
 * captured separately (they live in sqlite_temp_master, not
 * sqlite_master). Throws on any query failure: an unreadable state must
 * fail closed, never silently return a partial capture.
 */
function captureState(
  db: Database,
  spec: FixtureSpec,
  uncommittedPreview: boolean,
  maxRows: number,
): StateCapture {
  const mainNames = db
    .selectObjects(
      "SELECT name FROM sqlite_master WHERE type='table' " +
        "AND name NOT LIKE 'sqlite_%' AND name != '" +
        PROBE_TABLE +
        "'",
    )
    .map((row) => String(row["name"]))
    .sort();
  const tempNames = db
    .selectObjects(
      "SELECT name FROM sqlite_temp_master WHERE type='table' " +
        "AND name NOT LIKE 'sqlite_%' AND name != '" +
        PROBE_TABLE +
        "'",
    )
    .map((row) => String(row["name"]))
    .sort();

  const tables = mainNames.map((name) =>
    captureTable(db, name, spec, maxRows, false),
  );
  const tempTables = tempNames.map((name) =>
    captureTable(db, name, spec, maxRows, true),
  );
  // Index capture (T006-FIX-1, book §10.3): throws on any query
  // failure or catalog/index_list mismatch, failing the whole
  // capture closed — never a silent partial index set.
  const indexes = captureIndexes(db, mainNames, false);
  const tempIndexes = captureIndexes(db, tempNames, true);
  const rowCounts: Record<string, number> = {};
  for (const table of tables) rowCounts[table.name] = table.rowCount;
  const truncated =
    tables.some((t) => t.rowsTruncated) ||
    tempTables.some((t) => t.rowsTruncated);

  // Schema identity (FIX-FR1-01): `PRAGMA foreign_key_check` is
  // qualified `main.`. Verified on the real WASM engine (3.54.1) that
  // the bare form already reports main-schema violations only — a
  // TEMP-table violation did NOT appear in it — but the qualification
  // makes the main-only scope explicit instead of relying on that
  // engine behaviour. TEMP-schema violations are not part of the
  // frozen main-schema oracle (StateCapture carries no temp
  // violations field); see FIX_FR1_01_PROGRESS.md.
  const fkRows = db.selectObjects("PRAGMA main.foreign_key_check");
  const foreignKeyViolations: ForeignKeyViolation[] = fkRows.map((row) => ({
    table: String(row["table"]),
    rowid: row["rowid"] as SqlValue,
    fkid: row["fkid"] as SqlValue,
  }));

  const existing = new Set(mainNames);
  const contractChecks: ContractCheck[] = spec.relationshipContracts.map(
    (contract, contractIndex) => {
      const childExists = existing.has(contract.childTable);
      const parentExists = existing.has(contract.parentTable);
      const base = {
        contractIndex,
        childTable: contract.childTable,
        childColumns: [...contract.childColumns],
        parentTable: contract.parentTable,
        parentColumns: [...contract.parentColumns],
        childExists,
        parentExists,
      };
      if (!childExists || !parentExists) {
        return { ...base, orphanCount: null, sampleOrphans: [] };
      }
      // NULL semantics (FIX-FR1-03): the previous `NOT IN` form missed
      // orphans whenever a parent key column contained a NULL:
      // `'user_999' NOT IN (NULL, ...)` is UNKNOWN, not TRUE, so the
      // row was filtered out of the WHERE clause. The correlated
      // NOT EXISTS below compares child/parent keys column by column
      // with `=`:
      //   - a child FK column that is NULL is not an orphan (SQL FK
      //     semantics: NULL means "no reference") and stays excluded
      //     by the guard below — the guard is unchanged;
      //   - a parent key column that is NULL can never match a child
      //     key (`NULL = x` is UNKNOWN), so a child row whose key
      //     matches no parent row — including when the only
      //     candidate parent keys are NULL — is an orphan and is now
      //     found;
      //   - composite keys match only when every column pair is
      //     equal; one unequal (or NULL) column makes the row orphan.
      // Schema identity (FIX-FR1-01) is unchanged: both sides stay
      // qualified `main.`, so a TEMP table shadowing either name
      // cannot supply the orphan data. COUNT and sampling share the
      // same FROM/WHERE, so the count and the witnesses agree.
      const guard = contract.childColumns
        .map((c) => `c.${quoteIdent(c)} IS NOT NULL`)
        .join(" AND ");
      const parentEq = contract.childColumns
        .map(
          (c, i) =>
            `p.${quoteIdent(contract.parentColumns[i])} = c.${quoteIdent(c)}`,
        )
        .join(" AND ");
      const fromWhere =
        `FROM main.${quoteIdent(contract.childTable)} c ` +
        `WHERE ${guard} AND NOT EXISTS ` +
        `(SELECT 1 FROM main.${quoteIdent(contract.parentTable)} p WHERE ${parentEq})`;
      const orphanCount = Number(
        db.selectValue(`SELECT COUNT(*) ${fromWhere}`),
      );
      const sampleOrphans = db.selectObjects(
        `SELECT * ${fromWhere} LIMIT 5`,
      ) as Record<string, SqlValue>[];
      return { ...base, orphanCount, sampleOrphans };
    },
  );

  let foreignKeysEnabled: boolean | null = null;
  try {
    const value = db.selectValue("PRAGMA foreign_keys");
    foreignKeysEnabled = Number(value) === 1;
  } catch {
    foreignKeysEnabled = null;
  }

  return {
    captured: !truncated,
    captureError: truncated
      ? "a table exceeded the per-table row cap; rows were not captured"
      : null,
    uncommittedPreview,
    tables,
    tempTables,
    indexes,
    tempIndexes,
    rowCounts,
    foreignKeyViolations,
    contractChecks,
    foreignKeysEnabled,
  };
}

function failedCapture(error: unknown): StateCapture {
  return {
    captured: false,
    captureError: error instanceof Error ? error.message : String(error),
    uncommittedPreview: false,
    tables: [],
    tempTables: [],
    rowCounts: {},
    foreignKeyViolations: [],
    contractChecks: [],
    foreignKeysEnabled: null,
  };
}

// ---------------------------------------------------------------------------
// The runner
// ---------------------------------------------------------------------------

function emptyResult(
  runId: string,
  fixtureId: string,
  durationMs: number,
): RunnerResult {
  return {
    runId,
    fixtureId,
    executionStatus: "INCOMPLETE",
    sqliteError: null,
    failedStatementIndex: null,
    failedStatement: null,
    statementLog: [],
    transactionOpenAfterError: false,
    transactionStateAfterError: null,
    transactionOpenAfterRun: false,
    before: null,
    after: null,
    afterRollback: null,
    incompleteReason: null,
    rejected: false,
    rejections: [],
    cancelled: false,
    timedOut: false,
    probeTablePresentDuringRun: false,
    progressHandlerCalls: 0,
    dbInstanceId: null,
    dbDestroyed: false,
    rolledBack: false,
    durationMs,
  };
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Execute one migration run (book §9.1 steps 1-7, 10):
 *
 *   validate + size-limit → fresh :memory: DB (adapter) → foreign_keys=ON
 *   → schema + seed → before capture → migration statements in order,
 *   no outer transaction → on error: error + txn state + after capture
 *   (uncommitted preview) → only then: rollback if open, after-rollback
 *   capture, destroy DB.
 *
 * The function is synchronous: SQLite WASM executes synchronously, and
 * the progress handler is what makes mid-run cancellation and timeout
 * possible at all. A run that cannot install its progress handler does
 * not execute user SQL — it returns INCOMPLETE instead of running
 * without a timeout guard.
 */
export function runMigration(
  sqlite3: Sqlite3Static,
  spec: FixtureSpec,
  migrationSql: string,
  options: RunMigrationOptions = {},
): RunnerResult {
  const started = Date.now();
  const runId =
    options.runId ?? `run-${started}-${Math.floor(Math.random() * 1e6)}`;
  const timeoutMs = options.timeoutMs ?? RUN_TIMEOUT_MS;
  const maxRows = options.maxRowsPerTable ?? MAX_ROWS;
  const result = emptyResult(runId, spec.fixtureId, 0);
  const finish = (): RunnerResult => {
    result.durationMs = Date.now() - started;
    return result;
  };

  // Step 1: pre-execution rejection (book §9.2). No database is created.
  const rejections = validateMigrationSql(migrationSql);
  if (rejections.length > 0) {
    result.rejected = true;
    result.rejections = rejections;
    result.executionStatus = "FAILED";
    result.sqliteError = rejections[0].message;
    result.dbDestroyed = true; // nothing was created; no live DB remains
    return finish();
  }
  const sqlBytes = new TextEncoder().encode(migrationSql).length;
  if (sqlBytes > 262144) {
    result.rejected = true;
    result.executionStatus = "FAILED";
    result.sqliteError = `migration SQL is ${sqlBytes} bytes, over the 262144 byte limit`;
    result.dbDestroyed = true;
    return finish();
  }

  let handle: ManagedDb | null = null;
  try {
    // Step 2: fresh database, proved fresh by the adapter (T003).
    handle = createMemoryDb(sqlite3);
    result.dbInstanceId = handle.instanceId;
    verifyFreshDb(handle);
    const probeCount = Number(
      handle.db.selectValue(
        `SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='${PROBE_TABLE}'`,
      ),
    );
    result.probeTablePresentDuringRun = probeCount === 1;
    if (!result.probeTablePresentDuringRun) {
      throw new Error("freshness probe table missing after verifyFreshDb");
    }
  } catch (e) {
    result.executionStatus = "INCOMPLETE";
    result.sqliteError = errorMessage(e);
    result.incompleteReason = "database-creation-failed";
    if (handle !== null) destroyDb(handle);
    result.dbDestroyed = handle === null || handle.destroyed;
    return finish();
  }

  const db = handle.db;
  const dbPtr = db.pointer;
  if (dbPtr === undefined) {
    result.executionStatus = "INCOMPLETE";
    result.sqliteError = "db.pointer is undefined";
    result.incompleteReason = "database-creation-failed";
    destroyDb(handle);
    result.dbDestroyed = handle.destroyed;
    return finish();
  }
  let handlerInstalled = false;
  // FIX-R2 (T013 P2-1): the handler must be cleared BEFORE the
  // after-capture (step 7), not only in the finally below — an
  // expired deadline would otherwise interrupt the capture queries
  // themselves and lose the failure-time evidence on large tables.
  // Idempotent, so the finally can call it again as a safety net.
  // Declared here, outside the try, so both the try body and the
  // finally below can reach it.
  let handlerCleared = false;
  const clearProgressHandler = (): void => {
    if (!handlerInstalled || handlerCleared) return;
    handlerCleared = true;
    try {
      sqlite3.capi.sqlite3_progress_handler(dbPtr, 0, 0, 0);
    } catch {
      // Clearing a handler on a dying connection is best-effort.
    }
  };
  try {
    // Progress handler: the only way to interrupt a running statement.
    // Fires every 1000 VM instructions; checks the cancel token first,
    // then the wall-clock deadline. Returning 1 aborts the statement
    // with SQLITE_INTERRUPT. Installed before ANY user SQL runs, and
    // cleared before the after-capture (step 7) — after capture, the
    // finally below clears it again as a safety net, before destroy.
    let abortReason: "cancelled" | "timeout" | null = null;
    const deadline = started + timeoutMs;
    const onProgress = (): number => {
      result.progressHandlerCalls += 1;
      if (options.cancelToken?.isCancelled()) {
        if (abortReason === null) abortReason = "cancelled";
        return 1;
      }
      if (Date.now() >= deadline) {
        if (abortReason === null) abortReason = "timeout";
        return 1;
      }
      return 0;
    };
    sqlite3.capi.sqlite3_progress_handler(dbPtr, 1000, onProgress, 0);
    handlerInstalled = true;

    // Step 3: fixture configuration, then schema + seed (book §9.1).
    // A failure here is a setup failure, not a migration failure:
    // INCOMPLETE, never a migration verdict.
    try {
      db.exec("PRAGMA foreign_keys=ON;");
      for (const stmt of splitStatements(spec.schemaSql)) db.exec(stmt);
      for (const stmt of splitStatements(spec.seedSql)) db.exec(stmt);
    } catch (e) {
      result.executionStatus = "INCOMPLETE";
      result.sqliteError = `fixture setup failed: ${errorMessage(e)}`;
      // FIX-R2 (T013 P2-1): the timeout budget runs from function
      // entry, so the deadline can expire while setup is still
      // running. An interrupt there is a timeout, not a setup
      // failure — label it as one (and likewise for a cancel).
      if (abortReason === "timeout") {
        result.timedOut = true;
        result.incompleteReason = "timeout";
      } else if (abortReason === "cancelled") {
        result.cancelled = true;
        result.incompleteReason = "cancelled";
      } else {
        result.incompleteReason = "fixture-setup-failed";
      }
      return finish();
    }

    // Step 4: before capture.
    try {
      result.before = captureState(db, spec, false, maxRows);
    } catch (e) {
      result.before = failedCapture(e);
    }
    if (result.before !== null && !result.before.captured) {
      result.executionStatus = "INCOMPLETE";
      result.sqliteError = result.before.captureError;
      // FIX-R2 (T013 P2-1): same budget rule as setup — an interrupt
      // during the before-capture is a timeout / cancel, not a
      // capture failure. A truncated capture (abortReason null)
      // keeps "before-capture-incomplete".
      if (abortReason === "timeout") {
        result.timedOut = true;
        result.incompleteReason = "timeout";
      } else if (abortReason === "cancelled") {
        result.cancelled = true;
        result.incompleteReason = "cancelled";
      } else {
        result.incompleteReason = "before-capture-incomplete";
      }
      return finish();
    }

    // Step 5: the migration itself, statement by statement, in order,
    // with no outer transaction added (book §9.1 step 5, FR-04).
    let failed = false;
    for (const [index, stmt] of splitStatements(migrationSql).entries()) {
      try {
        db.exec(stmt);
        result.statementLog.push({ index, sql: stmt, status: "OK" });
      } catch (e) {
        const message = errorMessage(e);
        result.statementLog.push({
          index,
          sql: stmt,
          status: "FAILED",
          error: message,
        });
        result.failedStatementIndex = index;
        result.failedStatement = stmt;
        result.sqliteError = message;
        failed = true;
        break;
      }
    }

    // Step 5b: defense-in-depth (FIX-FR1-02, GPT R1 P1-R1-02). The
    // pre-execution validator is the gate, but if any statement still
    // attached a database — e.g. a future validator bypass — the run
    // must not report SUCCEEDED: only `main` (and `temp`, when the
    // migration uses temp tables, MDD-28) may be listed. Read-only
    // check; it never changes what executed, only the verdict, and
    // the after-capture below still runs so the failure-time evidence
    // is preserved. Fail-closed: an unreadable list is INCOMPLETE,
    // like the unreadable transaction state in step 6.
    let attachedDbNames: string[] = [];
    try {
      const rows = db.selectObjects("PRAGMA database_list");
      attachedDbNames = rows
        .map((row) => String(row["name"] ?? ""))
        .filter((name) => name !== "main" && name !== "temp");
    } catch (e) {
      result.executionStatus = "INCOMPLETE";
      result.sqliteError = `database list unreadable after migration: ${errorMessage(e)}`;
      result.incompleteReason = "database-list-unreadable";
      return finish();
    }
    if (attachedDbNames.length > 0 && result.sqliteError === null) {
      result.sqliteError =
        `unexpected attached database(s) after migration: ${attachedDbNames.join(", ")} (book §9.2)`;
    }

    // Step 6: transaction state on the same connection (book §9.1 step 6).
    let txn: TxnState | null = null;
    try {
      txn = readTransactionState(sqlite3, handle);
    } catch (e) {
      // The connection state itself is unreadable: fail closed.
      result.executionStatus = "INCOMPLETE";
      result.sqliteError = result.sqliteError ?? errorMessage(e);
      result.incompleteReason = "transaction-state-unreadable";
      return finish();
    }
    const txnOpen = txn.autocommit === 0;
    result.transactionOpenAfterRun = txnOpen;
    if (failed) {
      result.transactionStateAfterError = txn;
      result.transactionOpenAfterError = txnOpen;
    }

    // Step 7: after capture — before any rollback (book §9.1 step 7).
    // An interrupt (cancel / timeout) turns the run INCOMPLETE even if
    // a statement had already failed: the run did not finish.
    if (abortReason === "cancelled") {
      result.cancelled = true;
      result.executionStatus = "INCOMPLETE";
      result.incompleteReason = "cancelled";
    } else if (abortReason === "timeout") {
      result.timedOut = true;
      result.executionStatus = "INCOMPLETE";
      result.incompleteReason = "timeout";
    } else if (failed || attachedDbNames.length > 0) {
      // FAILED covers both a failed statement and the step-5b
      // defense-in-depth detection (an attached database): the
      // sqliteError for the latter was set at detection time.
      result.executionStatus = "FAILED";
    } else {
      result.executionStatus = "SUCCEEDED";
    }
    // FIX-R2 (T013 P2-1): clear the progress handler BEFORE the
    // after-capture. The capture queries are bounded by MAX_ROWS
    // and need no timeout protection; leaving the handler installed
    // lets an expired deadline interrupt them and lose the
    // failure-time evidence on large tables. The migration itself
    // (step 5, above) still ran under the handler, so its timeout
    // protection is unchanged.
    clearProgressHandler();
    try {
      result.after = captureState(db, spec, txnOpen, maxRows);
    } catch (e) {
      result.after = failedCapture(e);
    }
    if (result.after !== null && !result.after.captured) {
      result.executionStatus = "INCOMPLETE";
      result.sqliteError =
        result.sqliteError ?? result.after.captureError;
      result.incompleteReason = "after-capture-incomplete";
    }
    return finish();
  } catch (e) {
    // Anything unexpected above the statement loop (e.g. the progress
    // handler could not be installed) fails closed to INCOMPLETE.
    if (!handlerInstalled && result.before === null) {
      result.executionStatus = "INCOMPLETE";
      result.sqliteError = errorMessage(e);
      result.incompleteReason = "run-aborted-before-execution";
    } else {
      result.executionStatus = "INCOMPLETE";
      result.sqliteError = result.sqliteError ?? errorMessage(e);
      result.incompleteReason =
        result.incompleteReason ?? "unexpected-runner-error";
    }
    return finish();
  } finally {
    // Step 10, only after all capture: clear the progress handler FIRST
    // (an expired deadline must not interrupt the cleanup ROLLBACK
    // itself), then roll back an open transaction, take the
    // committed-state capture, and destroy the database. Cleanup runs
    // even when the migration failed or was interrupted. (FIX-R2: the
    // handler is already cleared before the after-capture above;
    // this call is the idempotent safety net for early returns.)
    try {
      clearProgressHandler();
      if (handle !== null && !handle.destroyed) {
        let open = false;
        try {
          open = readTransactionState(sqlite3, handle).autocommit === 0;
        } catch {
          open = false;
        }
        if (open) {
          try {
            db.exec("ROLLBACK;");
            result.rolledBack = true;
          } catch {
            // Best effort: the DB is destroyed below either way, and
            // the after-capture already recorded the failure state.
            result.rolledBack = false;
          }
          if (result.rolledBack) {
            try {
              result.afterRollback = captureState(db, spec, false, maxRows);
            } catch (e) {
              result.afterRollback = failedCapture(e);
            }
          }
        }
      }
    } finally {
      if (handle !== null) destroyDb(handle);
      result.dbDestroyed = handle === null || handle.destroyed;
    }
  }
}
