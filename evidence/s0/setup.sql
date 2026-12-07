-- P041-T001 S0 shared fixture setup (synthetic data only).
-- Used by cases B (cascade), C (partial failure) and D (explicit txn failure).
-- Mirrors PROJECT_BOOK.md §12.1 (users/sessions, ON DELETE CASCADE).
PRAGMA foreign_keys = ON;

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE
);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE legacy_items (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL
);

INSERT INTO users VALUES ('user_001', 'demo@example.invalid');
INSERT INTO sessions VALUES ('session_001', 'user_001');
INSERT INTO legacy_items VALUES ('item_001', 'legacy one');
INSERT INTO legacy_items VALUES ('item_002', 'legacy two');
