// P041 MigrationDrill — S0 live self-check (T011, src/app/).
//
// Why this exists: T001's `npm run test:s0` harness loads the built
// app at "/" and waits for a *live* S0 PoC run to finish
// (`window.__S0_DONE__` + `window.__S0_RESULTS__`, items A–G). T011
// replaces the T001 PoC shell with the formal UI, so nothing in the
// product renders the PoC any more — but the S0 regression gate must
// stay live on the current build. This module keeps it live by
// running the real PoC (`evidence/s0/poc/run-poc.ts`, its own
// Dedicated Web Worker, terminated afterwards) once in the
// background on app mount, and exposing that live run's results on
// the same window globals.
//
// This is NOT cached or frozen evidence: the results are whatever
// the live run just observed. If the PoC itself fails, the globals
// are still set (allPass false) so test:s0 fails fast with a real
// verdict instead of timing out, and the product UI keeps working —
// the self-check never blocks or breaks the rehearsal flow. The
// PoC workers are separate from the product Worker; the check
// writes nothing to localStorage / IndexedDB.

import { runPoc } from "../../evidence/s0/poc/run-poc";
import type { PocResults, S0ItemId } from "../../evidence/s0/poc/types";

declare global {
  interface Window {
    __S0_RESULTS__?: PocResults;
    __S0_DONE__?: boolean;
  }
}

let started = false;

const S0_ITEM_IDS: S0ItemId[] = ["A", "B", "C", "D", "E", "F", "G"];

/** Minimal failing PocResults, used only when the live PoC throws. */
function failedResults(error: string): PocResults {
  const now = new Date().toISOString();
  return {
    startedAt: now,
    finishedAt: now,
    durationMs: 0,
    sqliteVersion: "",
    sqliteVersionNumber: 0,
    sqliteSourceId: "",
    items: S0_ITEM_IDS.map((id) => ({
      id,
      title: `S0 item ${id}`,
      pass: false,
      summary: `S0 self-check did not complete: ${error}`,
      evidence: { error },
    })),
    allPass: false,
    cases: {},
  };
}

/**
 * Run the live S0 PoC once (no-op on later calls, including the
 * React StrictMode double-effect in dev). Fire-and-forget: the
 * caller must not await it.
 */
export function runS0SelfCheckOnce(): void {
  if (started) return;
  started = true;
  runPoc()
    .then(() => {
      // runPoc already set window.__S0_RESULTS__ / __S0_DONE__.
    })
    .catch((e: unknown) => {
      const message = e instanceof Error ? e.message : String(e);
      window.__S0_RESULTS__ = failedResults(message);
      window.__S0_DONE__ = true;
    });
}
