-- P041-T001 S0 case C: partial failure WITHOUT an explicit transaction.
-- Verbatim from PROJECT_BOOK.md §12.2.
-- Expected: execution FAILED at the last statement, but the earlier
-- DROP TABLE legacy_items and CREATE TABLE new_items were already
-- auto-committed and must still be observable afterwards.
-- The failure must NOT be reported as a full rollback.
DROP TABLE legacy_items;

CREATE TABLE new_items (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL
);

INSERT INTO new_items(id, name)
SELECT id, name FROM missing_source;
