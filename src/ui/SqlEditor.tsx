// P041 MigrationDrill — SQL editor (T011).
//
// Textarea + file import for the migration SQL. Shows input size
// against the frozen 256 KiB limit, the SHA-256 of the current text,
// and a warning at the submission entry point when the text contains
// a statement the runner will reject (ATTACH / DETACH, extension
// loading, dangerous PRAGMA — see dangerous-sql.ts). The warning is
// advisory: the runner inside the Worker is the authority, and a
// flagged statement that is still run must come back FAILED with the
// runner's rejection message, never silently swallowed.
//
// No database-connection input exists anywhere in this UI — the only
// database is the fresh in-memory SQLite database the Worker creates
// per run (PROJECT_BOOK.md §0.2, §13.1).

import { useEffect, useRef, useState } from "react";
import { MAX_SQL_BYTES, type FixtureSpec } from "../core/types";
import { sha256Hex } from "../core/report";
import { detectDangerousSql } from "./dangerous-sql";

export function SqlEditor(props: {
  fixture: FixtureSpec;
  sql: string;
  onChange: (sql: string) => void;
  onRun: () => void;
  running: boolean;
}): React.JSX.Element {
  const [sqlSha256, setSqlSha256] = useState<string>("");
  const [importError, setImportError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const byteSize = new TextEncoder().encode(props.sql).length;
  const oversize = byteSize > MAX_SQL_BYTES;
  const dangerous = detectDangerousSql(props.sql);
  const canRun =
    !props.running && props.sql.trim().length > 0 && !oversize;

  useEffect(() => {
    let cancelled = false;
    sha256Hex(props.sql)
      .then((hash) => {
        if (!cancelled) setSqlSha256(hash);
      })
      .catch(() => {
        if (!cancelled) setSqlSha256("");
      });
    return () => {
      cancelled = true;
    };
  }, [props.sql]);

  const handleImportFile = (file: File | undefined): void => {
    if (file === undefined) return;
    if (file.size > MAX_SQL_BYTES) {
      setImportError(
        `File is ${file.size} bytes — over the ${MAX_SQL_BYTES}-byte limit, not imported.`,
      );
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const text = typeof reader.result === "string" ? reader.result : "";
      if (new TextEncoder().encode(text).length > MAX_SQL_BYTES) {
        setImportError(
          `File text is over the ${MAX_SQL_BYTES}-byte limit, not imported.`,
        );
        return;
      }
      setImportError(null);
      props.onChange(text);
    };
    reader.onerror = () => {
      setImportError("Could not read the .sql file.");
    };
    reader.readAsText(file);
  };

  return (
    <section aria-label="Edit migration SQL">
      <h2>
        Edit migration SQL — {props.fixture.fixtureId}: {props.fixture.title}
      </h2>
      <p>
        SQLite dialect only. The SQL runs verbatim on a fresh{" "}
        <code>:memory:</code> database — no outer transaction is added,
        and explicit <code>BEGIN</code> / <code>COMMIT</code> keep their
        SQLite meaning. The report stores only the SHA-256 of this SQL,
        not the full text.
      </p>
      <label htmlFor="sql-editor">Migration SQL</label>
      <textarea
        id="sql-editor"
        value={props.sql}
        onChange={(e) => props.onChange(e.target.value)}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
            e.preventDefault();
            if (canRun) props.onRun();
          }
        }}
        rows={14}
        spellCheck={false}
        aria-describedby="sql-meta"
        placeholder="Paste SQLite migration SQL here, or import a .sql file."
      />
      <p id="sql-meta" className="sql-meta">
        Size: {byteSize.toLocaleString()} / {MAX_SQL_BYTES.toLocaleString()}{" "}
        bytes
        {sqlSha256 !== "" && (
          <>
            {" · "}SHA-256: <code>{sqlSha256}</code>
          </>
        )}
      </p>
      {oversize && (
        <p role="alert" className="alert">
          SQL is over the {MAX_SQL_BYTES.toLocaleString()}-byte limit.
          Shorten it before running.
        </p>
      )}
      {dangerous.length > 0 && (
        <div role="alert" className="alert">
          <p>
            <strong>
              This SQL contains a statement the runner will reject — it
              will return FAILED and nothing will execute:
            </strong>
          </p>
          <ul>
            {dangerous.map((d) => (
              <li key={`${d.statementIndex}-${d.rule}`}>{d.reason}</li>
            ))}
          </ul>
          <p>
            Remove the statement to run a rehearsal, or run it as-is to
            see the runner&apos;s FAILED verdict.
          </p>
        </div>
      )}
      {importError !== null && (
        <p role="alert" className="alert">
          {importError}
        </p>
      )}
      <div className="editor-actions">
        <button
          type="button"
          onClick={() => props.onChange(props.fixture.migrationSql)}
          disabled={props.running}
        >
          Restore example SQL
        </button>
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={props.running}
        >
          Import .sql file
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept=".sql,text/plain"
          hidden
          aria-label="Import a .sql file"
          onChange={(e) => {
            handleImportFile(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
        <button
          type="button"
          className="primary"
          onClick={props.onRun}
          disabled={!canRun}
        >
          {props.running ? "Running…" : "Run rehearsal"}
        </button>
      </div>
      <p className="hint">
        Keyboard: Tab to reach “Run rehearsal”, Enter activates it;
        Ctrl+Enter (Cmd+Enter on macOS) inside the editor runs it too.
      </p>
    </section>
  );
}
