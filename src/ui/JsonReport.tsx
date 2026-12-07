// P041 MigrationDrill — raw JSON report tab (T011).
//
// Shows the full migrationdrill.report/v1 JSON and offers the T010
// Blob download (report-export.ts). The JSON contains only the SQL
// SHA-256, never the full SQL text (PROJECT_BOOK.md §11.4).

import { useState } from "react";
import type { MigrationDrillReport } from "../core/types";
import { downloadReport, serializeReport } from "../io/report-export";

export function JsonReport(props: {
  report: MigrationDrillReport;
}): React.JSX.Element {
  const [downloadError, setDownloadError] = useState<string | null>(null);

  const handleDownload = (): void => {
    try {
      downloadReport(props.report);
      setDownloadError(null);
    } catch (e) {
      setDownloadError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div>
      <div className="editor-actions">
        <button type="button" className="primary" onClick={handleDownload}>
          Download JSON report
        </button>
      </div>
      {downloadError !== null && (
        <p role="alert" className="alert">
          Download failed: {downloadError}
        </p>
      )}
      <pre className="json-report">{serializeReport(props.report)}</pre>
    </div>
  );
}
