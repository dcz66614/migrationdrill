// P041 MigrationDrill — rows tab (T011).
//
// Renders the row-diff summary counts plus every finding as a
// selectable row: choosing a finding shows its witness records
// below (the same WitnessPanel used by the witness tab, scoped to
// the selected finding).

import { useState } from "react";
import type { MigrationDrillReport } from "../core/types";
import { impactCounts } from "./result-helpers";
import { WitnessPanel } from "./WitnessPanel";

export function RowDiff(props: {
  report: MigrationDrillReport;
}): React.JSX.Element {
  const counts = impactCounts(props.report);
  const [selectedFindingId, setSelectedFindingId] = useState<string | null>(
    props.report.findings.length > 0 ? props.report.findings[0].findingId : null,
  );
  const selected = props.report.findings.find(
    (f) => f.findingId === selectedFindingId,
  );

  return (
    <div>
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
      </dl>
      {props.report.findings.length === 0 ? (
        <p>No row-level findings in this run.</p>
      ) : (
        <>
          <ul className="finding-list">
            {props.report.findings.map((f) => (
              <li key={f.findingId}>
                <button
                  type="button"
                  className={
                    selectedFindingId === f.findingId
                      ? "finding-button selected"
                      : "finding-button"
                  }
                  aria-pressed={selectedFindingId === f.findingId}
                  onClick={() => setSelectedFindingId(f.findingId)}
                >
                  <strong>{f.kind}</strong> — {f.table} — {f.summary}
                </button>
              </li>
            ))}
          </ul>
          {selected !== undefined && <WitnessPanel finding={selected} />}
        </>
      )}
    </div>
  );
}
