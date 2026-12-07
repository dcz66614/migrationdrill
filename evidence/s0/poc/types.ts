// P041-T001 S0 PoC — shared result types (PoC-internal, not the product
// contract; the formal types are a T002 deliverable).

export type S0ItemId = "A" | "B" | "C" | "D" | "E" | "F" | "G";

export interface S0Item {
  id: S0ItemId;
  title: string;
  pass: boolean;
  summary: string;
  /** Full observed evidence for this item (JSON-serialisable). */
  evidence: Record<string, unknown>;
}

export interface PocResults {
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  sqliteVersion: string;
  sqliteVersionNumber: number;
  sqliteSourceId: string;
  items: S0Item[];
  allPass: boolean;
  /** Raw per-case payloads returned by the Worker. */
  cases: Record<string, unknown>;
}

export interface CaseResult {
  caseId: string;
  ok: boolean;
  details: Record<string, unknown>;
}
