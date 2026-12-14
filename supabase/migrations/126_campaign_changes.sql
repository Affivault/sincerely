-- 126: A history of changes made to a running campaign, with undo.
-- Run in the Supabase SQL Editor. Idempotent. Needs 125 (apply_live_sequence).
--
-- Why: a campaign's steps and settings can now change while it sends
-- (125). Each such save is recorded here with what the campaign looked
-- like before and after, so the campaign page can show who changed what,
-- when and how many people it reached, and the newest change can be
-- undone for a few minutes after it was made.
--
-- Server-only: row level security is on and there are no policies, so
-- only the service role (the API server) can read or write it.

CREATE TABLE IF NOT EXISTS campaign_changes (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id      uuid NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  user_id          uuid NOT NULL,
  summary          text NOT NULL,
  lines            jsonb NOT NULL DEFAULT '[]'::jsonb,
  steps_before     jsonb NOT NULL DEFAULT '[]'::jsonb,
  steps_after      jsonb NOT NULL DEFAULT '[]'::jsonb,
  settings_before  jsonb NOT NULL DEFAULT '{}'::jsonb,
  settings_after   jsonb NOT NULL DEFAULT '{}'::jsonb,
  people_reached   integer NOT NULL DEFAULT 0,
  undo_of          uuid REFERENCES campaign_changes(id) ON DELETE SET NULL,
  undone_at        timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_campaign_changes_campaign
  ON campaign_changes (campaign_id, created_at DESC);

ALTER TABLE campaign_changes ENABLE ROW LEVEL SECURITY;
