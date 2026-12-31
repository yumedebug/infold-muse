-- ============================================================
-- INFOLD 3.0 - D1 Migration 0008 (comments / reports / reactions)
--
-- Only NEW tables are created here; existing tables are untouched.
-- worker/src/v3.js ensureV3Tables() creates the identical schema at
-- runtime (CREATE TABLE IF NOT EXISTS), so applying this migration is
-- optional but recommended for a clean, auditable schema history.
-- Apply with:
--   wrangler d1 execute news-site-db --local  --file=migrations/0008_v3.sql
--   wrangler d1 execute news-site-db --remote --file=migrations/0008_v3.sql
-- ============================================================

-- ------------------------------------------------------------
-- comments: reader comments on articles (login required to post,
-- 150 code points max enforced in worker/src/v3.js).
-- status: 'published' (visible) | 'hidden' (admin moderation).
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS comments (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  article_id INTEGER NOT NULL,
  reader_id  INTEGER NOT NULL,
  body       TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'published'
             CHECK (status IN ('published', 'hidden')),
  created_at TEXT NOT NULL,
  updated_at TEXT,
  FOREIGN KEY (article_id) REFERENCES articles(id) ON DELETE CASCADE,
  FOREIGN KEY (reader_id)  REFERENCES readers(id)  ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_comments_article_status
  ON comments (article_id, status, id);
CREATE INDEX IF NOT EXISTS idx_comments_reader_created
  ON comments (reader_id, created_at);
CREATE INDEX IF NOT EXISTS idx_comments_status_id
  ON comments (status, id DESC);

-- ------------------------------------------------------------
-- comment_reports: one report per reader per comment
-- (duplicate reports are ignored via INSERT OR IGNORE).
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS comment_reports (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  comment_id INTEGER NOT NULL,
  reader_id  INTEGER NOT NULL,
  reason     TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  UNIQUE (comment_id, reader_id),
  FOREIGN KEY (comment_id) REFERENCES comments(id) ON DELETE CASCADE,
  FOREIGN KEY (reader_id)  REFERENCES readers(id)  ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_comment_reports_comment
  ON comment_reports (comment_id);

-- ------------------------------------------------------------
-- reactions: one reaction of a given kind per identity per article.
-- Identity is either a logged-in reader (reader_id) or an anonymous
-- visitor (anon_key = SHA-256 of IP + User-Agent; raw IP never stored).
-- Exactly one of the two must be set. The two UNIQUE constraints rely
-- on SQLite treating NULLs as distinct, so reader rows never collide
-- with anon rows.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS reactions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  article_id INTEGER NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('like', 'insight', 'surprise')),
  reader_id  INTEGER,
  anon_key   TEXT,
  created_at TEXT NOT NULL,
  CHECK ((reader_id IS NOT NULL AND anon_key IS NULL)
      OR (reader_id IS NULL AND anon_key IS NOT NULL)),
  UNIQUE (article_id, kind, reader_id),
  UNIQUE (article_id, kind, anon_key),
  FOREIGN KEY (article_id) REFERENCES articles(id) ON DELETE CASCADE,
  FOREIGN KEY (reader_id)  REFERENCES readers(id)  ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_reactions_article_kind
  ON reactions (article_id, kind);
CREATE INDEX IF NOT EXISTS idx_reactions_reader
  ON reactions (reader_id, article_id);
CREATE INDEX IF NOT EXISTS idx_reactions_anon
  ON reactions (anon_key, article_id);
