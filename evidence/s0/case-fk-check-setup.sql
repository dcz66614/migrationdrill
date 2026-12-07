-- P041-T001 S0 case E: foreign_key_check setup.
-- Creates one orphan child row (session_002 -> user_999, which does not
-- exist) while foreign-key enforcement is OFF, so that
-- PRAGMA foreign_key_check can later return exactly one expected
-- violation row. Synthetic data only.
PRAGMA foreign_keys = OFF;

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE
);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE
);

INSERT INTO users VALUES ('user_001', 'demo@example.invalid');
INSERT INTO sessions VALUES ('session_001', 'user_001');
-- Orphan: child references a parent key that does not exist.
INSERT INTO sessions VALUES ('session_002', 'user_999');
