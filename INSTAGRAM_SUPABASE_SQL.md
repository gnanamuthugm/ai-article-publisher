-- Instagram Auto-Publishing Tables
-- Run this in your Supabase SQL Editor (safe to re-run / idempotent).

-- ─────────────────────────────────────────────────────────────────────────────
-- Instagram posts log (for the website + audit)
--
-- The pipeline now publishes 3 posts per day from data/instagram-plan.json:
--   slot 1 = Carousel       slot 2 = Single Image       slot 3 = Quiz card
-- One row per (date, slot). The quiz answer is stored ONLY here (never in the
-- public caption), so the website / quiz analytics can reveal it later.
-- ─────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS instagram_posts (
  id                  BIGSERIAL PRIMARY KEY,
  date                DATE NOT NULL,
  slot                INT NOT NULL DEFAULT 1,
  plan_post_id        TEXT,
  post_type           TEXT,
  category            TEXT,
  topic               TEXT NOT NULL,
  post_id             TEXT,
  caption             TEXT,
  image_url_1         TEXT,
  image_url_2         TEXT,
  image_urls          JSONB,
  quiz_question       TEXT,
  quiz_correct        TEXT,
  quiz_answer_index   INT,
  quiz_explanation    TEXT,
  posted_at           TIMESTAMPTZ DEFAULT NOW(),
  created_at          TIMESTAMPTZ DEFAULT NOW()
);

-- ── Migrations for earlier installs (safe to re-run) ──────────────────────────
-- The old table had `date DATE NOT NULL UNIQUE` (one Instagram post per day).
-- The new pipeline posts 3 times per day, so that constraint must be removed
-- and replaced by UNIQUE (date, slot).
ALTER TABLE instagram_posts DROP CONSTRAINT IF EXISTS instagram_posts_date_key;
ALTER TABLE instagram_posts ADD COLUMN IF NOT EXISTS slot INT NOT NULL DEFAULT 1;
ALTER TABLE instagram_posts ADD COLUMN IF NOT EXISTS plan_post_id TEXT;
ALTER TABLE instagram_posts ADD COLUMN IF NOT EXISTS post_type TEXT;
ALTER TABLE instagram_posts ADD COLUMN IF NOT EXISTS category TEXT;
ALTER TABLE instagram_posts ADD COLUMN IF NOT EXISTS image_urls JSONB;
ALTER TABLE instagram_posts ADD COLUMN IF NOT EXISTS quiz_answer_index INT;
ALTER TABLE instagram_posts ADD COLUMN IF NOT EXISTS quiz_explanation TEXT;
ALTER TABLE instagram_posts ALTER COLUMN topic DROP NOT NULL;

-- One row per Instagram post (date + slot)
CREATE UNIQUE INDEX IF NOT EXISTS instagram_posts_date_slot_key
  ON instagram_posts(date, slot);
-- Each plan row (e.g. DE-001-1) is published at most once
CREATE UNIQUE INDEX IF NOT EXISTS instagram_posts_plan_post_id_key
  ON instagram_posts(plan_post_id)
  WHERE plan_post_id IS NOT NULL;

-- Index for fast date lookups
CREATE INDEX IF NOT EXISTS idx_instagram_posts_date ON instagram_posts(date DESC);
CREATE INDEX IF NOT EXISTS idx_instagram_posts_slot ON instagram_posts(date DESC, slot);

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
