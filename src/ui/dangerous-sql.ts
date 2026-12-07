// P041 MigrationDrill — dangerous-SQL client-side detector (T011).
//
// Pure, UI-side mirror of the runner's rejection rules
// (PROJECT_BOOK.md §9.2; src/worker/sql-runner.ts). The runner inside
// the Worker is the authority: it rejects ATTACH / DETACH, extension
// loading, `PRAGMA writable_schema=ON`, `VACUUM INTO` and PRAGMA file
// paths before execution and reports the run FAILED. This module only
// lets the editor *warn at the submission entry point* — it never
// decides the run outcome, and a warning here never suppresses the
// runner's own verdict. A statement flagged here that is still run
// must come back FAILED with the runner's rejection message, never
// silently swallowed.
//
// Detection is deliberately conservative: string literals and comments
// are stripped before matching, so `INSERT ... VALUES ('ATTACH')`
// never triggers, matching the runner's token-aware behaviour.
// The PRAGMA checks mirror the runner's FIX-R1 scanner
// (src/worker/sql-runner.ts `scanPragma`): quoted pragma names
// (`"writable_schema"`, `` `writable_schema` ``, `[writable_schema]`,
// `main."writable_schema"`), any non-falsy value (`2`, `0x1`,
// `'ON'`), and file paths in single- or double-quoted (DQS) spans.

/** One dangerous statement found in the SQL text. */
export type DangerousStatement = {
  /** 1-based statement index in the submitted SQL. */
  statementIndex: number;
  /** The rule that fired (same vocabulary as the runner). */
  rule:
    | "ATTACH"
    | "DETACH"
    | "LOAD_EXTENSION"
    | "VACUUM_INTO"
    | "WRITABLE_SCHEMA"
    | "PRAGMA_FILE_PATH";
  /** Human-readable explanation shown in the editor. */
  reason: string;
};

type ScanMode =
  | "code"
  | "single-quote"
  | "double-quote"
  | "backtick"
  | "bracket"
  | "line-comment"
  | "block-comment";

/** Split SQL on top-level `;` (outside strings, quoted identifiers, comments). */
function splitSqlStatements(sql: string): string[] {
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

/** Strip string literals, quoted identifiers and comments, leaving code only. */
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
 * Contents of every single-quoted string literal and every
 * double-quoted span. Double-quoted spans count too: with
 * double-quoted-string (DQS) fallback they are strings whenever no
 * such column exists (`PRAGMA temp_store_directory="/tmp"`).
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
        i = sql.length;
      }
    } else {
      i += 1;
    }
  }
  return out;
}

/** Values that explicitly disable `PRAGMA writable_schema` (see runner). */
const FALSY_PRAGMA_VALUES = new Set(["0", "off", "false", "no"]);

type QuotedToken = {
  text: string;
  quoted: boolean;
};

/**
 * Mirror of the runner's `scanPragma` (src/worker/sql-runner.ts):
 * reads one PRAGMA statement's name unquoted (bare or `"…"` /
 * `` `…` `` / `[…]`, with an optional quoted schema prefix) and its
 * value (`=` or `(…)` form, bare or quoted). Returns null when the
 * statement does not parse as a PRAGMA.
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
      return null;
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
      return null;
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
      return { name, value: { text: "", quoted: false } };
    }
    const value = readValue();
    if (value === null) return null;
    return { name, value };
  }
  return null;
}

/**
 * First keyword of a code-only statement, read the way SQLite lexes
 * it — same helper as the runner's `firstKeyword`
 * (src/worker/sql-runner.ts), kept in sync: skip leading whitespace
 * (comments and string literals are already blanked to spaces by
 * codeOnly), then read one bare identifier
 * (`[A-Za-z_][A-Za-z0-9_$]*`). A whitespace split misreads
 * `ATTACH(':memory:')` as the word `ATTACH(` and never fires the
 * ATTACH rule (FIX-FR1-02, GPT R1 P1-R1-02).
 */
