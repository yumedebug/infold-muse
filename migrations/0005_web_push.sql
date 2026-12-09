-- ============================================================
-- INFOLD News - D1 Migration 0005 (Web Push / iOS PWA notifications)
--
-- Adds storage for standard Web Push (VAPID) subscriptions so the
-- browser/PWA (including iOS home-screen apps) can receive new-article
-- notifications. Only NEW tables are created here; existing tables and
-- the Android (FCM) push tables are left untouched.
--
-- Apply with:
--   wrangler d1 execute news-site-db --remote --file=migrations/0005_web_push.sql
-- ============================================================

-- ------------------------------------------------------------
-- web_push_subscriptions: one row per browser/PWA push subscription
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS web_push_subscriptions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  endpoint   TEXT NOT NULL UNIQUE,
  p256dh     TEXT NOT NULL,
  auth       TEXT NOT NULL,
  ua         TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_web_push_subs_updated ON web_push_subscriptions (updated_at);

-- ------------------------------------------------------------
-- web_push_notifications: articles already delivered via Web Push
-- (dedupe, independent from the FCM table push_notifications)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS web_push_notifications (
  article_id INTEGER PRIMARY KEY,
  sent_at    TEXT NOT NULL
);
