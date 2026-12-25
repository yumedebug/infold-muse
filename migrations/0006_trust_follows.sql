-- INFOLD: article corrections + push follows.
-- Tables are also created lazily by worker/src/features.js, so applying
-- this migration is optional; it exists for a clean schema record.
CREATE TABLE IF NOT EXISTS article_corrections (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  article_id INTEGER NOT NULL,
  note       TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_article_corrections_article
  ON article_corrections (article_id, id);

CREATE TABLE IF NOT EXISTS push_follows (
  key        TEXT PRIMARY KEY, -- SHA-256 of "web:<endpoint>" / "android:<token>"
  keywords   TEXT NOT NULL DEFAULT '[]',
  categories TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT
);
