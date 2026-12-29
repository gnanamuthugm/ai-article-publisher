-- Instagram Auto-Publishing Tables
-- Run this in your Supabase SQL Editor (safe to re-run / idempotent).

-- ─────────────────────────────────────────────────────────────────────────────
-- Instagram posts log (for the website + audit)
-- ─────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS instagram_posts (
  id              BIGSERIAL PRIMARY KEY,
  date            DATE NOT NULL UNIQUE,
  topic           TEXT NOT NULL,
  post_id         TEXT,
  caption         TEXT,
  image_url_1     TEXT,
  image_url_2     TEXT,
  quiz_question   TEXT,
  quiz_correct    TEXT,
  posted_at       TIMESTAMPTZ DEFAULT NOW(),
  created_at      TIMESTAMPTZ DEFAULT NOW()
);

-- Index for fast date lookups
CREATE INDEX IF NOT EXISTS idx_instagram_posts_date ON instagram_posts(date DESC);

-- Enable Row Level Security
ALTER TABLE instagram_posts ENABLE ROW LEVEL SECURITY;

-- Allow public read (for website display)
DROP POLICY IF EXISTS "Public read instagram_posts" ON instagram_posts;
CREATE POLICY "Public read instagram_posts"
  ON instagram_posts FOR SELECT
  USING (true);

-- Writes are done server-side with SUPABASE_SERVICE_ROLE_KEY, which bypasses RLS.
-- No permissive INSERT policy for anon/authenticated is needed.
-- If you created an older version of this file, remove the public insert policy:
DROP POLICY IF EXISTS "Service insert instagram_posts" ON instagram_posts;
-- Optional hardening for older installs:
-- REVOKE INSERT, UPDATE, DELETE ON TABLE instagram_posts FROM anon, authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- Instagram OAuth token store (Instagram API with Unified Login)
-- Written only by /api/auth/instagram/callback (service role).
-- Holds the Business Integration System User Access Token (SUAT) and the
-- Instagram professional account it publishes to.
-- RLS is enabled with NO public policies; only the service role can read/write.
-- Never expose SUPABASE_SERVICE_ROLE_KEY to the browser.
-- ─────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS instagram_tokens (
  id                  INT PRIMARY KEY CHECK (id = 1),
  ig_user_id          TEXT NOT NULL,
  username            TEXT,
  account_type        TEXT,
  client_business_id  TEXT,
  config_id           TEXT,
  access_token        TEXT NOT NULL,
  token_type          TEXT DEFAULT 'bearer',
  permissions         TEXT,
  expires_at          TIMESTAMPTZ,
  refreshed_at        TIMESTAMPTZ,
  created_at          TIMESTAMPTZ DEFAULT NOW(),
  updated_at          TIMESTAMPTZ DEFAULT NOW()
);

-- If you already created instagram_tokens with the earlier Instagram Login version,
-- these ALTERs migrate it in place (safe to re-run):
ALTER TABLE instagram_tokens ADD COLUMN IF NOT EXISTS client_business_id TEXT;
ALTER TABLE instagram_tokens ADD COLUMN IF NOT EXISTS config_id TEXT;
ALTER TABLE instagram_tokens ALTER COLUMN expires_at DROP NOT NULL;

ALTER TABLE instagram_tokens ENABLE ROW LEVEL SECURITY;

-- Extra hardening: no anon/authenticated access at all. Service role bypasses RLS/grants.
REVOKE ALL ON TABLE instagram_tokens FROM anon, authenticated;
