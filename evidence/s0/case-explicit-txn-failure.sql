-- P041-T001 S0 case D: failure INSIDE an explicit transaction.
-- Verbatim from PROJECT_BOOK.md §12.3.
-- Expected: execution FAILED, the transaction is still OPEN afterwards
-- (transactionOpenAfterError=true), the in-transaction snapshot shows
-- legacy_items dropped, and only AFTER evidence collection may the
-- worker ROLLBACK and destroy the database. The uncommitted state must
-- never be reported as persisted.
BEGIN;
DROP TABLE legacy_items;
INSERT INTO new_items(id) SELECT id FROM missing_source;
