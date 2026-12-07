// P041 MigrationDrill — relation-graph model (T011).
//
// Pure derivation of graph nodes/edges from a FixtureSpec plus, after
// a run, the report's findings. No rendering here so the layout and
// the status colouring are unit-testable.
//
// Layout: parents in column 0, children one column per FK depth
// (depth = longest parent chain). Node status after a run:
//   "dropped"  — table in a TABLE_DATA_DROPPED finding, or in
//                tableDiffs as TABLE_DROPPED (red);
//   "affected" — table in any other finding, or TABLE_CHANGED
//                (orange);
//   "unchanged" — otherwise (neutral grey).
// Edges carry the fixture's onDelete action as their label; an edge
// is "broken" (red) when either endpoint is dropped/affected by an
// ORPHAN_REFERENCE or cascade finding.

import type {
  FixtureSpec,
  MigrationDrillReport,
} from "../core/types";

export type NodeStatus = "unchanged" | "affected" | "dropped";

export type GraphNode = {
  table: string;
  column: number;
  row: number;
  status: NodeStatus;
};

export type GraphEdge = {
  childTable: string;
  parentTable: string;
  onDelete: string;
  broken: boolean;
};

export type GraphModel = {
  nodes: GraphNode[];
  edges: GraphEdge[];
};

/** Tables of a fixture: primaryKeys keys, plus any contract tables. */
export function fixtureTables(spec: FixtureSpec): string[] {
  const tables = new Set<string>(Object.keys(spec.primaryKeys));
  for (const c of spec.relationshipContracts) {
    tables.add(c.childTable);
    tables.add(c.parentTable);
  }
  return [...tables];
}

function depthOf(
  table: string,
  contracts: FixtureSpec["relationshipContracts"],
  seen: Set<string>,
): number {
  if (seen.has(table)) return 0;
  seen.add(table);
  let depth = 0;
  for (const c of contracts) {
    if (c.childTable === table) {
      depth = Math.max(
        depth,
        1 + depthOf(c.parentTable, contracts, new Set(seen)),
      );
    }
  }
  return depth;
}

/** Status of one table given a finished report (null = before any run). */
export function tableStatus(
  table: string,
  report: MigrationDrillReport | null,
): NodeStatus {
  if (report === null) return "unchanged";
  const droppedDiff = report.tableDiffs.some(
    (d) => d.table === table && d.change === "TABLE_DROPPED",
  );
  const droppedFinding = report.findings.some(
    (f) => f.table === table && f.kind === "TABLE_DATA_DROPPED",
  );
  if (droppedDiff || droppedFinding) return "dropped";
  const changedDiff = report.tableDiffs.some(
    (d) => d.table === table && d.change === "TABLE_CHANGED",
  );
  const anyFinding = report.findings.some((f) => f.table === table);
  if (changedDiff || anyFinding) return "affected";
  return "unchanged";
}

/** Build the graph model for a fixture, optionally coloured by a report. */
export function buildGraphModel(
  spec: FixtureSpec,
  report: MigrationDrillReport | null,
): GraphModel {
  const tables = fixtureTables(spec);
  const columns = new Map<number, string[]>();
  for (const table of tables) {
    const col = depthOf(table, spec.relationshipContracts, new Set());
    const list = columns.get(col) ?? [];
    list.push(table);
    columns.set(col, list);
  }
  const nodes: GraphNode[] = [];
  for (const [col, list] of [...columns.entries()].sort((a, b) => a[0] - b[0])) {
    list.sort();
    list.forEach((table, row) => {
      nodes.push({ table, column: col, row, status: tableStatus(table, report) });
    });
  }
  const nodeByTable = new Map(nodes.map((n) => [n.table, n]));
  const edges: GraphEdge[] = spec.relationshipContracts.map((c) => {
    const childStatus = nodeByTable.get(c.childTable)?.status ?? "unchanged";
    const parentStatus = nodeByTable.get(c.parentTable)?.status ?? "unchanged";
    const orphan = report !== null && report.findings.some(
      (f) =>
        f.kind === "ORPHAN_REFERENCE" &&
        (f.table === c.childTable || f.table === c.parentTable),
    );
    return {
      childTable: c.childTable,
      parentTable: c.parentTable,
      onDelete: c.onDelete,
      broken:
        orphan || childStatus === "dropped" || parentStatus === "dropped",
    };
  });
  return { nodes, edges };
}
