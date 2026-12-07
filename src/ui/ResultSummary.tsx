// P041 MigrationDrill — result summary (T011).
//
// The two status axes are shown as two separate cards, never merged
// into one "safe" label (PROJECT_BOOK.md §0.1, §6.1):
//   left  — execution: SUCCEEDED / FAILED / INCOMPLETE, SQLite error,
//           transaction-open-after-error note;
//   right — data impact: NO_KNOWN_DAMAGE / DATA_LOSS / ... /
//           UNPROVABLE, with the row-diff counts.
// Below the cards, tabs: Schema Diff, Rows, Relationships, Minimal
// Witness, Raw JSON. Every finding drills down to row-level witness
// records. The fixed synthetic-preview disclaimer is pinned at the
// bottom of the result section (sticky) as well as in the page
// header.

import { useState } from "react";
import {
  SYNTHETIC_PREVIEW_DISCLAIMER,
  type MigrationDrillReport,
} from "../core/types";
import { downloadReport } from "../io/report-export";
import {
  executionNote,
  impactCounts,
  impactNote,
} from "./result-helpers";
import { SchemaDiff } from "./SchemaDiff";
import { RowDiff } from "./RowDiff";
import { WitnessPanel } from "./WitnessPanel";
import { JsonReport } from "./JsonReport";

type TabId = "schema" | "rows" | "relationships" | "witness" | "json";

const TABS: { id: TabId; label: string }[] = [
  { id: "schema", label: "Schema Diff" },
  { id: "rows", label: "Rows" },
  { id: "relationships", label: "Relationships" },
  { id: "witness", label: "Minimal Witness" },
  { id: "json", label: "Raw JSON" },
];

export function ResultSummary(props: {
  report: MigrationDrillReport;
  fixtureTitle: string;
}): React.JSX.Element {
  const [tab, setTab] = useState<TabId>("rows");
  const [selectedWitnessId, setSelectedWitnessId] = useState<string | null>(
    props.report.findings.length > 0 ? props.report.findings[0].findingId : null,
  );
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const counts = impactCounts(props.report);
  const selectedFinding = props.report.findings.find(
    (f) => f.findingId === selectedWitnessId,
  );

  const handleDownload = (): void => {
    try {
      downloadReport(props.report);
      setDownloadError(null);
    } catch (e) {
      setDownloadError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <section aria-label="Rehearsal result">
      <h2>
        Result — {props.report.fixtureId}: {props.fixtureTitle}
      </h2>
      <div className="result-cards">
        <article
          className={`status-card execution-${props.report.executionStatus.toLowerCase()}`}
          aria-label="Execution status"
        >
          <h3>Execution status</h3>
          <p className="status-value">{props.report.executionStatus}</p>
          <p>{executionNote(props.report)}</p>
          {props.report.sqliteError !== null && (
            <div>
              <strong>SQLite error:</strong>
              <pre className="error-text">{props.report.sqliteError}</pre>
            </div>
          )}
          {props.report.transactionOpenAfterError && (
            <p role="note" className="alert">
              The counts and diffs above show committed state, taken
              after rollback. The failure-time snapshot was only a
              preview of uncommitted state from a transaction that
              was still open when the error occurred; it was rolled
              back during cleanup and is not persisted state.
            </p>
          )}
          {props.report.executionStatus === "SUCCEEDED" &&
            !props.report.transactionOpenAfterError &&
            props.report.limitations.some((entry) => entry.startsWith("uncommitted:")) && (
              <p role="note" className="alert">
                The migration succeeded but left an explicit
                transaction open (no COMMIT); it was rolled back
                during cleanup. The counts and diffs above show
                committed state — the uncommitted changes were not
                persisted.
              </p>
            )}
          <dl className="counts">
            <div>
              <dt>SQLite version</dt>
              <dd>{props.report.sqliteVersion}</dd>
            </div>
            <div>
              <dt>Duration</dt>
              <dd>{props.report.durationMs} ms</dd>
            </div>
            <div>
              <dt>Run id</dt>
              <dd>
                <code>{props.report.runId}</code>
              </dd>
            </div>
          </dl>
        </article>
        <article
          className={`status-card impact-${props.report.impactStatus.toLowerCase()}`}
          aria-label="Data impact status"
        >
          <h3>Data impact status</h3>
          <p className="status-value">{props.report.impactStatus}</p>
          <p>{impactNote(props.report.impactStatus)}</p>
          <dl className="counts">
            <div>
              <dt>Rows deleted</dt>
              <dd>{counts.rowsDeleted}</dd>
            </div>
            <div>
              <dt>Rows inserted</dt>
              <dd>{counts.rowsInserted}</dd>
            </div>
            <div>
              <dt>Rows changed</dt>
              <dd>{counts.rowsChanged}</dd>
            </div>
            <div>
              <dt>Orphan references</dt>
              <dd>{counts.orphanReferences}</dd>
            </div>
            <div>
              <dt>Findings</dt>
              <dd>{counts.findingCount}</dd>
            </div>
          </dl>
        </article>
      </div>

      <div className="result-actions">
        <button type="button" className="primary" onClick={handleDownload}>
          Export JSON report
        </button>
        {downloadError !== null && (
          <p role="alert" className="alert">
            Download failed: {downloadError}
          </p>
        )}
      </div>

      <div className="tabs" role="tablist" aria-label="Result detail tabs">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            className={tab === t.id ? "tab selected" : "tab"}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div className="tab-panel">
        {tab === "schema" && <SchemaDiff report={props.report} />}
        {tab === "rows" && <RowDiff report={props.report} />}
        {tab === "relationships" &&
          (props.report.relationshipFindings.length === 0 ? (
            <p>
              No relationship findings in this run — the pre-migration
              relationship contracts held, or no relationship was
              affected.
            </p>
          ) : (
            <ul className="finding-list">
              {props.report.relationshipFindings.map((f) => (
                <li key={f.findingId}>
                  <strong>
                    {f.kind} ({f.severity})
                  </strong>{" "}
                  — {f.table} — {f.summary}
                </li>
              ))}
            </ul>
          ))}
        {tab === "witness" &&
          (props.report.findings.length === 0 ? (
            <p>No findings, so no witness records in this run.</p>
          ) : (
            <>
              <label>
                Finding{" "}
                <select
                  value={selectedWitnessId ?? ""}
                  onChange={(e) => setSelectedWitnessId(e.target.value)}
                >
                  {props.report.findings.map((f) => (
                    <option key={f.findingId} value={f.findingId}>
                      {f.findingId} — {f.kind} — {f.table}
                    </option>
                  ))}
                </select>
              </label>
              {selectedFinding !== undefined && (
                <WitnessPanel finding={selectedFinding} />
              )}
            </>
          ))}
        {tab === "json" && <JsonReport report={props.report} />}
      </div>

      <p className="disclaimer-sticky" role="note">
        {SYNTHETIC_PREVIEW_DISCLAIMER}
      </p>
    </section>
  );
}