function firstKeyword(code: string): string {
  const m = /^[A-Za-z_][A-Za-z0-9_$]*/.exec(code.trimStart());
  return m === null ? "" : m[0].toUpperCase();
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
 * other rules. Mirror of the runner's helper
 * (src/worker/sql-runner.ts), kept in sync.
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
 * Scan SQL text for statements the runner will reject. Returns one
 * entry per offending statement (first matching rule per statement),
 * in statement order. Returns [] for clean SQL.
 */
export function detectDangerousSql(sql: string): DangerousStatement[] {
  const statements = splitSqlStatements(sql);
  const found: DangerousStatement[] = [];
  statements.forEach((stmt, idx) => {
    const statementIndex = idx + 1;
    const code = codeOnly(stmt);
    const firstWord = firstKeyword(code);
    if (firstWord === "ATTACH") {
      found.push({
        statementIndex,
        rule: "ATTACH",
        reason: `Statement ${statementIndex} rejected: ATTACH is forbidden (book §9.2)`,
      });
      return;
    }
    if (firstWord === "DETACH") {
      found.push({
        statementIndex,
        rule: "DETACH",
        reason: `Statement ${statementIndex} rejected: DETACH is forbidden (book §9.2)`,
      });
      return;
    }
    if (hasLoadExtensionCall(stmt)) {
      found.push({
        statementIndex,
        rule: "LOAD_EXTENSION",
        reason: `Statement ${statementIndex} rejected: load_extension is forbidden (book §9.2)`,
      });
      return;
    }
    // Same rule as the runner (FIX-FR1-02): VACUUM is only dangerous
    // as the statement's first keyword — a `\bVACUUM\b` anywhere in
    // the statement would also flag e.g. a trigger body the runner
    // lets through and SQLite itself rejects at execution.
    if (firstWord === "VACUUM" && /\bINTO\b/i.test(code)) {
      found.push({
        statementIndex,
        rule: "VACUUM_INTO",
        reason: `Statement ${statementIndex} rejected: VACUUM INTO writes a database file (book §9.2)`,
      });
      return;
    }
    if (firstWord === "PRAGMA") {
      // Same rule as the runner: only an explicit falsy value
      // (0 / OFF / FALSE / NO, quoted or bare) or a bare read is
      // allowed for writable_schema; the name may be quoted and
      // the value may be `2`, `0x1`, `'ON'`, …
      const parsed = scanPragma(stmt);
      if (parsed !== null) {
        if (
          parsed.name.toLowerCase() === "writable_schema" &&
          parsed.value !== null &&
          !FALSY_PRAGMA_VALUES.has(parsed.value.text.trim().toLowerCase())
        ) {
          found.push({
            statementIndex,
            rule: "WRITABLE_SCHEMA",
            reason: `Statement ${statementIndex} rejected: PRAGMA writable_schema=${parsed.value.text} is forbidden (book §9.2)`,
          });
          return;
        }
      } else if (/\bwritable_schema\b/i.test(stmt)) {
        // Unparseable PRAGMA naming writable_schema: warn
        // fail-closed, like the runner rejects it.
        found.push({
          statementIndex,
          rule: "WRITABLE_SCHEMA",
          reason: `Statement ${statementIndex} rejected: PRAGMA writable_schema could not be verified safe (book §9.2)`,
        });
        return;
      }
      // Any PRAGMA whose quoted argument (single- or double-quoted,
      // DQS fallback) contains a path separator is a file escape —
      // same rule as the runner, whatever the pragma name
      // (temp_store_directory included).
      const pathLiteral = quotedContents(stmt).find(
        (lit) => lit.includes("/") || lit.includes("\\"),
      );
      if (pathLiteral !== undefined) {
        found.push({
          statementIndex,
          rule: "PRAGMA_FILE_PATH",
          reason: `Statement ${statementIndex} rejected: PRAGMA with a file path is forbidden (book §9.2)`,
        });
        return;
      }
    }
  });
  return found;
}
