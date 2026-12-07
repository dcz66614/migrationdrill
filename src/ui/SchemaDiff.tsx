// P041 MigrationDrill — schema diff tab (T011).
//
// Renders report.tableDiffs: per-table change (added / dropped /
// changed / unchanged) with columns added and removed. A dropped
// table with rows is data loss, not a cosmetic rename — the report
// never infers renames (PROJECT_BOOK.md §10.3).

import type { MigrationDrillReport } from "../core/types";

export function SchemaDiff(props: {
  report: MigrationDrillReport;
}): React.JSX.Element {
  if (props.report.tableDiffs.length === 0) {
    return <p>No schema differences recorded for this run.</p>;
  }
  return (
    <table className="data-table">
      <thead>
        <tr>
          <th>Table</th>
          <th>Change</th>
          <th>Columns added</th>
          <th>Columns removed</th>
        </tr>
      </thead>
      <tbody>
        {props.report.tableDiffs.map((d) => (
          <tr key={d.table}>
            <td>
              <code>{d.table}</code>
            </td>
            <td>{d.change}</td>
            <td>{d.columnsAdded.length > 0 ? d.columnsAdded.join(", ") : "—"}</td>
            <td>
              {d.columnsRemoved.length > 0 ? d.columnsRemoved.join(", ") : "—"}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
