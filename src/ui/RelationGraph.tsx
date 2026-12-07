// P041 MigrationDrill — relation graph (T011).
//
// SVG rendering of the fixture's tables (nodes) and declared
// foreign-key contracts (directed edges, labelled with the
// onDelete action). After a run, nodes/edges are coloured from the
// report: dropped tables red, affected tables/edges orange,
// unchanged neutral grey. Clicking a node selects the table; the
// panel below lists that table's findings and witness records so a
// graph click drills down to row-level evidence.

import { useState } from "react";
import type { FixtureSpec, MigrationDrillReport } from "../core/types";
import { buildGraphModel } from "./graph-model";
import { findingsForTable, witnessDisplayId, witnessRowSummary, witnessesForTable } from "./result-helpers";

const NODE_W = 150;
const NODE_H = 44;
const COL_GAP = 200;
const ROW_GAP = 84;
const PAD = 20;

const STATUS_FILL: Record<string, string> = {
  unchanged: "#eef1f4",
  affected: "#fde8c8",
  dropped: "#fbd9d3",
};
const STATUS_STROKE: Record<string, string> = {
  unchanged: "#8a94a0",
  affected: "#b45309",
  dropped: "#b91c1c",
};

export function RelationGraph(props: {
  fixture: FixtureSpec;
  report: MigrationDrillReport | null;
}): React.JSX.Element {
  const [selectedTable, setSelectedTable] = useState<string | null>(null);
  const model = buildGraphModel(props.fixture, props.report);
  const width =
    PAD * 2 +
    (model.nodes.reduce((m, n) => Math.max(m, n.column), 0) + 1) * COL_GAP;
  const height =
    PAD * 2 +
    Math.max(1, model.nodes.reduce((m, n) => Math.max(m, n.row), 0) + 1) *
      ROW_GAP;

  const nodePos = new Map(
    model.nodes.map((n) => [
      n.table,
      {
        x: PAD + n.column * COL_GAP,
        y: PAD + n.row * ROW_GAP,
        node: n,
      },
    ]),
  );

  const selectedFindings =
    selectedTable === null || props.report === null
      ? []
      : findingsForTable(props.report.findings, selectedTable);
  const selectedWitnesses =
    selectedTable === null || props.report === null
      ? []
      : witnessesForTable(props.report.witnesses, selectedTable);

  return (
    <section aria-label="Relationship graph">
      <h2>Relationship graph</h2>
      <p>
        Tables as nodes, foreign keys as directed edges labelled with
        their delete action. Click a table to see its findings and
        witness records.
      </p>
      <svg
        width={width}
        height={height}
        role="img"
        aria-label={`Relationship graph for ${props.fixture.fixtureId}: ${model.nodes.length} tables, ${model.edges.length} foreign-key edges`}
        className="relation-graph"
      >
        <defs>
          <marker
            id="arrow"
            viewBox="0 0 10 10"
            refX="9"
            refY="5"
            markerWidth="7"
            markerHeight="7"
            orient="auto-start-reverse"
          >
            <path d="M 0 0 L 10 5 L 0 10 z" fill="#5b6672" />
          </marker>
          <marker
            id="arrow-broken"
            viewBox="0 0 10 10"
            refX="9"
            refY="5"
            markerWidth="7"
            markerHeight="7"
            orient="auto-start-reverse"
          >
            <path d="M 0 0 L 10 5 L 0 10 z" fill="#b91c1c" />
          </marker>
        </defs>
        {model.edges.map((edge) => {
          const child = nodePos.get(edge.childTable);
          const parent = nodePos.get(edge.parentTable);
          if (child === undefined || parent === undefined) return null;
          const x1 = child.x + NODE_W / 2;
          const y1 = child.y;
          const x2 = parent.x + NODE_W / 2;
          const y2 = parent.y + NODE_H;
          const midY = (y1 + y2) / 2;
          const d = `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`;
          return (
            <g key={`${edge.childTable}->${edge.parentTable}`}>
              <path
                d={d}
                fill="none"
                stroke={edge.broken ? "#b91c1c" : "#5b6672"}
                strokeWidth={edge.broken ? 2.5 : 1.5}
                strokeDasharray={edge.broken ? "6 3" : undefined}
                markerEnd={
                  edge.broken ? "url(#arrow-broken)" : "url(#arrow)"
                }
              />
              <text
                x={(x1 + x2) / 2 + 6}
                y={midY}
                fontSize="11"
                fill={edge.broken ? "#b91c1c" : "#5b6672"}
              >
                {edge.onDelete}
              </text>
            </g>
          );
        })}
        {model.nodes.map(({ table, status }) => {
          const pos = nodePos.get(table);
          if (pos === undefined) return null;
          return (
            <g
              key={table}
              role="button"
              tabIndex={0}
              aria-label={`Table ${table}, status ${status}. Activate to show findings.`}
              onClick={() => setSelectedTable(table)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setSelectedTable(table);
                }
              }}
              className="graph-node"
            >
              <rect
                x={pos.x}
                y={pos.y}
                width={NODE_W}
                height={NODE_H}
                rx={6}
                fill={STATUS_FILL[status]}
                stroke={
                  selectedTable === table ? "#111827" : STATUS_STROKE[status]
                }
                strokeWidth={selectedTable === table ? 3 : 1.5}
              />
              <text
                x={pos.x + NODE_W / 2}
                y={pos.y + 20}
                textAnchor="middle"
                fontSize="13"
                fontWeight="600"
                fill="#111827"
              >
                {table}
              </text>
              <text
                x={pos.x + NODE_W / 2}
                y={pos.y + 36}
                textAnchor="middle"
                fontSize="11"
                fill="#5b6672"
              >
                {status}
              </text>
            </g>
          );
        })}
      </svg>
      <p className="legend">
        <span className="legend-dropped">Red: dropped</span> ·{" "}
        <span className="legend-affected">Orange: affected</span> ·{" "}
        <span>Grey: unchanged</span> · dashed red edge: broken relationship
      </p>
      {selectedTable !== null && (
        <div className="graph-detail">
          <h3>Table: {selectedTable}</h3>
          {props.report === null && (
            <p>Run the rehearsal to see findings for this table.</p>
          )}
          {props.report !== null && selectedFindings.length === 0 && (
            <p>No findings for this table in the latest run.</p>
          )}
          {selectedFindings.length > 0 && (
            <ul>
              {selectedFindings.map((f) => (
                <li key={f.findingId}>
                  <strong>
                    {f.kind} ({f.severity})
                  </strong>
                  : {f.summary}
                </li>
              ))}
            </ul>
          )}
          {selectedWitnesses.length > 0 && (
            <>
              <h4>Witness records</h4>
              <ul>
                {selectedWitnesses.map((w) => (
                  <li key={witnessDisplayId(w)}>
                    <code>{witnessRowSummary(w)}</code>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </section>
  );
}
