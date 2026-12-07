// P041 MigrationDrill — minimal witness panel (T011).
//
// Row-level drill-down for one finding: each witness record is shown
// with its table, canonical primary key, and before/after row
// versions. This is the evidence that proves the finding — a single
// deleted row, a child row plus its missing parent key, a pair of
// conflicting rows, or a before/after pair for a changed value
// (PROJECT_BOOK.md §10.5).

import type { Finding } from "../core/types";
import { witnessDisplayId } from "./result-helpers";

function renderRow(
  label: string,
  row: Record<string, string | number | null | boolean> | undefined,
): React.JSX.Element | null {
  if (row === undefined) return null;
  return (
    <div>
      <h5>{label}</h5>
      <table className="data-table witness-table">
        <thead>
          <tr>
            <th>Column</th>
            <th>Value</th>
          </tr>
        </thead>
        <tbody>
          {Object.entries(row).map(([column, value]) => (
            <tr key={column}>
              <td>
                <code>{column}</code>
              </td>
              <td>
                <code>{value === null ? "NULL" : String(value)}</code>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function WitnessPanel(props: { finding: Finding }): React.JSX.Element {
  const { finding } = props;
  return (
    <section aria-label={`Minimal witness for finding ${finding.findingId}`}>
      <h3>
        Minimal witness — {finding.findingId}: {finding.kind}
      </h3>
      <p>
        <strong>
          {finding.severity} · {finding.table}
        </strong>
        : {finding.summary}
        {finding.beforeCount !== undefined &&
          ` (before: ${finding.beforeCount}`}
        {finding.afterCount !== undefined &&
          `${finding.beforeCount !== undefined ? ", after: " : " (after: "}${finding.afterCount})`}
      </p>
      {finding.witness.length === 0 ? (
        <p>
          No witness record could be proven for this finding — the
          impact is unprovable for this item, not absent.
        </p>
      ) : (
        <ol className="witness-list">
          {finding.witness.map((w) => (
            <li key={witnessDisplayId(w)}>
              <p>
                <code>
                  {w.table} ·{" "}
                  {Object.entries(w.pk)
                    .map(([k, v]) => `${k}=${String(v)}`)
                    .join(", ")}
                </code>
              </p>
              {renderRow("Before", w.before)}
              {renderRow("After", w.after)}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
