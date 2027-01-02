-- INFOLD Migration 0009: reader self-service password reset (Resend)
-- Additive only. Worker also creates these at runtime if missing.
CREATE TABLE IF NOT EXISTS reader_password_resets (
  id         TEXT PRIMARY KEY,
  reader_id  INTEGER NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used_at    TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (reader_id) REFERENCES readers(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_reader_password_resets_reader ON reader_password_resets (reader_id);
CREATE TABLE IF NOT EXISTS reader_password_reset_requests (
  id         TEXT PRIMARY KEY,
  email_hash TEXT NOT NULL,
  ip_hash    TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_reader_password_reset_requests_created ON reader_password_reset_requests (created_at);
