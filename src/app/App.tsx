// P041 MigrationDrill — main app flow (T011, src/app/).
//
// Flow (PROJECT_BOOK.md §5, §7):
//   select scenario → edit SQL → run / cancel / reset → result → witness
// The header always shows the product name, the SQLite WASM engine
// version once the Worker reports it, LOCAL / SYNTHETIC DATA ONLY,
// and the fixed synthetic-preview disclaimer. There is no database
// connection input anywhere: every run creates a fresh in-memory
// database in a Dedicated Web Worker and destroys it afterwards.
// No localStorage / IndexedDB is written; the report is exported
// with the T010 Blob download only.

import { useEffect, useRef, useState } from "react";
import {
  SYNTHETIC_PREVIEW_DISCLAIMER,
  type FixtureSpec,
  type MigrationDrillReport,
} from "../core/types";
import { FixtureGallery } from "../ui/FixtureGallery";
import { SqlEditor } from "../ui/SqlEditor";
import { RelationGraph } from "../ui/RelationGraph";
import { ResultSummary } from "../ui/ResultSummary";
import { startRun, type ActiveRun } from "./worker-client";
import { buildIncompleteReport } from "./cancelled-report";
import { runS0SelfCheckOnce } from "./s0-self-check";
import "./app.css";

type Phase = "select" | "edit" | "running" | "done";

export default function App(): React.JSX.Element {
  const [phase, setPhase] = useState<Phase>("select");
  const [fixture, setFixture] = useState<FixtureSpec | null>(null);
  const [sql, setSql] = useState("");
  const [report, setReport] = useState<MigrationDrillReport | null>(null);
  const [sqliteVersion, setSqliteVersion] = useState("");
  const [runNotice, setRunNotice] = useState<string | null>(null);
  const activeRunRef = useRef<ActiveRun | null>(null);

  // Keep the T001 S0 regression gate live on the current build: the
  // real PoC runs once in the background (see s0-self-check.ts).
  // It never blocks the UI and never affects rehearsal runs.
  useEffect(() => {
    runS0SelfCheckOnce();
  }, []);

  const selectFixture = (spec: FixtureSpec): void => {
    setFixture(spec);
    setSql(spec.migrationSql);
    setReport(null);
    setRunNotice(null);
    setPhase("edit");
  };

  const runRehearsal = (): void => {
    if (fixture === null || sql.trim().length === 0) return;
    setRunNotice(null);
    setReport(null);
    setPhase("running");
    const active = startRun(fixture, sql);
    activeRunRef.current = active;
    void active.promise.then(async (outcome) => {
      activeRunRef.current = null;
      const version = active.sqliteVersion();
      if (version !== "") setSqliteVersion(version);
      if (outcome.kind === "result") {
        setReport(outcome.response.report);
        setSqliteVersion(outcome.response.sqliteVersion);
        setPhase("done");
        return;
      }
      // Cancelled / failed / timed out: fail closed to
      // INCOMPLETE / UNPROVABLE, never "no damage".
      const incomplete = await buildIncompleteReport({
        runId: active.runId,
        fixtureId: fixture.fixtureId,
        migrationSql: sql,
        sqliteVersion: version,
        reason:
          outcome.kind === "cancelled"
            ? "cancelled by user"
            : outcome.error,
        sqliteError:
          outcome.kind === "cancelled" ? "Run cancelled by user." : outcome.error,
      });
      setReport(incomplete);
      setRunNotice(
        outcome.kind === "cancelled"
          ? "Run cancelled — recorded as INCOMPLETE."
          : `Run did not finish: ${outcome.error} Recorded as INCOMPLETE.`,
      );
      setPhase("done");
    });
  };

  const cancelRun = (): void => {
    activeRunRef.current?.cancel();
  };

  const resetAll = (): void => {
    activeRunRef.current?.cancel();
    activeRunRef.current = null;
    setFixture(null);
    setSql("");
    setReport(null);
    setRunNotice(null);
    setPhase("select");
  };

  const running = phase === "running";

  return (
    <div className="app">
      <header className="app-header">
        <div>
          <h1>MigrationDrill</h1>
          <p className="subtitle">
            SQLite migration rehearsal — synthetic data only, local
            browser only.
          </p>
        </div>
        <div className="header-status">
          <p>
            SQLite WASM{" "}
            {sqliteVersion !== "" ? sqliteVersion : "—"}
          </p>
          <p>LOCAL / SYNTHETIC DATA ONLY</p>
          <p className="disclaimer">{SYNTHETIC_PREVIEW_DISCLAIMER}</p>
        </div>
        <div className="header-actions">
          <button type="button" onClick={resetAll}>
            New rehearsal
          </button>
        </div>
      </header>

      <main>
        {phase === "select" && (
          <FixtureGallery
            selectedFixtureId={fixture?.fixtureId ?? null}
            onSelect={selectFixture}
          />
        )}

        {(phase === "edit" || running || phase === "done") &&
          fixture !== null && (
            <>
              <div className="editor-actions top-actions">
                <button type="button" onClick={resetAll}>
                  ← Back to scenarios
                </button>
                {running && (
                  <button
                    type="button"
                    className="cancel-button"
                    onClick={cancelRun}
                  >
                    Cancel run
                  </button>
                )}
              </div>
              <SqlEditor
                fixture={fixture}
                sql={sql}
                onChange={setSql}
                onRun={runRehearsal}
                running={running}
              />
              {running && (
                <p role="status" className="running-note">
                  Running in a Web Worker… the page stays responsive.
                  You can cancel at any time.
                </p>
              )}
              <RelationGraph fixture={fixture} report={report} />
              {runNotice !== null && (
                <p role="status" className="alert">
                  {runNotice}
                </p>
              )}
              {report !== null && phase === "done" && (
                <ResultSummary
                  report={report}
                  fixtureTitle={fixture.title}
                />
              )}
            </>
          )}
      </main>

      <footer className="app-footer">
        <p>{SYNTHETIC_PREVIEW_DISCLAIMER}</p>
        <p>
          MigrationDrill only rehearses SQLite SQL on fixed synthetic
          fixtures in a fresh in-memory database. It does not connect
          to any real database, and a clean rehearsal is not a
          guarantee for real data. Keep backups, staging checks and
          code review in your release process.
        </p>
      </footer>
    </div>
  );
}
