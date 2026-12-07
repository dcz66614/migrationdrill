# P041-T011 UI interaction evidence (real headless Chromium, vite dev)

- Captured: 2026-12-06T23:37:56.421Z
- Base URL: http://localhost:5173 (vite dev, port 5173)
- Browser: Playwright Chromium (headless)
- Overall: ALL PASS

## Checks

- PASS **E01** gallery lists 30 scenarios — 30 cards
- PASS **E02** search filters to MDD-01 — 1 card(s)
- PASS **E03** editor prefilled with MDD-01 example SQL — 481 chars
- PASS **E04** relation graph renders nodes — 3 nodes
- PASS **E05** keyboard Tab reaches Run rehearsal — 3 Tab presses from editor
- PASS **E06** real Worker run of MDD-01 returns SUCCEEDED / DATA_LOSS — execution=SUCCEEDED impact=DATA_LOSS
- PASS **E07** fixed disclaimer visible on result page — sticky disclaimer bar
- PASS **E08** witness tab shows row-level witness records — witness panel rendered
- PASS **E09** graph node click shows table detail — graph detail panel
- PASS **E10** dangerous SQL shows entry-point warning — This SQL contains a statement the runner will reject — it will return FAILED and
- PASS **E11** dangerous SQL run returns FAILED with runner rejection (not swallowed) — execution=FAILED error=statement 1 rejected: ATTACH is forbidden (book §9.2)
- PASS **E12** no localStorage / sessionStorage written — {"localStorage":0,"sessionStorage":0}
- PASS **E13** reset returns to scenario selection — 30 cards, editor present=0
- PASS **E14** 360px layout has no horizontal overflow — gallery overflow=false editor overflow=false
- PASS **E15** no page errors during the session — clean console

## Screenshots

- 01-gallery.png — scenario gallery, 30 cards (1280x800)
- 02-editor-graph.png — MDD-01 editor prefilled + relation graph
- 03-result.png — real Worker run: SUCCEEDED / DATA_LOSS, two separate status cards, sticky disclaimer
- 04-witness.png — Minimal Witness tab, row-level before/after witness records
- 05-graph-detail.png — graph node click drills down to table findings
- 06-dangerous-warning.png — ATTACH entry-point warning in the editor
- 07-dangerous-failed.png — same SQL run: FAILED with the runner rejection message
- 08-reset.png — New rehearsal returns to the 30-scenario gallery
- 09-mobile-gallery.png — 360px gallery, no horizontal overflow
- 10-mobile-editor.png — 360px editor

## Keyboard check (E05)

- From the SQL editor, 3 Tab presses from editor; Enter on the focused Run button starts the run. Ctrl+Enter inside the editor is also wired to run.

## Notes

- The run in E06 is a real Worker run (not a mock): MDD-01 migration SQL executed by SQLite WASM in a Dedicated Web Worker; the report is migrationdrill.report/v1.
- Dangerous SQL (E10/E11) is rejected by the runner inside the Worker; the UI shows the FAILED verdict and the rejection message instead of swallowing it.
- No localStorage / sessionStorage entries were written during the session (E12).
